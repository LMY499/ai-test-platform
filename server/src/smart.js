/**
 * 智能测试 Agent：给一个包名和一句意图，自己完成
 *   登录 → 探索页面 → 归纳测试点 → 规划旅程 → 并发生成可执行场景
 * 生成的场景都是「步骤 + 主备选择器」形式，可以直接回归、可以人工改。
 */
import { db, now, safeParse, getSetting } from './db.js';
import { emitEvent } from './bus.js';
import { chat, parseJson } from './llm.js';
import * as adb from './adb.js';
import { selectorFromElement } from './selector.js';
import { createScenario, mergeVars, getScenario, assertTestEnv } from './store.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MAX_EXPLORE = 14;

const running = new Map(); // smartRunId -> {ctl, ac}
export const isSmartRunning = (id) => running.has(Number(id));
export function cancelSmart(id) {
  const h = running.get(Number(id));
  if (!h) return false;
  h.ctl.cancelled = true;
  h.ac.abort();
  return true;
}

/* ---------- 阶段 1：探索 ---------- */

const EXPLORE_SYSTEM = `你是 App 探索智能体。目标是把这个 App 的主要功能页面走一遍，摸清有哪些模块、每个模块有什么能测的东西。
每轮我给你当前页面的控件列表和已经去过的页面，你决定下一步。

可用动作（严格 JSON，不要 markdown）：
{"thought":"为什么这么走","action":"tap","ref":12,"pageName":"当前页面叫什么","observations":["这个页面能测什么"],"findings":[{"desc":"点了没反应/列表为空/报错","severity":"low|medium|high"}]}
action 可选：tap | swipe(带 direction) | key(value=back) | done(探索够了)

规则：
1. 优先走底部 tab 和首页主要入口，把一级页面走全，再挑 1-2 个二级页面看看。
2. 不要重复进同一个页面。想回退用 key back。
3. 不要点「退出登录/注销/删除/支付/提交订单」这类破坏性或不可逆按钮。
4. pageName 用中文短语，如「首页」「消息列表」「我的-设置」。
5. observations 写这个页面上值得测的功能点，一句一条。
6. findings 只在真的发现异常时写（点了无反应、空数据、报错、加载失败），没有就给空数组。
7. 覆盖到主要模块后输出 action=done。`;

async function exploreApp({ smartRunId, serial, packageName, intent, signal }) {
  const explored = [];
  const findings = [];
  const seen = new Set();

  for (let round = 1; round <= MAX_EXPLORE; round++) {
    if (signal?.aborted) break;
    let elements = [];
    try {
      elements = await adb.dumpUi(serial);
    } catch (e) {
      findings.push({ desc: `控件树抓取失败：${e.message}`, severity: 'medium' });
      await adb.keyEvent(serial, 'KEYCODE_BACK').catch(() => {});
      await sleep(1200);
      continue;
    }
    const focus = await adb.currentActivity(serial).catch(() => ({ packageName: '', activity: '' }));
    const shot = await adb.screenshot(serial, `smart${smartRunId}-r${round}`).catch(() => ({ url: '' }));

    const user = `【被测应用】${packageName}
【测试意图】${intent || '覆盖主要功能'}
【已探索页面】${explored.map((p) => p.name).join('、') || '(无)'}
【当前 Activity】${focus.packageName}/${focus.activity}
【当前控件】
${adb.uiToPrompt(elements, 70)}

请输出下一步 JSON。`;

    let d;
    try {
      const { text } = await chat(
        [
          { role: 'system', content: EXPLORE_SYSTEM },
          { role: 'user', content: user },
        ],
        { json: true, temperature: 0.2, maxTokens: 800, signal }
      );
      d = parseJson(text);
    } catch (e) {
      findings.push({ desc: `探索决策失败：${e.message}`, severity: 'low' });
      break;
    }

    const pageName = d.pageName || `页面${round}`;
    if (!seen.has(pageName)) {
      seen.add(pageName);
      explored.push({
        name: pageName,
        activity: `${focus.packageName}/${focus.activity}`,
        screenshot: shot.url,
        observations: (d.observations || []).slice(0, 8),
        elements: elements
          .filter((e) => e.clickable || e.editable)
          .slice(0, 25)
          .map((e) => ({ text: e.text, desc: e.desc, resId: e.resId, cls: e.cls, editable: e.editable })),
      });
    }
    for (const f of d.findings || []) findings.push({ ...f, page: pageName });

    db.prepare('UPDATE smart_runs SET explored = ?, findings = ? WHERE id = ?').run(
      JSON.stringify(explored),
      JSON.stringify(findings),
      smartRunId
    );
    emitEvent('smart:explore', { smartRunId, round, page: pageName, screenshot: shot.url, thought: d.thought, findings: d.findings || [] });

    if (d.action === 'done') break;

    try {
      if (d.action === 'tap') {
        const el = elements.find((e) => e.ref === Number(d.ref));
        if (el) await adb.tap(serial, el.bounds.cx, el.bounds.cy);
      } else if (d.action === 'swipe') {
        const info = await adb.deviceInfo(serial);
        const dir = d.direction === 'down' ? 'down' : 'up';
        const y1 = dir === 'up' ? info.height * 0.75 : info.height * 0.3;
        const y2 = dir === 'up' ? info.height * 0.3 : info.height * 0.75;
        await adb.swipe(serial, info.width / 2, y1, info.width / 2, y2, 350);
      } else if (d.action === 'key') {
        await adb.keyEvent(serial, 'KEYCODE_BACK');
      }
    } catch (e) {
      findings.push({ desc: `动作执行失败：${e.message}`, severity: 'low', page: pageName });
    }
    await sleep(1800);
  }

  return { explored, findings };
}

/* ---------- 阶段 2：规划旅程与测试点 ---------- */

const PLAN_SYSTEM = `你是资深测试架构师。根据探索到的页面信息，规划「用户旅程」——每条旅程是一个可以端到端跑通的业务流程，附带这条旅程要验证的测试点。

严格输出 JSON：
{"journeys":[{"name":"旅程名","module":"所属模块","entry":"入口控件的文本或描述","testPoints":["要验证什么","..."],"steps":[{"name":"步骤说明","action":"tap","targetText":"控件上的文字或描述","value":"","assertContains":[]}]}]}

规则：
1. 每条旅程 3-8 步，steps 里的 targetText 必须是探索信息里真实出现过的控件文字/描述，不能编造。
2. action 只能是 tap | input | swipe | key | wait | assert | assert_visual。
3. input 步骤要给 value；需要账号密码时用变量 \${username} \${password}。
4. 每条旅程最后至少有一个 assert（校验页面文字）或 assert_visual（校验页面视觉，assertPrompt 写验收要求）。
5. 不要规划退出登录、支付下单、删除数据这类不可逆操作。
6. 旅程数量 3-8 条，覆盖主要模块，按业务价值排序。`;

async function planJourneys({ smartRunId, explored, findings, intent, signal }) {
  const pages = explored
    .map(
      (p) =>
        `## ${p.name}（${p.activity}）\n可测点：${(p.observations || []).join('；') || '无'}\n控件：${p.elements
          .map((e) => `${e.text || e.desc || e.resId}${e.editable ? '(输入框)' : ''}`)
          .filter(Boolean)
          .join('、')}`
    )
    .join('\n\n');

  const { text } = await chat(
    [
      { role: 'system', content: PLAN_SYSTEM },
      {
        role: 'user',
        content: `【测试意图】${intent || '覆盖主要功能回归'}
【探索到的页面】
${pages}

【探索中发现的异常】
${findings.map((f) => `- ${f.page || ''} ${f.desc}`).join('\n') || '无'}

请输出旅程规划 JSON。`,
      },
    ],
    { json: true, temperature: 0.3, maxTokens: 3500, signal }
  );

  const d = parseJson(text);
  const list = Array.isArray(d.journeys) ? d.journeys : [];
  const rows = [];
  for (const j of list.slice(0, 10)) {
    const r = db
      .prepare(
        `INSERT INTO journeys (smart_run_id, name, module, entry, test_points, status, created_at)
         VALUES (?, ?, ?, ?, ?, 'planned', ?)`
      )
      .run(
        smartRunId,
        j.name || '未命名旅程',
        j.module || '',
        j.entry || '',
        JSON.stringify(j.testPoints || []),
        now()
      );
    rows.push({ id: Number(r.lastInsertRowid), ...j });
  }
  emitEvent('smart:plan', { smartRunId, journeys: rows.map((r) => ({ id: r.id, name: r.name, module: r.module, testPoints: r.testPoints })) });
  return rows;
}

/* ---------- 阶段 3：并发生成场景 ---------- */

/** 把 LLM 给的 targetText 落到真实控件上，生成主备选择器 */
function selectorForText(pagesElements, targetText) {
  const t = String(targetText || '').trim().toLowerCase();
  if (!t) return null;
  const exact = pagesElements.find(
    (e) => (e.text || '').toLowerCase() === t || (e.desc || '').toLowerCase() === t
  );
  const partial =
    exact ||
    pagesElements.find((e) => (e.text || '').toLowerCase().includes(t) || (e.desc || '').toLowerCase().includes(t));
  if (partial) return selectorFromElement(partial);
  // 探索信息里没见过：退化成文本包含匹配，执行时若失败会走 AI 自愈
  return { primary: { by: 'textContains', value: targetText }, fallbacks: [{ by: 'desc', value: targetText }], snapshot: { text: targetText } };
}

async function materialize({ journey, explored, packageName, envId, smartRun }) {
  const pool = explored.flatMap((p) => p.elements.map((e) => ({ ...e, bounds: null })));
  const steps = (journey.steps || []).slice(0, 15).map((s) => {
    const action = ['tap', 'input', 'swipe', 'key', 'wait', 'assert', 'assert_visual'].includes(s.action)
      ? s.action
      : 'tap';
    const base = { name: s.name || '', action, value: s.value || '', options: {}, assertion: {}, selector: {} };
    if (action === 'assert') base.assertion = { contains: s.assertContains || [], notContains: s.assertNotContains || [] };
    if (action === 'assert_visual') base.assertion = { prompt: s.assertPrompt || s.name || '页面展示正常', minConfidence: 0.7 };
    if (action === 'swipe') base.options = { direction: s.direction || 'up' };
    if (action === 'key') base.value = s.value || 'back';
    if (action === 'wait') base.options = { seconds: Number(s.seconds) || 2 };
    if (action === 'tap' || action === 'input') {
      const sel = selectorForText(pool, s.targetText || s.name);
      if (sel) base.selector = sel;
    }
    return base;
  });

  if (!steps.length) throw new Error('模型没有给出可用步骤');

  // 探索阶段会把 App 点到任意页面，旅程必须自己从首页重新开始，
  // 否则第一步就落在上次留下的页面上（如换算 tab），场景不可重复执行。
  steps.unshift({
    name: '重启被测 App 回到首页',
    action: 'launch',
    value: '',
    options: { restart: true },
    assertion: {},
    selector: {},
  });

  const scenario = createScenario({
    name: journey.name,
    packageName,
    envId,
    module: journey.module || '',
    description: `智能测试生成｜测试点：${(journey.testPoints || []).join('；')}`,
    source: 'smart',
    keepLogin: true,
    steps,
  });

  db.prepare('UPDATE journeys SET scenario_id = ?, status = ?, step_count = ?, message = ? WHERE id = ?').run(
    scenario.id,
    'done',
    steps.length,
    '',
    journey.id
  );
  return { journeyId: journey.id, scenarioId: scenario.id, name: scenario.name, steps: steps.length };
}

/* ---------- 主流程 ---------- */

export async function startSmartRun({ name, packageName, envId, serial, intent, concurrency = 2, confirmProd = false }) {
  if (!packageName) throw new Error('请填写被测应用包名');
  assertTestEnv(envId, confirmProd);
  const target = await adb.resolveSerial(serial);

  const r = db
    .prepare(
      `INSERT INTO smart_runs (name, package_name, env_id, serial, intent, concurrency, phase, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'login', 'running', ?)`
    )
    .run(
      name || `智能测试 ${new Date().toLocaleString('zh-CN')}`,
      packageName,
      envId ? Number(envId) : null,
      target,
      intent || '',
      Math.min(Math.max(Number(concurrency) || 2, 1), 4),
      now()
    );
  const smartRunId = Number(r.lastInsertRowid);

  const ctl = { cancelled: false };
  const ac = new AbortController();
  running.set(smartRunId, { ctl, ac });
  emitEvent('smart:start', { smartRunId, packageName, serial: target });

  const phase = (p) => {
    db.prepare('UPDATE smart_runs SET phase = ? WHERE id = ?').run(p, smartRunId);
    emitEvent('smart:phase', { smartRunId, phase: p });
  };
  const fail = (msg) => {
    db.prepare(`UPDATE smart_runs SET status='error', error=?, finished_at=? WHERE id=?`).run(msg, now(), smartRunId);
    emitEvent('smart:end', { smartRunId, status: 'error', error: msg });
  };

  (async () => {
    try {
      const vars = mergeVars({ envId, scenario: null, runtime: {} });

      // 阶段 0：起 App（登录态由 keepLogin 思路复用，不强杀）
      await adb.ensureAwake(target, getSetting('devicePin', '') || '');
      await adb.launchApp(target, packageName);
      await sleep(3500);

      phase('explore');
      const { explored, findings } = await exploreApp({
        smartRunId,
        serial: target,
        packageName,
        intent,
        signal: ac.signal,
      });
      if (ctl.cancelled) throw new Error('已取消');
      if (!explored.length) throw new Error('没有探索到任何页面，请确认 App 已登录且能正常打开');

      phase('plan');
      const journeys = await planJourneys({ smartRunId, explored, findings, intent, signal: ac.signal });
      if (!journeys.length) throw new Error('模型没有规划出可用旅程');

      phase('generate');
      const limit = Math.min(Math.max(Number(concurrency) || 2, 1), 4);
      const queue = [...journeys];
      const results = [];
      await Promise.all(
        Array.from({ length: limit }, async () => {
          while (queue.length) {
            if (ctl.cancelled) return;
            const j = queue.shift();
            db.prepare(`UPDATE journeys SET status='generating' WHERE id=?`).run(j.id);
            emitEvent('smart:generate', { smartRunId, journeyId: j.id, name: j.name, status: 'generating' });
            try {
              const out = await materialize({ journey: j, explored, packageName, envId, smartRun: smartRunId });
              results.push(out);
              emitEvent('smart:generate', { smartRunId, journeyId: j.id, name: j.name, status: 'done', ...out });
            } catch (e) {
              db.prepare(`UPDATE journeys SET status='failed', message=? WHERE id=?`).run(e.message, j.id);
              emitEvent('smart:generate', { smartRunId, journeyId: j.id, name: j.name, status: 'failed', error: e.message });
            }
          }
        })
      );

      db.prepare(`UPDATE smart_runs SET phase='done', status=?, finished_at=? WHERE id=?`).run(
        ctl.cancelled ? 'cancelled' : 'done',
        now(),
        smartRunId
      );
      emitEvent('smart:end', {
        smartRunId,
        status: ctl.cancelled ? 'cancelled' : 'done',
        scenarios: results.length,
        findings: findings.length,
      });
    } catch (e) {
      fail(e.message);
    } finally {
      running.delete(smartRunId);
    }
  })();

  return { smartRunId, serial: target };
}

export function smartDetail(id) {
  const row = db.prepare('SELECT * FROM smart_runs WHERE id = ?').get(Number(id));
  if (!row) return null;
  const journeys = db.prepare('SELECT * FROM journeys WHERE smart_run_id = ? ORDER BY id').all(Number(id));
  return {
    ...row,
    explored: safeParse(row.explored, []) || [],
    findings: safeParse(row.findings, []) || [],
    running: isSmartRunning(id),
    journeys: journeys.map((j) => ({ ...j, test_points: safeParse(j.test_points, []) || [] })),
  };
}

export const listSmartRuns = () =>
  db
    .prepare(
      `SELECT s.*, (SELECT COUNT(*) FROM journeys WHERE smart_run_id = s.id) AS journey_count,
              (SELECT COUNT(*) FROM journeys WHERE smart_run_id = s.id AND scenario_id IS NOT NULL) AS scenario_count
       FROM smart_runs s ORDER BY s.id DESC LIMIT 50`
    )
    .all()
    .map((r) => ({ ...r, findings: safeParse(r.findings, []) || [], explored: undefined }));
