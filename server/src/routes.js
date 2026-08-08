import express from 'express';
import { db, now, getSetting, setSetting, safeParse } from './db.js';
import { config } from './config.js';
import * as adb from './adb.js';
import {
  DEFAULT_LLM,
  DEFAULT_VISION,
  llmConfig,
  visionConfig,
  llmConfigured,
  visionConfigured,
  pingLlm,
} from './llm.js';
import { generateScenarios, importScenarios, suggestAssertions, designCases, refineCases, chatCases, expandCoverage, casesFromRows, casesToMarkdown } from './generator.js';
import { runScenario, flattenSteps } from './runner.js';
import { runBatch, cancelBatch, isBatchRunning, batchDetail } from './batch.js';
import { startSmartRun, cancelSmart, smartDetail, listSmartRuns } from './smart.js';
import { analyzeRun, applyFixes, applyAndRerun, reportBatch } from './analyze.js';
import { captureFrame, inspect, recordAction, recordRaw, recordPoint } from './recorder.js';
import {
  listEnvs, getEnv, createEnv, updateEnv, deleteEnv,
  listScenarios, getScenario, createScenario, updateScenario, deleteScenario,
  listSteps, insertStep, updateStep, deleteStep, moveStep, confirmStep, pendingSteps,
  listMissions, createMission, updateMission, deleteMission,
  listTraces, getTrace, retireTrace,
  mergeVars, STEP_ACTIONS,
} from './store.js';
import { startMissionRun, cancelMissionRun, isMissionRunning, missionDetail } from './agent.js';
import { listTasks, createTask, updateTask, deleteTask, triggerTask, sendWebhook, describeCron } from './tasks.js';
import { bus } from './bus.js';

export const api = express.Router();

const ok = (res, data) => res.json({ ok: true, data });
const wrap = (fn) => (req, res) => {
  Promise.resolve(fn(req, res)).catch((e) => res.status(400).json({ ok: false, error: e.message }));
};
const mask = (k) => (k ? `${k.slice(0, 6)}****${k.slice(-4)}` : '');
const needLlm = () => {
  if (!llmConfigured()) throw new Error('请先在「系统设置」配置大模型 Base URL / API Key / 模型名');
};
const needVision = () => {
  if (!visionConfigured()) throw new Error('识别设计图需要视觉模型：请先在「系统设置」启用并配置视觉模型');
};

/* ---------------- 系统设置 ---------------- */

api.get(
  '/settings',
  wrap(async (_req, res) => {
    const cfg = llmConfig();
    const v = visionConfig();
    ok(res, {
      llm: { ...cfg, apiKey: mask(cfg.apiKey) },
      hasApiKey: Boolean(cfg.apiKey),
      vision: { ...v, apiKey: mask(getSetting('vision', {})?.apiKey || '') },
      visionReady: visionConfigured(),
      devicePin: getSetting('devicePin', '') ? '****' : '',
      allowShell: !!getSetting('allowShell', false),
      // 进程级总开关：没设 ALLOW_SHELL=1 时，即便 UI 开关打开也执行不了，前端据此灰掉开关
      shellEnvAllowed: config.allowShellEnv,
      defaults: { llm: DEFAULT_LLM, vision: DEFAULT_VISION },
      adbAvailable: await adb.adbAvailable(),
    });
  })
);

api.put(
  '/settings/llm',
  wrap((req, res) => {
    const cur = llmConfig();
    const b = req.body || {};
    setSetting('llm', {
      baseUrl: String(b.baseUrl ?? cur.baseUrl).trim(),
      model: String(b.model ?? cur.model).trim(),
      apiKey: b.apiKey && !b.apiKey.includes('****') ? String(b.apiKey).trim() : cur.apiKey,
      temperature: Number(b.temperature ?? cur.temperature),
      maxTokens: Number(b.maxTokens ?? cur.maxTokens),
    });
    ok(res, { saved: true, hasApiKey: Boolean(llmConfig().apiKey) });
  })
);

api.put(
  '/settings/vision',
  wrap((req, res) => {
    const cur = getSetting('vision', {}) || {};
    const b = req.body || {};
    setSetting('vision', {
      enabled: b.enabled === undefined ? !!cur.enabled : !!b.enabled,
      baseUrl: String(b.baseUrl ?? cur.baseUrl ?? '').trim(),
      model: String(b.model ?? cur.model ?? '').trim(),
      apiKey: b.apiKey && !b.apiKey.includes('****') ? String(b.apiKey).trim() : cur.apiKey || '',
    });
    ok(res, { saved: true, ready: visionConfigured() });
  })
);

api.put(
  '/settings/device',
  wrap((req, res) => {
    const b = req.body || {};
    if (b.devicePin !== undefined && !String(b.devicePin).includes('*')) {
      setSetting('devicePin', String(b.devicePin).replace(/\D/g, ''));
    }
    if (b.allowShell !== undefined) setSetting('allowShell', !!b.allowShell);
    ok(res, { saved: true });
  })
);

api.post('/settings/llm/test', wrap(async (_req, res) => ok(res, await pingLlm())));

api.post(
  '/settings/webhook/test',
  wrap(async (req, res) => {
    const { url, kind = 'feishu' } = req.body || {};
    if (!url) throw new Error('请填写 Webhook 地址');
    ok(res, await sendWebhook(url, kind, '【连通性测试】Pathfinder AI 测试平台 Webhook 配置成功。'));
  })
);

/* ---------------- 设备 / 投屏 / 拾取 ---------------- */

api.get(
  '/devices',
  wrap(async (_req, res) => {
    if (!(await adb.adbAvailable())) return ok(res, { adbAvailable: false, devices: [] });
    const devices = await adb.listDevices();
    const detailed = await Promise.all(
      devices.map(async (d) => {
        if (d.state !== 'device') return d;
        try {
          const [info, focus] = await Promise.all([adb.deviceInfo(d.serial), adb.currentActivity(d.serial)]);
          return { ...d, ...info, focus };
        } catch {
          return d;
        }
      })
    );
    ok(res, { adbAvailable: true, devices: detailed });
  })
);

api.get(
  '/devices/:serial/packages',
  wrap(async (req, res) => ok(res, await adb.listPackages(await adb.resolveSerial(req.params.serial), String(req.query.q || ''))))
);

api.get(
  '/devices/:serial/screenshot',
  wrap(async (req, res) => ok(res, await adb.screenshot(await adb.resolveSerial(req.params.serial), 'preview')))
);

api.get(
  '/devices/:serial/ui',
  wrap(async (req, res) => {
    const serial = await adb.resolveSerial(req.params.serial);
    const elements = await adb.dumpUi(serial);
    ok(res, { count: elements.length, elements: elements.slice(0, 300), focus: await adb.currentActivity(serial) });
  })
);

api.post(
  '/devices/:serial/unlock',
  wrap(async (req, res) => {
    const serial = await adb.resolveSerial(req.params.serial);
    const r = await adb.ensureAwake(serial, getSetting('devicePin', '') || '');
    ok(res, { ...r, focus: await adb.currentActivity(serial) });
  })
);

api.post(
  '/devices/:serial/launch',
  wrap(async (req, res) => {
    const serial = await adb.resolveSerial(req.params.serial);
    const pkg = String(req.body?.packageName || '');
    if (!pkg) throw new Error('请提供包名');
    if (req.body?.restart) await adb.stopApp(serial, pkg).catch(() => {});
    await adb.ensureAwake(serial, getSetting('devicePin', '') || '');
    await adb.launchApp(serial, pkg);
    ok(res, { launched: pkg });
  })
);

/** 投屏帧：截图 + 控件热区 */
api.get(
  '/mirror/:serial',
  wrap(async (req, res) => ok(res, await captureFrame(req.params.serial, { withUi: req.query.ui !== '0' })))
);

/** 检查元素：点图上一个位置，返回控件详情 + 推荐选择器 */
api.post(
  '/mirror/:serial/inspect',
  wrap(async (req, res) => ok(res, await inspect({ serial: req.params.serial, x: req.body?.x, y: req.body?.y })))
);

/** 投屏直接操作（不录制） */
api.post(
  '/mirror/:serial/act',
  wrap(async (req, res) => {
    const serial = await adb.resolveSerial(req.params.serial);
    const { action = 'tap', x, y, value = '', direction = 'up' } = req.body || {};
    const info = await adb.deviceInfo(serial);
    if (action === 'tap') await adb.tap(serial, x, y);
    else if (action === 'long_press') await adb.longPress(serial, x, y);
    else if (action === 'input') await adb.inputText(serial, value);
    else if (action === 'key') await adb.keyEvent(serial, { back: 'KEYCODE_BACK', home: 'KEYCODE_HOME', enter: 'KEYCODE_ENTER' }[value] || 'KEYCODE_BACK');
    else if (action === 'swipe') {
      const map = {
        up: [info.width / 2, info.height * 0.75, info.width / 2, info.height * 0.3],
        down: [info.width / 2, info.height * 0.3, info.width / 2, info.height * 0.75],
        left: [info.width * 0.85, info.height / 2, info.width * 0.15, info.height / 2],
        right: [info.width * 0.15, info.height / 2, info.width * 0.85, info.height / 2],
      };
      await adb.swipe(serial, ...(map[direction] || map.up), 350);
    } else throw new Error(`不支持的动作：${action}`);
    await new Promise((r) => setTimeout(r, 1000));
    ok(res, await captureFrame(serial, { withUi: true }));
  })
);

/* ---------------- 录制 ---------------- */

api.post(
  '/record/:scenarioId/pick',
  wrap(async (req, res) =>
    ok(res, await recordAction({ scenarioId: Number(req.params.scenarioId), ...(req.body || {}) }))
  )
);

api.post(
  '/record/:scenarioId/raw',
  wrap(async (req, res) =>
    ok(res, await recordRaw({ scenarioId: Number(req.params.scenarioId), ...(req.body || {}) }))
  )
);

api.post(
  '/record/:scenarioId/point',
  wrap(async (req, res) =>
    ok(res, await recordPoint({ scenarioId: Number(req.params.scenarioId), ...(req.body || {}) }))
  )
);

/* ---------------- 环境 ---------------- */

api.get('/envs', wrap((_req, res) => ok(res, listEnvs())));
api.get('/envs/:id', wrap((req, res) => ok(res, getEnv(req.params.id) || null)));
api.post('/envs', wrap((req, res) => ok(res, createEnv(req.body || {}))));
api.put('/envs/:id', wrap((req, res) => ok(res, updateEnv(req.params.id, req.body || {}))));
api.delete('/envs/:id', wrap((req, res) => { deleteEnv(req.params.id); ok(res, { deleted: true }); }));

/** 变量预览：看清最终生效的变量与来源优先级 */
api.get(
  '/envs/:id/vars',
  wrap((req, res) => {
    const scenarioId = req.query.scenarioId ? Number(req.query.scenarioId) : 0;
    const scenario = scenarioId ? getScenario(scenarioId, { withSteps: false }) : null;
    const merged = mergeVars({ envId: Number(req.params.id), scenario, runtime: {} });
    ok(res, { merged: { ...merged, password: merged.password ? '******' : '' }, priority: '运行时 > 场景 > 环境' });
  })
);

/* ---------------- 场景 & 步骤 ---------------- */

api.get(
  '/scenarios',
  wrap((req, res) =>
    ok(res, listScenarios({
      kind: req.query.kind || '',
      packageName: req.query.packageName || '',
      envId: req.query.envId || '',
      q: req.query.q || '',
    }))
  )
);

api.get('/scenarios/:id', wrap((req, res) => {
  const sc = getScenario(req.params.id);
  if (!sc) throw new Error('场景不存在');
  ok(res, sc);
}));

api.post('/scenarios', wrap((req, res) => ok(res, createScenario(req.body || {}))));
api.put('/scenarios/:id', wrap((req, res) => ok(res, updateScenario(req.params.id, req.body || {}))));
api.delete('/scenarios/:id', wrap((req, res) => { deleteScenario(req.params.id); ok(res, { deleted: true }); }));

api.post(
  '/scenarios/:id/copy',
  wrap((req, res) => {
    const sc = getScenario(req.params.id);
    if (!sc) throw new Error('场景不存在');
    ok(res, createScenario({
      name: `${sc.name} 副本`,
      packageName: sc.package_name,
      envId: sc.env_id,
      kind: sc.kind,
      module: sc.module,
      description: sc.description,
      source: sc.source,
      keepLogin: sc.keepLogin,
      variables: sc.variables,
      steps: sc.steps,
    }));
  })
);

/** 展开后的执行序列（含公共场景引用），编辑器里预览用 */
api.get(
  '/scenarios/:id/flat',
  wrap((req, res) => {
    const flat = flattenSteps(Number(req.params.id));
    ok(res, flat.map((s, i) => ({ order: i + 1, from: s._from || '', broken: s._broken || '', id: s.id, name: s.name, action: s.action, selector: s.selector, value: s.value, state: s.state })));
  })
);

api.get('/scenarios/:id/steps', wrap((req, res) => ok(res, listSteps(req.params.id))));
api.post(
  '/scenarios/:id/steps',
  wrap((req, res) => {
    const b = req.body || {};
    // idx 可选：不传就追加到末尾，传了就插到该位置（AI 补断言时用来插在某一步之后）
    ok(res, insertStep(Number(req.params.id), b, b.idx ? Number(b.idx) : undefined));
  })
);
api.patch('/steps/:id', wrap((req, res) => ok(res, updateStep(req.params.id, req.body || {}))));
api.delete('/steps/:id', wrap((req, res) => { deleteStep(req.params.id); ok(res, { deleted: true }); }));
api.post('/steps/:id/move', wrap((req, res) => ok(res, moveStep(req.params.id, req.body?.dir === 'down' ? 'down' : 'up'))));
api.post('/steps/:id/confirm', wrap((req, res) => ok(res, confirmStep(req.params.id))));
api.get('/steps/pending', wrap((_req, res) => ok(res, pendingSteps())));
api.get('/meta/step-actions', wrap((_req, res) => ok(res, STEP_ACTIONS)));

/* ---------------- 用例来源：AI 生成 / 导入 ---------------- */

api.post(
  '/ai/generate',
  wrap(async (req, res) => {
    needLlm();
    const b = req.body || {};
    if (!b.packageName) throw new Error('请填写被测应用包名');
    ok(res, await generateScenarios({
      packageName: String(b.packageName),
      goal: b.goal || '',
      count: Math.min(Math.max(Number(b.count) || 5, 1), 15),
      serial: b.serial || '',
      envId: b.envId ? Number(b.envId) : null,
      probe: !!b.probeDevice,
    }));
  })
);

api.post(
  '/ai/import',
  wrap(async (req, res) => {
    needLlm();
    const b = req.body || {};
    ok(res, await importScenarios({
      content: b.content || '',
      packageName: b.packageName || '',
      envId: b.envId ? Number(b.envId) : null,
      serial: b.serial || '',
      probe: !!b.probeDevice,
    }));
  })
);

api.post(
  '/ai/suggest-asserts/:scenarioId',
  wrap(async (req, res) => {
    needLlm();
    ok(res, await suggestAssertions({ scenarioId: Number(req.params.scenarioId), serial: req.body?.serial || '' }));
  })
);

/* 用例设计：从 PRD 文本 / 页面设计图产出「可评审的用例文档」（还没连真机、App 可能还没做好）。
 * 产物是给人看的用例集，也可一键转成 Markdown 再走 /ai/import 落成可执行场景。 */
api.post(
  '/ai/design',
  wrap(async (req, res) => {
    needLlm();
    const b = req.body || {};
    const source = b.source === 'image' ? 'image' : 'prd';
    if (source === 'image') needVision();
    const out = await designCases({
      source,
      prd: b.prd || '',
      imageDataUrl: b.imageDataUrl || '',
      note: b.note || '',
      count: Math.max(Number(b.count) || 8, 1), // 不设上限，交给 designCases 按条数放大 token 预算
    });
    ok(res, { ...out, markdown: casesToMarkdown(out.cases) });
  })
);

/* 从 Excel / CSV 导入用例：前端已把表格解析成行网格(rows)，这里纯函数按列名映射成用例集。
 * 不调模型、零 token——已经结构化的东西不该再喂给 AI「结构化」一次。产物结构和 /ai/design 一致，
 * 直接接上覆盖度自检 + 对话打磨 + 一键转可执行场景。 */
api.post(
  '/ai/design/excel',
  wrap(async (req, res) => {
    const b = req.body || {};
    const out = casesFromRows(Array.isArray(b.rows) ? b.rows : []);
    ok(res, { ...out, markdown: casesToMarkdown(out.cases) });
  })
);

/* Agent 式自检 + 主动补齐覆盖盲区：先用确定性规则(reviewCoverage)扫出缺的维度，
 * 再让模型只针对盲区补新用例。这是「用例设计」侧真正的 agent 动作——不等用户开口，自己发现缺口自己补。 */
api.post(
  '/ai/design/expand',
  wrap(async (req, res) => {
    needLlm();
    const b = req.body || {};
    const out = await expandCoverage({
      cases: Array.isArray(b.cases) ? b.cases : [],
      onlyGapKeys: Array.isArray(b.onlyGapKeys) ? b.onlyGapKeys : [],
      note: b.note || '',
    });
    ok(res, { ...out, markdown: casesToMarkdown(out.cases) });
  })
);

/* 对话式设计 Agent：用户一句话进来，AI 先判断是【聊天答疑】还是【要改用例】，再决定动不动用例。
 * 同一个对话框既能问（「哪些是P0」「覆盖够了吗」）也能改（「第3条预期不对」「补齐缺的边界」）。
 * 全程在内存里迭代，不落库；改到满意再走 /ai/import 转成可执行场景。 */
api.post(
  '/ai/design/chat',
  wrap(async (req, res) => {
    needLlm();
    const b = req.body || {};
    const out = await chatCases({
      cases: Array.isArray(b.cases) ? b.cases : [],
      history: Array.isArray(b.history) ? b.history : [],
      message: b.message || b.instruction || '',
    });
    ok(res, { ...out, markdown: casesToMarkdown(out.cases) });
  })
);

/* 兼容旧入口：对话式修订（强制当作改用例）。新前端用 /ai/design/chat。 */
api.post(
  '/ai/design/refine',
  wrap(async (req, res) => {
    needLlm();
    const b = req.body || {};
    const out = await refineCases({
      cases: Array.isArray(b.cases) ? b.cases : [],
      history: Array.isArray(b.history) ? b.history : [],
      instruction: b.instruction || '',
    });
    ok(res, { ...out, markdown: casesToMarkdown(out.cases) });
  })
);

/* ---------------- 执行 ---------------- */

api.post(
  '/run/scenario/:id',
  wrap(async (req, res) => {
    const b = req.body || {};
    // 单场景执行是前台等待型（用于调试），批次执行才后台跑
    const out = await runScenario({
      scenarioId: Number(req.params.id),
      serial: b.serial || '',
      mode: b.mode === 'debug' ? 'debug' : 'run',
      fromIdx: Number(b.fromIdx) || 0,
      toIdx: Number(b.toIdx) || 0,
      runtimeVars: b.runtimeVars || {},
      stopOnFail: b.stopOnFail !== false,
      confirmProd: !!b.confirmProd,
    });
    ok(res, out);
  })
);

api.post(
  '/run/batch',
  wrap(async (req, res) => {
    const b = req.body || {};
    ok(res, await runBatch({
      name: b.name || '',
      scenarioIds: b.scenarioIds || [],
      missionIds: b.missionIds || [],
      serials: b.serials || (b.serial ? [b.serial] : []),
      strategy: b.strategy === 'parallel' ? 'parallel' : 'serial',
      envId: b.envId ? Number(b.envId) : null,
      runtimeVars: b.runtimeVars || {},
      stopOnFail: b.stopOnFail !== false,
      confirmProd: !!b.confirmProd,
      missionMode: b.missionMode === 'agent' || b.missionMode === 'replay' ? b.missionMode : 'auto',
    }));
  })
);

api.post('/batches/:id/cancel', wrap((req, res) => ok(res, { cancelled: cancelBatch(req.params.id) })));

api.get(
  '/batches',
  wrap((_req, res) => {
    const rows = db.prepare('SELECT * FROM batches ORDER BY id DESC LIMIT 100').all();
    ok(res, rows.map((b) => ({
      ...b,
      scenario_ids: safeParse(b.scenario_ids, []) || [],
      mission_ids: safeParse(b.mission_ids, []) || [],
      live: isBatchRunning(b.id),
    })));
  })
);

api.get('/batches/:id', wrap((req, res) => {
  const d = batchDetail(req.params.id);
  if (!d) throw new Error('批次不存在');
  ok(res, d);
}));

api.get(
  '/runs/:id',
  wrap((req, res) => {
    const id = Number(req.params.id);
    const run = db.prepare('SELECT * FROM runs WHERE id = ?').get(id);
    if (!run) throw new Error('执行记录不存在');
    const steps = db.prepare('SELECT * FROM run_steps WHERE run_id = ? ORDER BY idx, id').all(id);
    ok(res, {
      ...run,
      analysis: safeParse(run.analysis, null),
      verdict: safeParse(run.verdict, null),
      live: isMissionRunning(id),
      steps: steps.map((s) => ({ ...s, action: safeParse(s.action, {}) || {} })),
    });
  })
);

/* ---------------- 失败分析 / 一键修复 ---------------- */

api.post('/ai/analyze/run/:id', wrap(async (req, res) => { needLlm(); ok(res, await analyzeRun(Number(req.params.id))); }));

api.post(
  '/ai/fix/run/:id',
  wrap((req, res) => ok(res, applyFixes(Number(req.params.id), req.body?.stepIds || [])))
);

api.post(
  '/ai/fix/run/:id/rerun',
  wrap(async (req, res) =>
    ok(res, await applyAndRerun(Number(req.params.id), { stepIds: req.body?.stepIds || [], serial: req.body?.serial || '' }))
  )
);

api.post('/ai/report/:batchId', wrap(async (req, res) => { needLlm(); ok(res, await reportBatch(Number(req.params.batchId))); }));

/* ---------------- 智能测试 ---------------- */

api.post(
  '/smart',
  wrap(async (req, res) => {
    needLlm();
    const b = req.body || {};
    ok(res, await startSmartRun({
      name: b.name || '',
      packageName: b.packageName || '',
      envId: b.envId ? Number(b.envId) : null,
      serial: b.serial || '',
      intent: b.intent || '',
      concurrency: Number(b.concurrency) || 2,
      confirmProd: !!b.confirmProd,
    }));
  })
);

api.get('/smart', wrap((_req, res) => ok(res, listSmartRuns())));
api.get('/smart/:id', wrap((req, res) => {
  const d = smartDetail(req.params.id);
  if (!d) throw new Error('智能测试记录不存在');
  ok(res, d);
}));
api.post('/smart/:id/cancel', wrap((req, res) => ok(res, { cancelled: cancelSmart(req.params.id) })));

/* ---------------- 任务：自然语言目标 + agent 执行 + 轨迹缓存 ---------------- */

api.get('/missions', wrap((req, res) => ok(res, listMissions({
  packageName: req.query.packageName || '',
  envId: req.query.envId ? Number(req.query.envId) : null,
  q: req.query.q || '',
}))));

api.get('/missions/:id', wrap((req, res) => {
  const d = missionDetail(req.params.id);
  if (!d) throw new Error('任务不存在');
  ok(res, d);
}));

api.post('/missions', wrap((req, res) => ok(res, createMission(req.body || {}))));
api.put('/missions/:id', wrap((req, res) => ok(res, updateMission(req.params.id, req.body || {}))));
api.delete('/missions/:id', wrap((req, res) => { deleteMission(req.params.id); ok(res, { deleted: true }); }));

api.post(
  '/missions/:id/run',
  wrap(async (req, res) => {
    const b = req.body || {};
    // 有轨迹的复跑不需要模型；只有要唤起 agent 找路时才校验大模型配置
    const mode = ['auto', 'agent', 'replay'].includes(b.mode) ? b.mode : 'auto';
    if (mode !== 'replay') needLlm();
    ok(res, await startMissionRun({
      missionId: Number(req.params.id),
      serial: b.serial || '',
      mode,
      runtimeVars: b.runtimeVars || {},
      confirmProd: !!b.confirmProd,
    }));
  })
);

api.post('/missions/runs/:runId/cancel', wrap((req, res) => ok(res, { cancelled: cancelMissionRun(req.params.runId) })));

api.get('/missions/:id/traces', wrap((req, res) => ok(res, listTraces(req.params.id))));
api.get('/traces/:id', wrap((req, res) => {
  const t = getTrace(req.params.id);
  if (!t) throw new Error('轨迹不存在');
  ok(res, t);
}));
/** 作废轨迹：下次执行会重新唤起 agent 找路（界面大改版后用） */
api.post('/traces/:id/retire', wrap((req, res) => { retireTrace(req.params.id); ok(res, { retired: true }); }));

/* ---------------- 定时任务 ---------------- */

api.get('/tasks', wrap((_req, res) => ok(res, listTasks())));
api.post('/tasks', wrap((req, res) => ok(res, createTask(req.body || {}))));
api.put('/tasks/:id', wrap((req, res) => ok(res, updateTask(req.params.id, req.body || {}))));
api.delete('/tasks/:id', wrap((req, res) => { deleteTask(req.params.id); ok(res, { deleted: true }); }));
api.post('/tasks/:id/run', wrap(async (req, res) => ok(res, await triggerTask(req.params.id, { trigger: 'manual' }))));
api.get('/tasks/cron/describe', wrap((req, res) => ok(res, { text: describeCron(String(req.query.cron || '')) })));

/* ---------------- 概览 ---------------- */

api.get(
  '/overview',
  wrap(async (_req, res) => {
    const stat = db
      .prepare(
        `SELECT (SELECT COUNT(*) FROM environments) AS envs,
                (SELECT COUNT(*) FROM scenarios WHERE kind='normal') AS scenarios,
                (SELECT COUNT(*) FROM scenarios WHERE kind='common') AS commons,
                (SELECT COUNT(*) FROM steps) AS steps,
                (SELECT COUNT(*) FROM steps WHERE state='pending_confirm') AS pending,
                (SELECT COUNT(*) FROM batches) AS batches,
                (SELECT COUNT(*) FROM runs WHERE status='passed') AS passed,
                (SELECT COUNT(*) FROM runs WHERE status IN ('failed','error')) AS failed,
                (SELECT COUNT(*) FROM missions) AS missions,
                (SELECT COUNT(*) FROM traces WHERE status='active') AS traces,
                (SELECT COUNT(*) FROM runs WHERE exec_mode='replay' AND status='passed') AS replayed,
                (SELECT COUNT(*) FROM tasks WHERE enabled=1) AS tasks`
      )
      .get();
    ok(res, {
      ...stat,
      llmConfigured: llmConfigured(),
      visionReady: visionConfigured(),
      adbAvailable: await adb.adbAvailable(),
      recentBatches: db
        .prepare('SELECT * FROM batches ORDER BY id DESC LIMIT 5')
        .all()
        .map((b) => ({ ...b, live: isBatchRunning(b.id) })),
      updatedAt: now(),
    });
  })
);

/* ---------------- SSE ---------------- */

api.get('/events', (req, res) => {
  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders?.();
  res.write(': connected\n\n');

  const onEvent = (evt) => res.write(`data: ${JSON.stringify(evt)}\n\n`);
  bus.on('event', onEvent);
  const hb = setInterval(() => res.write(': hb\n\n'), 15000);

  req.on('close', () => {
    clearInterval(hb);
    bus.off('event', onEvent);
  });
});
