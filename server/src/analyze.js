/**
 * 失败分析 + 一键修复：
 * 把失败步骤的上下文（选择器、报错、当时的控件树/截图）交给模型，
 * 让它区分「是产品缺陷」还是「是用例过期」，后者给出可直接应用的步骤补丁。
 * 补丁不会自动生效，必须人工点「应用修复」，应用后步骤标记待确认。
 */
import { db, now, safeParse } from './db.js';
import { chat, parseJson, visionConfigured } from './llm.js';
import { updateStep, getScenario } from './store.js';
import { runScenario } from './runner.js';
import { visualAssert } from './vision.js';
import { SHOTS_DIR } from './paths.js';
import path from 'node:path';
import fs from 'node:fs';

const ANALYZE_SYSTEM = `你是 App 自动化测试的失败归因专家。给你一次失败执行的步骤轨迹，请判断根因并给出可执行的处理建议。

必须区分两类根因：
- "defect"：被测应用真的有问题（报错、崩溃、功能进不去、数据不对、页面空白）→ 应该提缺陷，不要改用例
- "script"：应用没问题，是用例过期（控件改名/改版、少了等待、断言文案变了、步骤顺序不对）→ 可以修用例
- "env"：环境问题（未登录、网络、设备锁屏、权限弹窗、包没装）→ 修环境

严格输出 JSON，不要 markdown：
{
  "rootCause": "defect|script|env",
  "confidence": 0.85,
  "conclusion": "一句话根因",
  "evidence": "从轨迹里引用的关键证据",
  "defect": {"title":"缺陷标题","severity":"high|medium|low","reproduce":"复现步骤","expected":"预期","actual":"实际"},
  "fixes": [
    {"stepId": 12, "reason":"为什么这么改", "patch": {"selector":{"primary":{"by":"text","value":"新文案"}}, "value":"", "assertion":{}, "options":{"timeout":5000}}}
  ],
  "nextActions": ["建议动作"]
}

规则：
1. rootCause=defect 时 fixes 必须为空数组——不要通过改用例来掩盖缺陷。
2. fixes 里的 stepId 必须来自我给你的步骤列表，patch 只放需要改的字段。
3. by 只能取 resId | text | textContains | desc | cls。
4. 证据不足就把 confidence 打低，并在 conclusion 里说明还需要什么信息。`;

function runContext(runId) {
  const run = db.prepare('SELECT * FROM runs WHERE id = ?').get(Number(runId));
  if (!run) throw new Error('执行记录不存在');
  const steps = db
    .prepare('SELECT * FROM run_steps WHERE run_id = ? ORDER BY idx, id')
    .all(Number(runId))
    .map((s) => ({ ...s, action: safeParse(s.action, {}) || {} }));
  const scenario = run.scenario_id ? getScenario(run.scenario_id) : null;
  return { run, steps, scenario };
}

function traceText(steps, scenario) {
  const defs = scenario
    ? scenario.steps
        .map(
          (s) =>
            `stepId=${s.id} #${s.idx} [${s.action}] ${s.name || ''} 选择器=${JSON.stringify(s.selector?.primary || {})} 备选=${JSON.stringify(
              s.selector?.fallbacks || []
            )} 值="${s.value || ''}" 断言=${JSON.stringify(s.assertion || {})}`
        )
        .join('\n')
    : '(无场景定义，可能是 AI 探索式执行)';

  const trace = steps
    .map(
      (s) =>
        `${s.idx}. [${s.action?.action || '?'}] ${s.name || ''} 目标=${s.target || '-'} → ${s.result}${
          s.message ? `｜${s.message}` : ''
        }`
    )
    .join('\n');

  return { defs, trace };
}

export async function analyzeRun(runId, { signal } = {}) {
  const { run, steps, scenario } = runContext(runId);
  const { defs, trace } = traceText(steps, scenario);
  const failed = steps.filter((s) => s.result === 'fail');

  // 有视觉模型时，附带失败那一刻的截图判断，能区分「白屏/布局崩」和「控件改名」
  let visualHint = '';
  const lastShot = failed[failed.length - 1]?.screenshot || steps[steps.length - 1]?.screenshot;
  if (visionConfigured() && lastShot) {
    const file = path.join(SHOTS_DIR, path.basename(lastShot));
    if (fs.existsSync(file)) {
      const v = await visualAssert({
        file,
        prompt: '这个页面是否有异常：报错提示、空白页、加载失败、布局错乱、数据缺失',
        minConfidence: 0.6,
        signal,
      }).catch(() => null);
      if (v) visualHint = `\n【失败时截图的视觉判断】${v.summary}｜置信度 ${v.confidence}｜问题：${(v.issues || []).map((i) => i.desc).join('；') || '无'}`;
    }
  }

  const user = `【场景】${run.title}（${scenario?.package_name || ''}）
【执行结论】${run.status}：${run.summary || ''}

【场景步骤定义】
${defs}

【实际执行轨迹】
${trace}
${visualHint}

请输出归因 JSON。`;

  const { text } = await chat(
    [
      { role: 'system', content: ANALYZE_SYSTEM },
      { role: 'user', content: user },
    ],
    { json: true, temperature: 0.1, maxTokens: 2000, signal }
  );

  const d = parseJson(text);
  const valid = new Set((scenario?.steps || []).map((s) => s.id));
  const fixes = (Array.isArray(d.fixes) ? d.fixes : [])
    .filter((f) => valid.has(Number(f.stepId)))
    .map((f) => ({ ...f, stepId: Number(f.stepId) }));

  const rootCause = ['defect', 'script', 'env'].includes(d.rootCause) ? d.rootCause : 'script';
  const result = {
    rootCause,
    confidence: Number(d.confidence) || 0,
    conclusion: d.conclusion || '',
    evidence: d.evidence || '',
    defect: d.defect || null,
    // 判定为产品缺陷时不允许顺手改用例，否则会掩盖真实问题
    fixes: rootCause === 'defect' ? [] : fixes,
    nextActions: Array.isArray(d.nextActions) ? d.nextActions.slice(0, 6) : [],
    analyzedAt: now(),
  };

  db.prepare('UPDATE runs SET analysis = ? WHERE id = ?').run(JSON.stringify(result), Number(runId));
  return result;
}

const ALLOWED_BY = ['resId', 'text', 'textContains', 'desc', 'cls', 'xpath'];

/** 哪些动作真的用选择器 —— 模型有时会给 launch/wait 这种步骤塞选择器，得挡住 */
const SELECTOR_ACTIONS = new Set(['tap', 'long_press', 'input', 'swipe']);
const ASSERT_ACTIONS = new Set(['assert', 'assert_visual', 'if']);

/** 应用修复：只允许改 selector / value / assertion / options，改完标记待确认 */
export function applyFixes(runId, stepIds = []) {
  const run = db.prepare('SELECT * FROM runs WHERE id = ?').get(Number(runId));
  if (!run) throw new Error('执行记录不存在');
  const analysis = safeParse(run.analysis, null);
  if (!analysis?.fixes?.length) throw new Error('该执行没有可应用的修复建议，请先做失败分析');

  const want = stepIds.length ? new Set(stepIds.map(Number)) : null;
  const applied = [];
  const skipped = [];

  for (const f of analysis.fixes) {
    if (want && !want.has(Number(f.stepId))) continue;
    const cur = db.prepare('SELECT * FROM steps WHERE id = ?').get(Number(f.stepId));
    if (!cur) {
      skipped.push({ stepId: f.stepId, why: '步骤不存在' });
      continue;
    }
    // 模型可能给出别的场景的 stepId，只允许改这次失败场景自己的步骤
    if (run.scenario_id && Number(cur.scenario_id) !== Number(run.scenario_id)) {
      skipped.push({ stepId: cur.id, why: '不属于本次失败的场景' });
      continue;
    }

    const patch = {};
    if (f.patch?.selector) {
      if (!SELECTOR_ACTIONS.has(cur.action)) {
        skipped.push({ stepId: cur.id, why: `${cur.action} 步骤不使用选择器` });
      } else {
        const sel = safeParse(cur.selector, {}) || {};
        const p = f.patch.selector.primary;
        if (p?.by && ALLOWED_BY.includes(p.by) && String(p.value || '').trim()) {
          // 老的主选择器降级成备选，保留回滚可能
          const olds = [sel.primary, ...(sel.fallbacks || [])].filter((r) => r && r.by);
          patch.selector = { ...sel, primary: { by: p.by, value: String(p.value).trim() }, fallbacks: olds.slice(0, 3) };
        }
        if (Array.isArray(f.patch.selector.fallbacks)) {
          const fb = f.patch.selector.fallbacks.filter((r) => r?.by && ALLOWED_BY.includes(r.by) && r.value);
          patch.selector = { ...(patch.selector || sel), fallbacks: fb.slice(0, 4) };
        }
      }
    }
    if (f.patch?.value !== undefined) patch.value = String(f.patch.value);
    if (f.patch?.assertion && typeof f.patch.assertion === 'object') {
      if (ASSERT_ACTIONS.has(cur.action)) patch.assertion = f.patch.assertion;
      else skipped.push({ stepId: cur.id, why: `${cur.action} 步骤没有断言` });
    }
    if (f.patch?.options && typeof f.patch.options === 'object') {
      patch.options = { ...(safeParse(cur.options, {}) || {}), ...f.patch.options };
    }
    if (!Object.keys(patch).length) continue;

    patch.state = 'pending_confirm';
    patch.healNote = `AI 修复（${analysis.rootCause}）：${f.reason || analysis.conclusion || ''}`;
    updateStep(cur.id, patch);
    applied.push({ stepId: cur.id, reason: f.reason || '' });
  }

  if (!applied.length) {
    throw new Error(
      `修复建议里没有可安全应用的字段${skipped.length ? `：${skipped.map((s) => `#${s.stepId} ${s.why}`).join('；')}` : ''}`
    );
  }
  return { applied, skipped, scenarioId: run.scenario_id };
}

/** 应用修复并立刻重跑该场景，验证修复是否有效 */
export async function applyAndRerun(runId, { stepIds = [], serial } = {}) {
  const { applied, skipped, scenarioId } = applyFixes(runId, stepIds);
  if (!scenarioId) throw new Error('该执行没有关联场景，无法重跑');
  const res = await runScenario({ scenarioId, serial, mode: 'run', confirmProd: true });
  return { applied, skipped, rerun: res };
}

/** 批次级结论：把每条失败原因汇总成一份可发出去的报告 */
const REPORT_SYSTEM = `你是测试负责人，需要把一次回归的结果写成简洁的测试结论。
严格输出 JSON：
{"conclusion":"整体结论","passRate":"通过率描述","defects":[{"title":"","severity":"high|medium|low","scenario":"","evidence":""}],"risks":["风险"],"nextActions":["后续动作"]}
只依据我给的数据，不要编造缺陷。用例本身过期导致的失败要标注为「用例维护」而不是缺陷。`;

export async function reportBatch(batchId, { signal } = {}) {
  const batch = db.prepare('SELECT * FROM batches WHERE id = ?').get(Number(batchId));
  if (!batch) throw new Error('批次不存在');
  const runs = db.prepare('SELECT * FROM runs WHERE batch_id = ? ORDER BY id').all(Number(batchId));
  if (!runs.length) throw new Error('该批次没有执行记录');

  const detail = runs
    .map((r) => {
      const steps = db.prepare('SELECT idx, name, result, message FROM run_steps WHERE run_id = ? ORDER BY idx').all(r.id);
      const bad = steps.filter((s) => s.result === 'fail' || s.result === 'healed');
      const an = safeParse(r.analysis, null);
      // 任务和场景要分清楚：任务是「目标+验收标准」，失败原因得看验收标准哪条没达成
      const kind = r.mission_id ? `任务（${r.exec_mode === 'replay' ? '轨迹回放' : 'agent 找路'}）` : '场景';
      const verdict = safeParse(r.verdict, null);
      const unmet = (verdict?.criteria || []).filter((c) => c.status !== 'verified');
      return `- ${kind}「${r.title}」：${r.status}｜${r.summary || ''}${
        an ? `｜已分析根因=${an.rootCause}(${an.conclusion})` : ''
      }${unmet.length ? `\n  未取证/未通过的验收：${unmet.map((c) => `${c.text}${c.evidence ? `（${c.evidence}）` : ''}`).join('；')}` : ''}${
        bad.length ? `\n  异常步骤：${bad.map((s) => `#${s.idx} ${s.name} ${s.result} ${s.message}`).join('；')}` : ''
      }`;
    })
    .join('\n');

  const { text } = await chat(
    [
      { role: 'system', content: REPORT_SYSTEM },
      {
        role: 'user',
        content: `【批次】${batch.name}
总数 ${batch.total}｜通过 ${batch.passed}｜失败 ${batch.failed}｜自愈步骤 ${batch.healed}
【明细】
${detail}

请输出测试结论 JSON。`,
      },
    ],
    { json: true, temperature: 0.2, maxTokens: 2000, signal }
  );

  const d = parseJson(text);
  const report = { ...d, generatedAt: now() };
  db.prepare('UPDATE batches SET report = ? WHERE id = ?').run(JSON.stringify(report), Number(batchId));
  return report;
}
