/**
 * 目标驱动执行内核。
 * runner.js 执行「已经写死的步骤」；这里执行「一个自然语言目标 + 验收标准」——
 * 路怎么走，由模型每轮看着真实界面自己决定；验收标准必须被真实断言逐条校验过才算通过。
 *
 * 跑通一次后把实际走过的路固化成 trace（轨迹），下次复跑直接重放（快、稳、不烧 token），
 * 只有重放失败才重新唤起 agent 找路，找到后自动升一个版本。
 * 这样既省掉「维护脚本」的人力，又保住「回归可重复」的确定性。
 */
import { db, now, getSetting, safeParse } from './db.js';
import { emitEvent } from './bus.js';
import * as adb from './adb.js';
import { chat, parseJson } from './llm.js';
import { selectorFromElement } from './selector.js';
import { visualAssert } from './vision.js';
import { textAssert, runOne, recordStep, sleep, SETTLE_MS } from './runner.js';
import { judge as judgeVerdict, claimedIndices, toVerifications } from './judge.js';
import { openEvidence } from './evidence.js';
import {
  mergeVars,
  renderText,
  assertTestEnv,
  getMission,
  touchMission,
  listTraces,
  activeTrace,
  saveTrace,
  bumpTrace,
  patchTrace,
} from './store.js';

const ROUND_CAP = 60;
const STUCK_LIMIT = 3;

/** 不可逆动作护栏：目标里没明确要求就不许点 */
const DESTRUCTIVE = /退出登录|注销|删除|清空|解绑|支付|立即购买|提交订单|确认付款|立即付款|格式化|恢复出厂|卸载|注销账号/;

const running = new Map(); // runId -> { ctl, ac }
export const isMissionRunning = (runId) => running.has(Number(runId));
export function cancelMissionRun(runId) {
  const h = running.get(Number(runId));
  if (!h) return false;
  h.ctl.cancelled = true;
  h.ac.abort();
  return true;
}

/* ---------- 决策 ---------- */

const AGENT_SYSTEM = `你是 Android App 测试执行智能体。我给你一个测试目标和若干条验收标准，你要在真实设备上把这件事做成，并逐条确认验收标准是否满足。

每一轮我给你：当前界面的控件列表、你已经做过的动作、还没被确认的验收标准。你只输出下一步。

严格输出 JSON，不要 markdown：
{"thought":"你现在的判断，一句话","action":"tap","ref":12,"value":"","direction":"up","name":"这一步在做什么",
 "check":{"ref":8,"contains":["文字"],"equals":"7","index":-1},
 "acceptance":[{"index":0,"met":true,"evidence":"结果区显示 7"}],
 "verdict":"pass","message":""}

action 取值：
- tap / long_press：点 ref 指向的控件
- input：往 ref 指向的输入框写 value
- swipe：滑动，direction 取 up|down|left|right
- key：系统按键，value 取 back|home|enter
- wait：等 1-5 秒，value 写秒数
- check：不操作界面，只校验当前页面。用 check 字段说明校验什么：
    ref 指定要校验的控件（推荐，比整页搜索准），contains 写该控件应含的文字，equals 写它应精确等于的值
    不给 ref 就是整页搜索——只适合校验「页面上出现了某段文案」
- check_visual：让视觉模型看当前截图，value 写验收要求（用于布局错乱、图片没加载、图表画歪这类控件树查不出的问题）
- finish：目标已完成或已无法继续。必须给 verdict：pass(达成) | fail(没达成) | blocked(被环境挡住，如未登录/包没装)

铁律：
1. 只能点 ref 在当前控件列表里的控件，不许编 ref，不许给坐标。
2. 每条验收标准都必须被至少一次 check / check_visual 真实校验过。没校验就 finish=pass 是作弊。
3. 校验成功后用 acceptance 数组标记：index 是验收标准的序号（从 0 开始），met=true/false，evidence 写你看到的实际内容。
4. 只做目标需要的操作。绝不点退出登录、删除、支付、下单这类不可逆按钮——即使它看起来能推进目标。
5. 界面连续几轮没变化说明这条路走不通，换一个入口，不要重复点同一个控件。
6. 发现被测应用本身有问题（报错、白屏、点了没反应、数据明显不对），直接 finish + verdict=fail，message 写清现象。不要绕过去凑一个通过。
7. name 写人能看懂的中文短语，如「点开我的页面」「输入手机号」——这会成为回归脚本里的步骤名。`;

function acceptanceText(list, met) {
  if (!list.length) return '(未设置，达成目标即可)';
  return list
    .map((a, i) => `${i}. ${a}${met[i] ? ` ✅ 已确认：${met[i].evidence || ''}` : ' ⬜ 未确认'}`)
    .join('\n');
}

async function decide({ mission, elements, history, met, focus, round, signal, ev }) {
  const user = `【测试目标】${mission.goal}
【被测应用】${mission.package_name}
【验收标准】
${acceptanceText(mission.acceptance, met)}

【已经做过的动作】
${history.slice(-12).map((h, i) => `${i + 1}. ${h}`).join('\n') || '(还没开始)'}

【当前 Activity】${focus.packageName}/${focus.activity}
【当前界面控件】
${adb.uiToPrompt(elements, 70)}

这是第 ${round} 轮，最多 ${mission.max_steps} 轮。请输出下一步 JSON。`;

  const { text } = await chat(
    [
      { role: 'system', content: AGENT_SYSTEM },
      { role: 'user', content: user },
    ],
    { json: true, temperature: 0.1, maxTokens: 900, signal }
  );
  // 落一次模型调用的原始输入输出，便于复盘「模型为什么这么决策」
  ev?.llm({ purpose: 'decide', round, request: { system: AGENT_SYSTEM, user }, response: text });
  return parseJson(text);
}

/* ---------- 把 agent 走过的一步编译成可重放的步骤 ---------- */

/**
 * agent 的动作是「点 ref=12」，ref 只在当轮的控件列表里有意义，重放时必须换成
 * 控件特征。编译时就地生成主备选择器，这样轨迹跟手工录制的步骤是同一种结构，
 * 能直接喂给 runner 的 execStep 重放，也能被人打开看、手动改。
 */
function compileAction({ d, el, name }) {
  const step = { name, action: d.action, value: '', selector: {}, assertion: {}, options: {} };

  if (d.action === 'tap' || d.action === 'long_press') {
    step.selector = selectorFromElement(el);
  } else if (d.action === 'input') {
    step.selector = selectorFromElement(el);
    step.value = String(d.value ?? '');
  } else if (d.action === 'swipe') {
    step.options = { direction: ['up', 'down', 'left', 'right'].includes(d.direction) ? d.direction : 'up' };
  } else if (d.action === 'key') {
    step.value = ['back', 'home', 'enter'].includes(String(d.value).toLowerCase()) ? String(d.value).toLowerCase() : 'back';
  } else if (d.action === 'wait') {
    step.options = { seconds: Math.min(Math.max(Number(d.value) || 2, 1), 5) };
  } else if (d.action === 'check') {
    step.action = 'assert';
    step.assertion = buildAssertion(d.check, el);
  } else if (d.action === 'check_visual') {
    step.action = 'assert_visual';
    step.assertion = { prompt: String(d.value || d.check?.prompt || '页面展示正常'), minConfidence: 0.7 };
  }
  return step;
}

/** check 决策 → assertion 结构；给了 ref 就把范围钉到那个控件上，比整页搜索准
 *  导出供离线 eval / 单测复用：这是「取数→断言」契约的一部分，必须能被回归。 */
export function buildAssertion(check = {}, el) {
  const a = {
    contains: (check.contains || []).map(String).filter(Boolean).slice(0, 6),
    notContains: (check.notContains || []).map(String).filter(Boolean).slice(0, 6),
  };
  if (check.equals != null && String(check.equals) !== '') a.equals = String(check.equals);
  if (el) {
    // resId 最稳；没有 resId 的控件退化成类名 + 下标，仍比整页扫描准
    const scope = el.resId ? { by: 'resId', value: el.resId } : { by: 'cls', value: el.cls };
    if (check.index != null && check.index !== '' && scope.by === 'resId') scope.index = Number(check.index) || 0;
    a.scope = scope;
  }
  return a;
}

/* ---------- 动作执行：agent 已经拿到了控件对象，坐标由 bounds 换算 ---------- */

async function act({ d, el, ctx, vars, signal }) {
  const { serial, info } = ctx;
  switch (d.action) {
    case 'tap':
      await adb.tap(serial, el.bounds.cx, el.bounds.cy);
      return { target: label(el) };
    case 'long_press':
      await adb.longPress(serial, el.bounds.cx, el.bounds.cy, 800);
      return { target: label(el) };
    case 'input': {
      const v = renderText(d.value ?? '', vars);
      await adb.tap(serial, el.bounds.cx, el.bounds.cy);
      await sleep(400);
      await adb.keyEvent(serial, 'KEYCODE_MOVE_END');
      for (let i = 0; i < 40; i++) await adb.keyEvent(serial, 'KEYCODE_DEL');
      const r = await adb.inputText(serial, v);
      return { target: `${label(el)} <- "${v}"`, message: r.note || '' };
    }
    case 'swipe': {
      const dir = ['up', 'down', 'left', 'right'].includes(d.direction) ? d.direction : 'up';
      const map = {
        up: [info.width / 2, info.height * 0.75, info.width / 2, info.height * 0.3],
        down: [info.width / 2, info.height * 0.3, info.width / 2, info.height * 0.75],
        left: [info.width * 0.85, info.height / 2, info.width * 0.15, info.height / 2],
        right: [info.width * 0.15, info.height / 2, info.width * 0.85, info.height / 2],
      };
      await adb.swipe(serial, ...map[dir], 350);
      return { target: `滑动 ${dir}` };
    }
    case 'key': {
      const k = { back: 'KEYCODE_BACK', home: 'KEYCODE_HOME', enter: 'KEYCODE_ENTER' }[String(d.value).toLowerCase()] || 'KEYCODE_BACK';
      await adb.keyEvent(serial, k);
      return { target: k };
    }
    case 'wait': {
      const sec = Math.min(Math.max(Number(d.value) || 2, 1), 5);
      await sleep(sec * 1000);
      return { target: `等待 ${sec}s` };
    }
    default:
      throw new Error(`不支持的动作：${d.action}`);
  }
}

const label = (el) => el.text || el.desc || el.resId || el.cls;

/* ---------- agent 主循环 ---------- */

/**
 * 自主执行一个任务，边跑边把走通的动作编译成轨迹。
 * 返回 { status, verdict, actions }，actions 就是可复用的轨迹。
 */
async function agentLoop({ mission, ctx, runId, startIdx, signal, ctl, ev }) {
  const vars = ctx.vars;
  const history = [];
  const met = {}; // 验收标准序号 -> {evidence}（仅用于给模型回显，不参与判定）
  const verifications = []; // 确定性判定的唯一依据：每次真实校验的结构化记录
  const actions = []; // 编译出来的轨迹
  let idx = startIdx;
  let lastSig = '';
  let stuck = 0;
  let verdict = null;

  const rounds = Math.min(Math.max(Number(mission.max_steps) || 24, 3), ROUND_CAP);
  const finalize = (mv, message, hardFailure = '') =>
    judgeVerdict({
      acceptance: mission.acceptance,
      verifications,
      modelVerdict: mv,
      modelMessage: message,
      hardFailure,
    });

  for (let round = 1; round <= rounds; round++) {
    if (signal?.aborted || ctl.cancelled) return { status: 'cancelled', verdict: null, actions, idx };

    let elements;
    let uiXml = '';
    try {
      const raw = await adb.dumpUiRaw(ctx.serial);
      elements = raw.elements;
      uiXml = raw.xml;
    } catch (e) {
      recordStep(runId, ++idx, {
        name: `第 ${round} 轮：读界面失败`,
        action: { action: 'dump' },
        result: 'fail',
        message: e.message,
      });
      return { status: 'error', verdict: null, actions, idx, error: e.message };
    }
    const focus = await adb.currentActivity(ctx.serial).catch(() => ({ packageName: '', activity: '' }));

    // 界面连续没变化说明在原地打转，交给模型时明确告知，避免它继续点同一个控件
    const sig = adb.screenSignature(elements);
    stuck = sig === lastSig ? stuck + 1 : 0;
    lastSig = sig;
    if (stuck >= STUCK_LIMIT) {
      history.push(`⚠️ 界面已连续 ${stuck} 轮没有变化，之前的点击没有生效，必须换一条路`);
    }

    let d;
    try {
      d = await decide({ mission, elements, history, met, focus, round, signal, ev });
    } catch (e) {
      recordStep(runId, ++idx, {
        name: `第 ${round} 轮：决策失败`,
        action: { action: 'decide' },
        result: 'fail',
        message: e.message,
      });
      return { status: 'error', verdict: null, actions, idx, error: e.message };
    }

    // 模型每轮汇报哪些验收标准已被确认（仅用于给模型回显进度，判定不采信这个）
    for (const a of d.acceptance || []) {
      const i = Number(a.index);
      if (Number.isInteger(i) && i >= 0 && i < mission.acceptance.length && a.met) {
        met[i] = { evidence: String(a.evidence || '').slice(0, 300) };
      }
    }

    if (d.action === 'finish') {
      verdict = finalize(d.verdict, String(d.message || d.thought || '').slice(0, 800));
      ev?.step(idx + 1, { name: d.name || '结束判定', action: { action: 'finish' }, verdict });
      recordStep(runId, ++idx, {
        name: d.name || '结束判定',
        thought: d.thought || '',
        action: { action: 'finish', verdict: verdict.verdict },
        target: verdict.verdict,
        result: verdict.verdict === 'pass' ? 'ok' : 'fail',
        message: verdict.message,
      });
      return { status: verdict.verdict === 'pass' ? 'passed' : 'failed', verdict, actions, idx };
    }

    const out = await runAgentStep({ d, elements, uiXml, ctx, vars, mission, runId, idx: idx + 1, round, signal, ev });
    idx = out.idx;
    history.push(out.historyLine);
    if (out.step) actions.push(out.step);
    if (out.verifications) verifications.push(...out.verifications);

    // 校验失败当场判失败：验收标准没过就是没过，不许模型自己绕过去
    if (out.hardFail) {
      verdict = finalize(undefined, '', out.historyLine);
      return { status: 'failed', verdict, actions, idx };
    }
  }

  verdict = finalize('fail', `已执行 ${rounds} 轮仍未完成目标（可在任务里调大步数上限）`);
  recordStep(runId, ++idx, {
    name: '超出步数上限',
    action: { action: 'finish', verdict: 'fail' },
    result: 'fail',
    message: verdict.message,
  });
  return { status: 'failed', verdict, actions, idx };
}

/* ---------- 单步执行 + 护栏 ---------- */

/**
 * 执行模型给出的一步。返回 { idx, historyLine, step, hardFail }。
 * step 是编译好的可重放步骤（失败/被拦截的步骤不进轨迹）；
 * hardFail 表示验收断言真的没过——这种情况直接判失败，不让模型继续找借口。
 */
async function runAgentStep({ d, elements, uiXml, ctx, vars, mission, runId, idx, round, signal, ev }) {
  const t0 = Date.now();
  const name = String(d.name || d.thought || d.action || '').slice(0, 80) || d.action;
  const needEl = ['tap', 'long_press', 'input'].includes(d.action);
  // 这次决策模型声称验证了哪几条验收标准（判定引擎只认真实校验，这里只负责取序号）
  const claimed = claimedIndices(d, mission.acceptance.length);

  const pick = (ref) => (ref == null || ref === '' ? null : elements.find((e) => Number(e.ref) === Number(ref)) || null);
  const el = pick(d.ref);

  const done = (row, historyLine, extra = {}) => {
    recordStep(runId, idx, { ...row, thought: d.thought || '', duration: Date.now() - t0 });
    return { idx, historyLine, step: null, hardFail: false, ...extra };
  };

  // 模型编了个不存在的 ref：告诉它，让它下一轮重选，不算任务失败
  if (needEl && !el) {
    return done(
      {
        name,
        action: { action: d.action, ref: d.ref },
        result: 'fail',
        message: `控件 ref=${d.ref} 不在当前界面，已跳过`,
      },
      `${name} → 失败：ref=${d.ref} 不存在，请从当前控件列表里重新选`
    );
  }

  // 不可逆动作护栏：目标/验收标准里没写要做这件事，就不许点
  if (needEl) {
    const hit = DESTRUCTIVE.exec(label(el) || '');
    const asked = hit && new RegExp(hit[0]).test(`${mission.goal}\n${mission.acceptance.join('\n')}`);
    if (hit && !asked) {
      return done(
        {
          name,
          action: { action: d.action, ref: d.ref },
          target: label(el),
          result: 'skip',
          message: `已拦截不可逆操作「${label(el)}」：测试目标里没有要求做这件事`,
        },
        `${name} → 被平台拦截：「${label(el)}」属于不可逆操作，目标里没要求，禁止点击，请换别的路`
      );
    }
  }

  // 文本校验：在当轮真实控件树上跑，和手工步骤用的是同一个断言引擎
  if (d.action === 'check') {
    const scopeEl = pick(d.check?.ref);
    const assertion = buildAssertion(d.check, scopeEl);
    const res = textAssert(elements, assertion, vars);
    const shot = await adb.screenshot(ctx.serial, `run${runId}-r${round}`).catch(() => ({ url: '' }));
    const uiPath = ev?.ui(idx, uiXml) || '';
    recordStep(runId, idx, {
      name,
      thought: d.thought || '',
      action: { action: 'assert', assertion },
      target: res.target,
      result: res.ok ? 'ok' : 'fail',
      message: res.message,
      screenshot: shot.url,
      duration: Date.now() - t0,
    });
    const verifications = toVerifications({
      indices: claimed,
      ok: res.ok,
      kind: 'text',
      detail: res.message,
      evidence: uiPath || shot.url,
    });
    ev?.step(idx, {
      name,
      action: { action: 'assert', assertion },
      result: res.ok ? 'ok' : 'fail',
      message: res.message,
      claimed,
      verifications,
      ui: uiPath,
      screenshot: shot.url,
    });
    return {
      idx,
      historyLine: `${name} → 校验${res.ok ? '通过' : '不通过'}：${res.message}`,
      step: res.ok ? compileAction({ d, el: scopeEl, name }) : null,
      hardFail: !res.ok,
      verifications,
    };
  }

  // 视觉校验：控件树查不出的问题（白屏、布局错乱、图没加载）
  if (d.action === 'check_visual') {
    const shot = await adb.screenshot(ctx.serial, `run${runId}-r${round}`);
    const prompt = renderText(String(d.value || d.check?.prompt || '页面展示正常'), vars);
    let res;
    try {
      res = await visualAssert({
        file: shot.file,
        prompt,
        minConfidence: 0.7,
        context: `任务「${mission.name}」目标：${mission.goal}`,
        signal,
      });
    } catch (e) {
      recordStep(runId, idx, {
        name,
        thought: d.thought || '',
        action: { action: 'assert_visual', assertion: { prompt } },
        result: 'fail',
        message: `视觉校验调用失败：${e.message}`,
        screenshot: shot.url,
        duration: Date.now() - t0,
      });
      return { idx, historyLine: `${name} → 视觉校验没能执行：${e.message}`, step: null, hardFail: false };
    }
    const detail = res.issues?.length
      ? `${res.summary}｜问题：${res.issues.map((i) => `${i.desc}(${i.severity})`).join('；')}`
      : res.summary;
    recordStep(runId, idx, {
      name,
      thought: d.thought || '',
      action: { action: 'assert_visual', assertion: { prompt } },
      target: `视觉验收 置信度 ${res.confidence?.toFixed?.(2) ?? '-'}`,
      result: res.ok ? 'ok' : 'fail',
      message: detail,
      screenshot: shot.url,
      duration: Date.now() - t0,
    });
    // 视觉模型没配就 skipped：判定引擎不把它计为一次真实校验（bug-finder 缺陷②）
    const kind = res.skipped ? 'visual_skipped' : 'visual';
    const verifications = toVerifications({
      indices: claimed,
      ok: res.ok,
      kind,
      detail,
      evidence: shot.url,
    });
    ev?.step(idx, {
      name,
      action: { action: 'assert_visual', assertion: { prompt } },
      result: res.skipped ? 'skipped' : res.ok ? 'ok' : 'fail',
      message: detail,
      claimed,
      verifications,
      screenshot: shot.url,
    });
    return {
      idx,
      historyLine: `${name} → 视觉校验${res.skipped ? '被跳过' : res.ok ? '通过' : '不通过'}：${detail}`,
      step: res.ok && !res.skipped ? compileAction({ d, el: null, name }) : null,
      // 跳过不算硬失败（没配视觉模型不是缺陷），但也不计入真实校验
      hardFail: !res.ok && !res.skipped,
      verifications,
    };
  }

  // 界面操作
  try {
    const out = await act({ d, el, ctx, vars, signal });
    await sleep(SETTLE_MS);
    const shot = await adb.screenshot(ctx.serial, `run${runId}-r${round}`).catch(() => ({ url: '' }));
    recordStep(runId, idx, {
      name,
      thought: d.thought || '',
      action: { action: d.action, value: d.value ?? '', ref: d.ref },
      target: out.target || '',
      result: 'ok',
      message: out.message || '',
      screenshot: shot.url,
      duration: Date.now() - t0,
    });
    return {
      idx,
      historyLine: `${name}（${d.action} ${out.target || ''}）→ 已执行`,
      step: compileAction({ d, el, name }),
      hardFail: false,
    };
  } catch (e) {
    const shot = await adb.screenshot(ctx.serial, `run${runId}-r${round}`).catch(() => ({ url: '' }));
    recordStep(runId, idx, {
      name,
      thought: d.thought || '',
      action: { action: d.action, ref: d.ref },
      result: 'fail',
      message: e.message,
      screenshot: shot.url,
      duration: Date.now() - t0,
    });
    return { idx, historyLine: `${name} → 执行失败：${e.message}`, step: null, hardFail: false };
  }
}

/* ---------- 轨迹重放：复跑不烧 token 的那条路 ---------- */

/**
 * 按上次跑通的轨迹原样重放。
 * 重放用的是 runner 的 execStep——和手工录制的步骤同一套引擎，
 * 所以自愈、断言范围、变量替换这些能力在这里全都是现成的。
 * 任何一步失败就整体返回 false，由调用方决定是否降级回 agent。
 */
async function replayTrace({ mission, trace, ctx, runId, startIdx, signal }) {
  let idx = startIdx;
  let healed = 0;
  const actions = trace.actions.map((a) => ({ ...a }));
  let patched = false;

  for (const [i, action] of actions.entries()) {
    if (signal?.aborted) return { ok: false, idx, healed, cancelled: true };
    const step = { ...action, id: null, name: action.name || `第 ${i + 1} 步` };
    const r = await runOne({ step, ctx, runId, signal, prefix: '回放 ' });
    recordStep(runId, ++idx, r.row);
    if (r.row.result === 'healed') {
      healed++;
      // 自愈找回来的选择器写回轨迹，否则每次回放都要再花一次自愈的钱
      if (r.selector) { actions[i].selector = r.selector; patched = true; }
    }
    if (r.row.result === 'fail') {
      return { ok: false, idx, healed, failedAt: i + 1, message: `${r.row.name}：${r.row.message}` };
    }
  }
  if (patched) patchTrace(trace.id, actions);
  return { ok: true, idx, healed };
}

/* ---------- 对外入口 ---------- */

/**
 * 执行一个任务。
 * mode='auto'：有轨迹先重放，重放挂了自动降级回 agent 重新找路，找到就升一个版本；
 * mode='agent'：强制让 agent 重新找路（改了需求、想重新探路时用）；
 * mode='replay'：只重放，不降级（CI 里想要确定性时用）。
 */
export async function runMission({
  missionId,
  serial,
  batchId = null,
  mode = 'auto',
  runtimeVars = {},
  confirmProd = false,
  onRun,
  signal: outerSignal,
}) {
  const mission = getMission(missionId);
  if (!mission) throw new Error('任务不存在');
  assertTestEnv(mission.env_id, confirmProd);

  // 先判轨迹再连设备：没轨迹却点了「只回放」时，报「还没有轨迹」比报「没连手机」有用
  const trace = mode === 'agent' ? null : activeTrace(mission.id);
  if (mode === 'replay' && !trace) throw new Error('该任务还没有可回放的轨迹，请先用 agent 模式跑通一次');

  const target = await adb.resolveSerial(serial);

  const execMode = trace ? 'replay' : 'agent';
  const runRow = db
    .prepare(
      `INSERT INTO runs (batch_id, mission_id, trace_id, exec_mode, title, serial, mode, status, started_at)
       VALUES (?, ?, ?, ?, ?, ?, 'run', 'running', ?)`
    )
    .run(batchId, mission.id, trace?.id ?? null, execMode, mission.name, target, now());
  const runId = Number(runRow.lastInsertRowid);

  const ac = new AbortController();
  const ctl = { cancelled: false };
  running.set(runId, { ctl, ac });
  const signal = ac.signal;
  // 批次取消时，外层只 abort 批次自己的 signal，这里得跟着停，否则整批取消了任务还在点手机
  if (outerSignal) {
    const relay = () => { ctl.cancelled = true; ac.abort(); };
    if (outerSignal.aborted) relay();
    else outerSignal.addEventListener('abort', relay, { once: true });
  }

  emitEvent('run:start', {
    runId,
    batchId,
    missionId: mission.id,
    title: mission.name,
    serial: target,
    mode: 'run',
    execMode,
  });
  onRun?.(runId);

  let idx = 0;
  const finalize = (status, summary, { verdict = null, usedMode = execMode, traceId = trace?.id ?? null, healed = 0 } = {}) => {
    db.prepare(
      `UPDATE runs SET status=?, summary=?, verdict=?, exec_mode=?, trace_id=?, step_count=?, healed=?, finished_at=? WHERE id=?`
    ).run(
      status,
      String(summary).slice(0, 1500),
      verdict ? JSON.stringify(verdict) : '',
      usedMode,
      traceId,
      idx,
      healed,
      now(),
      runId
    );
    touchMission(mission.id, status, usedMode);
    running.delete(runId);
    emitEvent('run:end', {
      runId,
      batchId,
      missionId: mission.id,
      status,
      summary,
      steps: idx,
      healed,
      execMode: usedMode,
      verdict,
    });
    return { runId, missionId: mission.id, status, summary, steps: idx, healed, execMode: usedMode, verdict };
  };

  try {
    const vars = mergeVars({ envId: mission.env_id, scenario: mission, runtime: runtimeVars });
    const info = await adb.deviceInfo(target);
    await adb.ensureAwake(target, getSetting('devicePin', '') || '');

    const pkg = mission.package_name || vars.packageName || '';
    if (pkg) {
      if (!mission.keepLogin) {
        await adb.stopApp(target, pkg).catch(() => {});
        await sleep(600);
      }
      await adb.launchApp(target, pkg);
      await sleep(2500);
      const shot = await adb.screenshot(target, `run${runId}-launch`).catch(() => ({ url: '' }));
      recordStep(runId, ++idx, {
        name: '启动应用',
        action: { action: 'launch', value: pkg },
        target: pkg,
        result: 'ok',
        message: mission.keepLogin ? '保留登录态（未强杀应用）' : '已强杀应用后重新启动',
        screenshot: shot.url,
      });
    }

    const ctx = { serial: target, info, vars, packageName: pkg, scenarioName: mission.name };

    // 第一条路：有轨迹就先重放
    if (trace) {
      const rep = await replayTrace({ mission, trace, ctx, runId, startIdx: idx, signal });
      idx = rep.idx;
      if (rep.cancelled) return finalize('cancelled', '已取消执行');
      if (rep.ok) {
        bumpTrace(trace.id, 'hit');
        return finalize('passed', `按轨迹 v${trace.version} 回放通过${rep.healed ? `（${rep.healed} 步经自愈，待确认）` : ''}`, {
          usedMode: 'replay',
          healed: rep.healed,
        });
      }
      bumpTrace(trace.id, 'miss');
      recordStep(runId, ++idx, {
        name: '轨迹回放失败，转由 agent 重新找路',
        action: { action: 'fallback' },
        result: 'skip',
        message: `第 ${rep.failedAt} 步失败：${rep.message}`,
      });
      if (mode === 'replay') {
        return finalize('failed', `轨迹 v${trace.version} 回放失败：${rep.message}`, { usedMode: 'replay', healed: rep.healed });
      }
      // 界面已经被走坏了一半，重新拉起应用再交给 agent，避免它在半截页面上瞎猜
      if (pkg) {
        await adb.stopApp(target, pkg).catch(() => {});
        await sleep(600);
        await adb.launchApp(target, pkg);
        await sleep(2500);
      }
    }

    // 第二条路：agent 自己找。开一个证据目录，本次所有 LLM 调用 / 断言 UI / 判定都落盘可回溯
    const ev = openEvidence(runId);
    const res = await agentLoop({ mission, ctx, runId, startIdx: idx, signal, ctl, ev });
    idx = res.idx;
    if (res.verdict) ev.verdict({ runId, missionId: mission.id, status: res.status, ...res.verdict });
    if (res.status === 'cancelled') return finalize('cancelled', '已取消执行', { usedMode: 'agent' });
    if (res.status === 'error') return finalize('error', res.error || '执行出错', { usedMode: 'agent' });

    // 跑通了就把这次走过的路固化下来，下次直接回放
    let newTraceId = trace?.id ?? null;
    let note = '';
    if (res.status === 'passed' && res.actions.length) {
      const saved = saveTrace({
        missionId: mission.id,
        actions: res.actions,
        source: trace ? 'repair' : 'agent',
        note: trace ? `轨迹 v${trace.version} 回放失败后由 agent 重新探明` : 'agent 首次探明',
      });
      newTraceId = saved.id;
      note = trace
        ? `已把新路径存为轨迹 v${saved.version}（旧版本 v${trace.version} 已停用）`
        : `已把本次路径固化为轨迹 v${saved.version}，下次复跑直接回放`;
    }

    const summary = [res.verdict?.message || '', note].filter(Boolean).join('｜');
    return finalize(res.status, summary || '执行结束', {
      verdict: res.verdict,
      usedMode: 'agent',
      traceId: newTraceId,
    });
  } catch (e) {
    return finalize(signal.aborted ? 'cancelled' : 'error', e.message, { usedMode: execMode });
  } finally {
    running.delete(runId);
  }
}

/**
 * 后台启动：agent 找路可能要几分钟，不能让接口一直挂着。
 * 等 runs 行建好就把 runId 还给前端，剩下的进度走 SSE。
 */
export function startMissionRun(opts) {
  return new Promise((resolve, reject) => {
    let settled = false;
    runMission({
      ...opts,
      onRun: (runId) => {
        settled = true;
        resolve({ runId, missionId: Number(opts.missionId), started: true });
      },
    }).catch((e) => {
      if (!settled) reject(e);
      else emitEvent('run:end', { runId: null, missionId: Number(opts.missionId), status: 'error', summary: e.message });
    });
  });
}

/** 任务详情：带轨迹版本和最近执行记录，前端一屏看完 */
export function missionDetail(id) {
  const mission = getMission(id);
  if (!mission) return null;
  const traces = listTraces(mission.id);
  const runs = db
    .prepare('SELECT * FROM runs WHERE mission_id = ? ORDER BY id DESC LIMIT 20')
    .all(mission.id)
    .map((r) => ({ ...r, verdict: safeParse(r.verdict, null), live: isMissionRunning(r.id) }));
  return { ...mission, traces, runs };
}
