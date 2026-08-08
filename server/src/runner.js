/**
 * 场景执行引擎：按录制好的步骤精确执行（不靠模型猜坐标）。
 * - 主备选择器定位，都失败才调 AI 自愈，自愈成功的步骤标记「待确认」
 * - 支持引用公共场景（登录等）、变量替换、文本断言、视觉验收
 * - 失败即停（可关），单步/区间调试（debug 模式不重启 App，保留现场）
 */
import { db, now, getSetting, safeParse } from './db.js';
import { emitEvent } from './bus.js';
import * as adb from './adb.js';
import { config } from './config.js';
import { locate, matchRule, healSelector, promoteRule, ruleText } from './selector.js';
import { visualAssert } from './vision.js';
import {
  getScenario,
  listSteps,
  updateStep,
  mergeVars,
  renderText,
  touchScenario,
  assertTestEnv,
} from './store.js';

const MAX_REF_DEPTH = 3;
const SETTLE_MS = 1200;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const SWIPE = {
  up: (w, h) => [w / 2, h * 0.75, w / 2, h * 0.3],
  down: (w, h) => [w / 2, h * 0.3, w / 2, h * 0.75],
  left: (w, h) => [w * 0.85, h / 2, w * 0.15, h / 2],
  right: (w, h) => [w * 0.15, h / 2, w * 0.85, h / 2],
};

const KEYS = {
  back: 'KEYCODE_BACK',
  home: 'KEYCODE_HOME',
  enter: 'KEYCODE_ENTER',
  delete: 'KEYCODE_DEL',
  tab: 'KEYCODE_TAB',
  menu: 'KEYCODE_MENU',
};

/** 把 ref（引用公共场景）步骤展开成扁平步骤列表 */
export function flattenSteps(scenarioId, depth = 0, seen = new Set()) {
  if (depth > MAX_REF_DEPTH) throw new Error(`公共场景引用层级超过 ${MAX_REF_DEPTH} 层，可能存在循环引用`);
  if (seen.has(Number(scenarioId))) throw new Error(`公共场景循环引用（场景 #${scenarioId}）`);
  seen.add(Number(scenarioId));

  const out = [];
  for (const s of listSteps(scenarioId)) {
    if (s.action === 'ref') {
      const refId = Number(s.options?.refScenarioId || 0);
      if (!refId) {
        out.push({ ...s, _broken: '引用步骤没有选择公共场景' });
        continue;
      }
      const ref = db.prepare('SELECT id, name FROM scenarios WHERE id = ?').get(refId);
      if (!ref) {
        out.push({ ...s, _broken: `引用的公共场景 #${refId} 已不存在` });
        continue;
      }
      const inner = flattenSteps(refId, depth + 1, new Set(seen));
      out.push(...inner.map((x) => ({ ...x, _from: ref.name })));
    } else {
      out.push(s);
    }
  }
  return out;
}

function recordStep(runId, idx, data) {
  const r = db
    .prepare(
      `INSERT INTO run_steps (run_id, step_id, idx, name, thought, action, target, result, message, screenshot, duration, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      runId,
      data.stepId ?? null,
      idx,
      data.name || '',
      data.thought || '',
      JSON.stringify(data.action || {}),
      data.target || '',
      data.result || 'ok',
      data.message || '',
      data.screenshot || '',
      data.duration || 0,
      now()
    );
  const row = { id: Number(r.lastInsertRowid), runId, idx, ...data };
  emitEvent('step', { runId, step: row });
  return row;
}

export { recordStep, sleep, SETTLE_MS };

/**
 * 文本断言在真实控件文本上校验。
 * 默认扫整页，但整页扫描很容易误判——比如计算器上断言「结果是 7」，
 * 数字键盘上本来就有个 7，断言必然通过。所以支持 assertion.scope 把范围
 * 限定到某个控件（如 resId=result），再配 equals 做精确比对。
 */
export function textAssert(elements, assertion, vars) {
  let scoped = elements;
  let scopeNote = '';
  let ambiguous = '';
  const scope = assertion.scope;
  if (scope?.by && scope?.value) {
    scoped = matchRule(elements, { ...scope, value: renderText(scope.value, vars) });
    // ruleText 会把 index 一起打出来，这里只取 by=value，下面再自己拼下标
    scopeNote = `范围 ${scope.by}=${renderText(scope.value, vars)}`;
    if (!scoped.length) {
      return { ok: false, message: `断言范围内没有找到控件（${scopeNote}）`, target: scopeNote };
    }
    // 同一个 resId 常被列表复用（如计算器的历史记录也叫 expression），
    // 不指定第几个就会把历史数据也当成当前结果，必须能钉到具体那一个。
    if (scope.index != null && scope.index !== '' && scope.by !== 'cls') {
      const raw = Number(scope.index) || 0;
      // 负数从后往前数：计算器这类界面，当前输入框永远是同名控件里的最后一个，
      // 历史记录有几条并不固定，用 -1 比写死正序下标稳。
      const i = raw < 0 ? scoped.length + raw : raw;
      if (!scoped[i]) {
        return {
          ok: false,
          message: `断言范围内只有 ${scoped.length} 个控件，取不到第 ${raw} 个（${scopeNote}）`,
          target: scopeNote,
        };
      }
      scoped = [scoped[i]];
      scopeNote += `[${raw}]`;
    } else if (scoped.length > 1) {
      ambiguous = `范围命中 ${scoped.length} 个控件（${scoped
        .map((e) => `"${e.text || e.desc || ''}"`)
        .join('、')}），任意一个满足即算通过；要精确校验请指定第几个`;
    }
  }

  const hay = scoped.map((e) => `${e.text} ${e.desc} ${e.resId}`).join(' ').toLowerCase();
  const need = (assertion.contains || []).map((t) => renderText(t, vars)).filter(Boolean);
  const forbid = (assertion.notContains || []).map((t) => renderText(t, vars)).filter(Boolean);
  const equals = renderText(assertion.equals ?? '', vars);
  const missing = need.filter((t) => !hay.includes(String(t).toLowerCase()));
  const present = forbid.filter((t) => hay.includes(String(t).toLowerCase()));

  // equals 只在 scope 命中的控件文本上比对，去掉空格和千分位，避免「= 3」和「3」不等
  const tidy = (s) => String(s ?? '').replace(/[\s,]/g, '').replace(/^=/, '');
  const actual = scoped.map((e) => tidy(e.text || e.desc)).filter(Boolean);
  const eqBad = equals && !actual.includes(tidy(equals));

  const ok = !missing.length && !present.length && !eqBad;
  const parts = [];
  if (missing.length) parts.push(`${scopeNote ? `${scopeNote}内` : '页面上'}没有找到：${missing.join('、')}`);
  if (present.length) parts.push(`${scopeNote ? `${scopeNote}内` : '页面上'}出现了不该有的内容：${present.join('、')}`);
  if (eqBad) parts.push(`期望 ${equals}，实际 ${actual.join(' / ') || '(空)'}`);
  const hits = [...need, equals].filter(Boolean);
  return {
    ok,
    message: [
      ok
        ? `断言通过${hits.length ? `（${scopeNote ? `${scopeNote} ` : ''}命中 ${hits.join('、')}）` : ''}`
        : parts.join('；'),
      ambiguous ? `注意：${ambiguous}` : '',
    ]
      .filter(Boolean)
      .join('｜'),
    target: [...need, ...(equals ? [`==${equals}`] : []), ...forbid.map((t) => `!${t}`), scopeNote].filter(Boolean).join('、'),
  };
}

/**
 * 备选选择器命中得不一定是同一个控件——比如 cls=Button[3] 这种按位置兜底的规则，
 * 界面一改版就会稳稳地命中「位置对但完全不是那个按钮」的控件，还报成功。
 * 所以拿录制快照的文案再核一遍：文案对不上就当没命中，宁可去自愈也别点错。
 */
function sameControl(el, snapshot = {}) {
  const want = (snapshot.text || snapshot.desc || '').trim().toLowerCase();
  if (!want) return true; // 快照本来就没文案（图标按钮），无从校验
  const got = `${el.text || ''} ${el.desc || ''}`.trim().toLowerCase();
  if (!got) return false;
  return got.includes(want) || want.includes(got);
}

/** 定位 + 必要时自愈，返回 { el, healed, note } */
async function resolveTarget({ step, elements, serial, signal }) {
  const sel = step.selector || {};
  if (!sel.primary && !(sel.fallbacks || []).length) return { el: null, note: '步骤没有配置选择器' };

  const prefer = step.action === 'input' ? 'editable' : 'clickable';
  const hit = locate(elements, sel, { prefer });
  if (hit.el && (hit.via === 'primary' || sameControl(hit.el, sel.snapshot))) {
    return {
      el: hit.el,
      via: hit.via,
      note: hit.via === 'fallback' ? `主选择器 ${ruleText(sel.primary)} 未命中，备选 ${ruleText(hit.rule)} 命中` : '',
    };
  }
  const misled = hit.el
    ? `备选 ${ruleText(hit.rule)} 命中的是「${hit.el.text || hit.el.desc || hit.el.cls}」，与录制时的「${sel.snapshot?.text || sel.snapshot?.desc}」不是同一个控件，已放弃`
    : '';

  // 主备都失败 → AI 自愈
  const heal = await healSelector({
    step,
    selector: sel,
    elements,
    uiText: adb.uiToPrompt(elements),
    signal,
  }).catch((e) => ({ ok: false, reason: `自愈调用失败：${e.message}` }));

  if (!heal.ok) {
    return {
      el: null,
      note: [
        `主选择器 ${ruleText(sel.primary)} 与备选均未命中，AI 自愈也未找到（${heal.reason || '无'}）`,
        misled,
      ]
        .filter(Boolean)
        .join('；'),
    };
  }

  const next = promoteRule(sel, heal.newRule);
  const note = [
    misled,
    `AI 自愈命中：${ruleText(heal.newRule)}（置信度 ${heal.confidence.toFixed(2)}）${heal.reason ? ` — ${heal.reason}` : ''}`,
  ]
    .filter(Boolean)
    .join('；');
  if (step.id) {
    updateStep(step.id, { selector: next, state: 'pending_confirm', healNote: note });
  }
  // 轨迹回放的步骤没有 step.id，把自愈后的选择器回传给调用方，由它写回轨迹，
  // 否则每次回放都要重新调一次自愈，白花钱。
  return { el: heal.el, healed: true, note, selector: next };
}

/** 执行单个步骤 */
export async function execStep({ step, ctx, signal }) {
  const { serial, info, vars } = ctx;
  const opts = step.options || {};
  const value = renderText(step.value, vars);

  if (step._broken) throw new Error(step._broken);

  switch (step.action) {
    case 'launch': {
      const pkg = renderText(opts.packageName || value || ctx.packageName, vars);
      if (!pkg) throw new Error('launch 步骤缺少包名');
      // options.restart：步骤表单里的「先强杀再启动」。不强杀时 launchApp 只是把
      // 已有任务栈拉回前台，App 可能还停在上一个页面，用例就不可重复执行了。
      if (opts.restart) {
        await adb.stopApp(serial, pkg).catch(() => {});
        await sleep(600);
      }
      await adb.launchApp(serial, pkg);
      await sleep(Number(opts.waitMs) || 3000);
      return { target: pkg, message: `${opts.restart ? '已强杀后重新启动' : '已启动'} ${pkg}` };
    }
    case 'wait': {
      const sec = Math.min(Math.max(Number(opts.seconds ?? value) || 2, 0.5), 30);
      await sleep(sec * 1000);
      return { target: `等待 ${sec}s` };
    }
    case 'key': {
      const k = KEYS[String(value || opts.key || 'back').toLowerCase()] || 'KEYCODE_BACK';
      await adb.keyEvent(serial, k);
      return { target: k };
    }
    case 'swipe': {
      const dir = SWIPE[opts.direction] ? opts.direction : 'up';
      const [x1, y1, x2, y2] = SWIPE[dir](info.width, info.height);
      await adb.swipe(serial, x1, y1, x2, y2, Number(opts.durationMs) || 350);
      return { target: `滑动 ${dir}` };
    }
    case 'shell': {
      // 双保险：进程级 ALLOW_SHELL 环境变量 + DB 里的 allowShell 开关，缺一不可。
      // 光有 UI 开关不够——公开部署时即使有人误点开了 UI 开关，没设环境变量也执行不了裸命令。
      if (!config.allowShellEnv) throw new Error('shell 步骤已被禁用（需在启动环境设置 ALLOW_SHELL=1 才能开启）');
      if (!getSetting('allowShell', false)) throw new Error('shell 步骤未启用（系统设置中开启后才可用）');
      const out = await adb.shellRaw(serial, value);
      return { target: value, message: String(out).slice(0, 300) };
    }
    default:
      break;
  }

  if (step.action === 'assert_visual') {
    const shot = await adb.screenshot(serial, 'visual');
    const a = step.assertion || {};
    const res = await visualAssert({
      file: shot.file,
      prompt: renderText(a.prompt || '', vars),
      minConfidence: Number(a.minConfidence) || 0.7,
      context: `场景「${ctx.scenarioName}」步骤：${step.name || ''}`,
      signal,
    });
    const detail = res.issues?.length
      ? `${res.summary}｜问题：${res.issues.map((i) => `${i.desc}(${i.severity})`).join('；')}`
      : res.summary;
    if (!res.ok) {
      throw Object.assign(new Error(detail), { assertFail: true, screenshot: shot.url, visual: res });
    }
    return { target: `视觉验收 置信度 ${res.confidence?.toFixed?.(2) ?? '-'}`, message: detail, screenshot: shot.url, visual: res };
  }

  // 以下动作都要读当前控件树
  const elements = await adb.dumpUi(serial);

  if (step.action === 'assert') {
    const res = textAssert(elements, step.assertion || {}, vars);
    if (!res.ok) throw Object.assign(new Error(res.message), { assertFail: true, target: res.target });
    return { target: res.target, message: res.message };
  }

  // 坐标兜底步骤（图片按钮等抓不到控件的位置）
  if (opts.byPoint) {
    const [rx, ry] = String(step.selector?.primary?.value || '0,0').split(',').map(Number);
    await adb.tap(serial, rx * info.width, ry * info.height);
    return { target: `坐标点击 (${Math.round(rx * info.width)},${Math.round(ry * info.height)})`, message: '按相对坐标点击（无控件兜底）' };
  }

  const found = await resolveTarget({ step, elements, serial, signal });
  if (!found.el) throw new Error(found.note || '未能定位到目标控件');
  const el = found.el;
  const label = el.text || el.desc || el.resId || el.cls;

  if (step.action === 'tap') {
    await adb.tap(serial, el.bounds.cx, el.bounds.cy);
    return { target: label, healed: found.healed, selector: found.selector, message: found.note };
  }
  if (step.action === 'long_press') {
    await adb.longPress(serial, el.bounds.cx, el.bounds.cy, Number(opts.durationMs) || 800);
    return { target: label, healed: found.healed, selector: found.selector, message: found.note };
  }
  if (step.action === 'input') {
    await adb.tap(serial, el.bounds.cx, el.bounds.cy);
    await sleep(400);
    if (opts.clear !== false) {
      await adb.keyEvent(serial, 'KEYCODE_MOVE_END');
      for (let i = 0; i < 40; i++) await adb.keyEvent(serial, 'KEYCODE_DEL');
    }
    const r = await adb.inputText(serial, value);
    const notes = [found.note, r.note].filter(Boolean).join('；');
    return { target: `${label} <- "${value}"`, healed: found.healed, selector: found.selector, message: notes };
  }

  throw new Error(`不支持的步骤动作：${step.action}`);
}

/**
 * 执行一个场景。
 * @param {object} p
 * @param {number} p.scenarioId
 * @param {'run'|'debug'} p.mode   debug 不重启 App，只跑 fromIdx..toIdx
 */
export async function runScenario({
  scenarioId,
  serial,
  batchId = null,
  mode = 'run',
  fromIdx = 0,
  toIdx = 0,
  runtimeVars = {},
  stopOnFail = true,
  confirmProd = false,
  signal,
}) {
  const scenario = getScenario(scenarioId);
  if (!scenario) throw new Error('场景不存在');
  assertTestEnv(scenario.env_id, confirmProd);

  const target = await adb.resolveSerial(serial);
  const runRow = db
    .prepare(
      `INSERT INTO runs (batch_id, scenario_id, title, serial, mode, status, started_at)
       VALUES (?, ?, ?, ?, ?, 'running', ?)`
    )
    .run(batchId, scenario.id, scenario.name, target, mode, now());
  const runId = Number(runRow.lastInsertRowid);
  emitEvent('run:start', { runId, batchId, scenarioId: scenario.id, title: scenario.name, serial: target, mode });

  let recorded = 0;
  let healed = 0;
  let failed = 0;
  const messages = [];

  const finalize = (status, summary) => {
    db.prepare(
      `UPDATE runs SET status=?, summary=?, step_count=?, healed=?, finished_at=? WHERE id=?`
    ).run(status, String(summary).slice(0, 1500), recorded, healed, now(), runId);
    if (mode === 'run') touchScenario(scenario.id, status);
    emitEvent('run:end', { runId, batchId, scenarioId: scenario.id, status, summary, steps: recorded, healed });
    return { runId, scenarioId: scenario.id, status, summary, steps: recorded, healed, failed };
  };

  try {
    const vars = mergeVars({ envId: scenario.env_id, scenario, runtime: runtimeVars });
    const info = await adb.deviceInfo(target);
    const pkg = scenario.package_name || vars.packageName || '';

    await adb.ensureAwake(target, getSetting('devicePin', '') || '');

    if (mode === 'run') {
      if (!scenario.keepLogin && pkg) {
        await adb.stopApp(target, pkg).catch(() => {});
        await sleep(600);
      }
      if (pkg) {
        await adb.launchApp(target, pkg);
        await sleep(2500);
        const shot = await adb.screenshot(target, `run${runId}-launch`).catch(() => ({ url: '' }));
        recordStep(runId, ++recorded, {
          name: '启动应用',
          action: { action: 'launch', value: pkg },
          target: pkg,
          result: 'ok',
          message: scenario.keepLogin ? '保留登录态（未强杀应用）' : '已强杀应用后重新启动',
          screenshot: shot.url,
        });
      }
    }

    let all = flattenSteps(scenario.id);
    if (fromIdx || toIdx) {
      const a = fromIdx || 1;
      const b = toIdx || all.length;
      all = all.slice(a - 1, b);
    }
    if (!all.length) throw new Error('场景没有可执行步骤');

    const ctx = { serial: target, info, vars, packageName: pkg, scenarioName: scenario.name };
    let skipUntil = 0; // if 控制器：条件不成立时跳过后续 N 步

    for (let i = 0; i < all.length; i++) {
      if (signal?.aborted) return finalize('cancelled', '已取消执行');
      const step = all[i];
      const label = `${step._from ? `[${step._from}] ` : ''}${step.name || step.action}`;

      if (i < skipUntil) {
        recordStep(runId, ++recorded, {
          stepId: step.id,
          name: label,
          action: { action: step.action },
          result: 'skip',
          message: '前置条件不成立，按 If 控制器跳过',
        });
        continue;
      }

      // If 控制器：断言成立则继续，不成立则跳过后面 thenSkip 步
      if (step.action === 'if') {
        let ok = false;
        let msg = '';
        try {
          const els = await adb.dumpUi(target);
          const res = textAssert(els, step.assertion || {}, ctx.vars);
          ok = res.ok;
          msg = res.message;
        } catch (e) {
          msg = `条件判断失败：${e.message}`;
        }
        const skipN = Math.max(Number(step.options?.thenSkip) || 1, 1);
        if (!ok) skipUntil = i + 1 + skipN;
        recordStep(runId, ++recorded, {
          stepId: step.id,
          name: label,
          action: { action: 'if', assertion: step.assertion },
          result: 'ok',
          message: `${ok ? '条件成立，继续执行' : `条件不成立，跳过后续 ${skipN} 步`}｜${msg}`,
        });
        continue;
      }

      if (step.action === 'loop') {
        // 循环控制器：把后面 count 步重复 times 次（展开执行，便于报告逐步留证）
        const times = Math.min(Math.max(Number(step.options?.times) || 1, 1), 20);
        const body = Math.max(Number(step.options?.count) || 1, 1);
        const inner = all.slice(i + 1, i + 1 + body);
        recordStep(runId, ++recorded, {
          stepId: step.id,
          name: label,
          action: { action: 'loop', times, count: body },
          result: 'ok',
          message: `后续 ${body} 步将重复执行 ${times} 次`,
        });
        for (let t = 0; t < times; t++) {
          for (const s of inner) {
            if (signal?.aborted) return finalize('cancelled', '已取消执行');
            const r = await runOne({ step: s, ctx, runId, signal, prefix: `第${t + 1}轮 ` });
            recordStep(runId, ++recorded, r.row);
            if (r.row.result === 'healed') healed++;
            if (r.row.result === 'fail') {
              failed++;
              messages.push(`${r.row.name}: ${r.row.message}`);
              if (stopOnFail) return finalize('failed', `步骤「${r.row.name}」失败：${r.row.message}`);
            }
          }
        }
        i += body;
        continue;
      }

      const r = await runOne({ step, ctx, runId, signal });
      recordStep(runId, ++recorded, r.row);
      if (r.row.result === 'healed') healed++;
      if (r.row.result === 'fail') {
        failed++;
        messages.push(`${r.row.name}: ${r.row.message}`);
        if (stopOnFail) return finalize('failed', `步骤「${r.row.name}」失败：${r.row.message}`);
      }
    }

    if (failed) return finalize('failed', `${failed} 个步骤失败：${messages.slice(0, 3).join(' / ')}`);
    return finalize('passed', healed ? `执行通过，其中 ${healed} 个步骤经 AI 自愈（待人工确认）` : '执行通过');
  } catch (e) {
    return finalize(signal?.aborted ? 'cancelled' : 'error', e.message);
  }
}

/** 跑一个步骤并组装 run_steps 行（不落库，由调用方统一编号） */
export async function runOne({ step, ctx, runId, signal, prefix = '' }) {
  const label = `${prefix}${step._from ? `[${step._from}] ` : ''}${step.name || step.action}`;
  const t0 = Date.now();
  let result = 'ok';
  let message = '';
  let target = '';
  let screenshot = '';
  let selector = null;
  try {
    const out = await execStep({ step, ctx, signal });
    target = out.target || '';
    message = out.message || '';
    screenshot = out.screenshot || '';
    selector = out.selector || null;
    if (out.healed) result = 'healed';
  } catch (e) {
    result = step.options?.optional ? 'skip' : 'fail';
    message = step.options?.optional ? `可选步骤失败已跳过：${e.message}` : e.message;
    screenshot = e.screenshot || '';
  }
  if (!screenshot) {
    const shot = await adb.screenshot(ctx.serial, `run${runId}-${step.id || 'x'}`).catch(() => ({ url: '' }));
    screenshot = shot.url;
  }
  if (result === 'ok' || result === 'healed') await sleep(SETTLE_MS);

  return {
    selector,
    row: {
      stepId: step.id,
      name: label,
      action: { action: step.action, value: step.value, selector: step.selector, options: step.options },
      target,
      result,
      message,
      screenshot,
      duration: Date.now() - t0,
    },
  };
}
