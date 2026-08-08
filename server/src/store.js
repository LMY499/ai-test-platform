/**
 * 场景/步骤数据访问 + 变量体系。
 * 变量优先级：运行时 > 场景 > 环境（与参考平台一致）。
 */
import { db, now, safeParse } from './db.js';

export const STEP_ACTIONS = [
  'launch',
  'tap',
  'long_press',
  'input',
  'swipe',
  'key',
  'wait',
  'assert',
  'assert_visual',
  'ref',
  'if',
  'loop',
];

/* ---------- 环境 ---------- */

export const listEnvs = () => db.prepare('SELECT * FROM environments ORDER BY id').all().map(envOut);
export const getEnv = (id) => {
  const r = db.prepare('SELECT * FROM environments WHERE id = ?').get(Number(id));
  return r ? envOut(r) : null;
};

function envOut(r) {
  return { ...r, variables: safeParse(r.variables, {}) || {}, password: r.password ? '******' : '' };
}

/** 内部用：拿到真实密码 */
export const envSecret = (id) => db.prepare('SELECT username, password FROM environments WHERE id = ?').get(Number(id)) || { username: '', password: '' };

export function createEnv(b) {
  const r = db
    .prepare(
      `INSERT INTO environments (name, package_name, username, password, kind, variables, note, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      b.name || '新环境',
      b.packageName || '',
      b.username || '',
      b.password || '',
      b.kind || 'test',
      JSON.stringify(b.variables || {}),
      b.note || '',
      now()
    );
  return getEnv(Number(r.lastInsertRowid));
}

export function updateEnv(id, b) {
  const cur = db.prepare('SELECT * FROM environments WHERE id = ?').get(Number(id));
  if (!cur) throw new Error('环境不存在');
  // 密码留空表示不修改
  db.prepare(
    `UPDATE environments SET name=?, package_name=?, username=?, password=?, kind=?, variables=?, note=? WHERE id=?`
  ).run(
    b.name ?? cur.name,
    b.packageName ?? cur.package_name,
    b.username ?? cur.username,
    b.password ? b.password : cur.password,
    b.kind ?? cur.kind,
    JSON.stringify(b.variables ?? safeParse(cur.variables, {}) ?? {}),
    b.note ?? cur.note,
    Number(id)
  );
  return getEnv(id);
}

export const deleteEnv = (id) => db.prepare('DELETE FROM environments WHERE id = ?').run(Number(id));

/** 生产环境保护：AI 会乱点，禁止直接跑非 test 环境，除非显式确认 */
export function assertTestEnv(envId, confirmed = false) {
  if (!envId) return;
  const env = db.prepare('SELECT name, kind FROM environments WHERE id = ?').get(Number(envId));
  if (!env) return;
  if (env.kind !== 'test' && !confirmed) {
    throw new Error(
      `环境「${env.name}」被标记为 ${env.kind === 'prod' ? '生产' : '预发'}环境。AI 执行会真实点击下单、删除等按钮，默认禁止运行。确认要在该环境执行请在请求中带 confirmProd=true。`
    );
  }
}

/* ---------- 场景 ---------- */

function scenarioOut(r) {
  return { ...r, variables: safeParse(r.variables, {}) || {}, keepLogin: !!r.keep_login, enabled: !!r.enabled };
}

export function listScenarios({ kind, packageName, q, envId } = {}) {
  const where = [];
  const args = [];
  if (kind) { where.push('kind = ?'); args.push(kind); }
  if (packageName) { where.push('package_name = ?'); args.push(packageName); }
  if (envId) { where.push('env_id = ?'); args.push(Number(envId)); }
  if (q) { where.push('(name LIKE ? OR module LIKE ? OR description LIKE ?)'); args.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  const sql = `SELECT s.*, (SELECT COUNT(*) FROM steps WHERE scenario_id = s.id) AS step_count,
                      (SELECT COUNT(*) FROM steps WHERE scenario_id = s.id AND state = 'pending_confirm') AS pending_count
               FROM scenarios s ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY s.id DESC`;
  return db.prepare(sql).all(...args).map(scenarioOut);
}

export function getScenario(id, { withSteps = true } = {}) {
  const r = db.prepare('SELECT * FROM scenarios WHERE id = ?').get(Number(id));
  if (!r) return null;
  const out = scenarioOut(r);
  if (withSteps) out.steps = listSteps(id);
  return out;
}

export function createScenario(b) {
  const t = now();
  const r = db
    .prepare(
      `INSERT INTO scenarios (name, package_name, env_id, kind, module, description, source, keep_login, variables, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      b.name || '新场景',
      b.packageName || '',
      b.envId ? Number(b.envId) : null,
      b.kind === 'common' ? 'common' : 'normal',
      b.module || '',
      b.description || '',
      b.source || 'manual',
      b.keepLogin === false ? 0 : 1,
      JSON.stringify(b.variables || {}),
      t,
      t
    );
  const id = Number(r.lastInsertRowid);
  if (Array.isArray(b.steps) && b.steps.length) replaceSteps(id, b.steps);
  return getScenario(id);
}

export function updateScenario(id, b) {
  const cur = db.prepare('SELECT * FROM scenarios WHERE id = ?').get(Number(id));
  if (!cur) throw new Error('场景不存在');
  db.prepare(
    `UPDATE scenarios SET name=?, package_name=?, env_id=?, kind=?, module=?, description=?, keep_login=?, variables=?, enabled=?, updated_at=? WHERE id=?`
  ).run(
    b.name ?? cur.name,
    b.packageName ?? cur.package_name,
    b.envId === undefined ? cur.env_id : b.envId ? Number(b.envId) : null,
    b.kind ?? cur.kind,
    b.module ?? cur.module,
    b.description ?? cur.description,
    b.keepLogin === undefined ? cur.keep_login : b.keepLogin ? 1 : 0,
    JSON.stringify(b.variables ?? safeParse(cur.variables, {}) ?? {}),
    b.enabled === undefined ? cur.enabled : b.enabled ? 1 : 0,
    now(),
    Number(id)
  );
  if (Array.isArray(b.steps)) replaceSteps(id, b.steps);
  return getScenario(id);
}

export const deleteScenario = (id) => db.prepare('DELETE FROM scenarios WHERE id = ?').run(Number(id));

export function touchScenario(id, status) {
  db.prepare('UPDATE scenarios SET last_status = ?, updated_at = ? WHERE id = ?').run(status, now(), Number(id));
}

/* ---------- 步骤 ---------- */

function stepOut(r) {
  return {
    ...r,
    selector: safeParse(r.selector, {}) || {},
    assertion: safeParse(r.assertion, {}) || {},
    options: safeParse(r.options, {}) || {},
  };
}

export const listSteps = (scenarioId) =>
  db.prepare('SELECT * FROM steps WHERE scenario_id = ? ORDER BY idx, id').all(Number(scenarioId)).map(stepOut);

export function insertStep(scenarioId, s, idx) {
  const max = db.prepare('SELECT COALESCE(MAX(idx),0) AS m FROM steps WHERE scenario_id = ?').get(Number(scenarioId)).m;
  const at = idx ? Math.min(Math.max(Number(idx), 1), max + 1) : max + 1;
  // 插到中间时把后面的步骤整体后移，保持 idx 连续
  if (at <= max) {
    db.prepare('UPDATE steps SET idx = idx + 1 WHERE scenario_id = ? AND idx >= ?').run(Number(scenarioId), at);
  }
  const r = db
    .prepare(
      `INSERT INTO steps (scenario_id, idx, name, action, selector, value, assertion, options, state, heal_note, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      Number(scenarioId),
      at,
      s.name || '',
      s.action || 'tap',
      JSON.stringify(s.selector || {}),
      s.value ?? '',
      JSON.stringify(s.assertion || {}),
      JSON.stringify(s.options || {}),
      s.state || 'ok',
      s.healNote || '',
      now()
    );
  db.prepare('UPDATE scenarios SET updated_at = ? WHERE id = ?').run(now(), Number(scenarioId));
  return stepOut(db.prepare('SELECT * FROM steps WHERE id = ?').get(Number(r.lastInsertRowid)));
}

export function replaceSteps(scenarioId, steps) {
  db.prepare('DELETE FROM steps WHERE scenario_id = ?').run(Number(scenarioId));
  steps.forEach((s, i) => insertStep(scenarioId, s, i + 1));
  return listSteps(scenarioId);
}

export function updateStep(id, b) {
  const cur = db.prepare('SELECT * FROM steps WHERE id = ?').get(Number(id));
  if (!cur) throw new Error('步骤不存在');
  db.prepare(
    `UPDATE steps SET name=?, action=?, selector=?, value=?, assertion=?, options=?, state=?, heal_note=? WHERE id=?`
  ).run(
    b.name ?? cur.name,
    b.action ?? cur.action,
    JSON.stringify(b.selector ?? safeParse(cur.selector, {}) ?? {}),
    b.value ?? cur.value,
    JSON.stringify(b.assertion ?? safeParse(cur.assertion, {}) ?? {}),
    JSON.stringify(b.options ?? safeParse(cur.options, {}) ?? {}),
    b.state ?? cur.state,
    b.healNote ?? cur.heal_note,
    Number(id)
  );
  db.prepare('UPDATE scenarios SET updated_at = ? WHERE id = ?').run(now(), cur.scenario_id);
  return stepOut(db.prepare('SELECT * FROM steps WHERE id = ?').get(Number(id)));
}

export function deleteStep(id) {
  const cur = db.prepare('SELECT scenario_id FROM steps WHERE id = ?').get(Number(id));
  db.prepare('DELETE FROM steps WHERE id = ?').run(Number(id));
  if (cur) reindexSteps(cur.scenario_id);
}

export function reindexSteps(scenarioId) {
  const rows = db.prepare('SELECT id FROM steps WHERE scenario_id = ? ORDER BY idx, id').all(Number(scenarioId));
  rows.forEach((r, i) => db.prepare('UPDATE steps SET idx = ? WHERE id = ?').run(i + 1, r.id));
}

/** 上下移动步骤 */
export function moveStep(id, dir) {
  const cur = db.prepare('SELECT * FROM steps WHERE id = ?').get(Number(id));
  if (!cur) throw new Error('步骤不存在');
  const rows = db.prepare('SELECT id FROM steps WHERE scenario_id = ? ORDER BY idx, id').all(cur.scenario_id);
  const i = rows.findIndex((r) => r.id === cur.id);
  const j = dir === 'up' ? i - 1 : i + 1;
  if (j < 0 || j >= rows.length) return listSteps(cur.scenario_id);
  [rows[i], rows[j]] = [rows[j], rows[i]];
  rows.forEach((r, k) => db.prepare('UPDATE steps SET idx = ? WHERE id = ?').run(k + 1, r.id));
  return listSteps(cur.scenario_id);
}

/** 待确认（自愈过）的步骤，需要人工点「确认」 */
export function confirmStep(id) {
  return updateStep(id, { state: 'ok', healNote: '' });
}

export const pendingSteps = () =>
  db
    .prepare(
      `SELECT st.*, sc.name AS scenario_name FROM steps st
       JOIN scenarios sc ON sc.id = st.scenario_id
       WHERE st.state = 'pending_confirm' ORDER BY st.scenario_id, st.idx`
    )
    .all()
    .map(stepOut);

/* ---------- 任务（自然语言目标）与轨迹 ---------- */

function missionOut(r) {
  return {
    ...r,
    acceptance: safeParse(r.acceptance, []) || [],
    variables: safeParse(r.variables, {}) || {},
    keepLogin: !!r.keep_login,
    enabled: !!r.enabled,
  };
}

export function listMissions({ packageName, envId, q } = {}) {
  const where = [];
  const args = [];
  if (packageName) { where.push('package_name = ?'); args.push(packageName); }
  if (envId) { where.push('env_id = ?'); args.push(Number(envId)); }
  if (q) { where.push('(name LIKE ? OR goal LIKE ? OR module LIKE ?)'); args.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  const sql = `SELECT m.*,
                 (SELECT version FROM traces WHERE mission_id = m.id AND status = 'active') AS trace_version,
                 (SELECT hits FROM traces WHERE mission_id = m.id AND status = 'active') AS trace_hits,
                 (SELECT COUNT(*) FROM traces WHERE mission_id = m.id) AS trace_count
               FROM missions m ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY m.id DESC`;
  return db.prepare(sql).all(...args).map(missionOut);
}

export function getMission(id) {
  const r = db.prepare('SELECT * FROM missions WHERE id = ?').get(Number(id));
  return r ? missionOut(r) : null;
}

/** 验收标准允许前端传数组或整段多行文本，统一成一行一条 */
function normAcceptance(v) {
  const list = Array.isArray(v) ? v : String(v ?? '').split('\n');
  return list.map((s) => String(s).replace(/^\s*[-*\d.、)]+\s*/, '').trim()).filter(Boolean).slice(0, 20);
}

export function createMission(b) {
  const t = now();
  const r = db
    .prepare(
      `INSERT INTO missions (name, package_name, env_id, module, goal, acceptance, max_steps, keep_login, variables, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      b.name || '新任务',
      b.packageName || '',
      b.envId ? Number(b.envId) : null,
      b.module || '',
      b.goal || '',
      JSON.stringify(normAcceptance(b.acceptance)),
      Math.min(Math.max(Number(b.maxSteps) || 24, 3), 60),
      b.keepLogin === false ? 0 : 1,
      JSON.stringify(b.variables || {}),
      t,
      t
    );
  return getMission(Number(r.lastInsertRowid));
}

export function updateMission(id, b) {
  const cur = db.prepare('SELECT * FROM missions WHERE id = ?').get(Number(id));
  if (!cur) throw new Error('任务不存在');
  db.prepare(
    `UPDATE missions SET name=?, package_name=?, env_id=?, module=?, goal=?, acceptance=?, max_steps=?, keep_login=?, variables=?, enabled=?, updated_at=? WHERE id=?`
  ).run(
    b.name ?? cur.name,
    b.packageName ?? cur.package_name,
    b.envId === undefined ? cur.env_id : b.envId ? Number(b.envId) : null,
    b.module ?? cur.module,
    b.goal ?? cur.goal,
    JSON.stringify(b.acceptance === undefined ? safeParse(cur.acceptance, []) || [] : normAcceptance(b.acceptance)),
    b.maxSteps === undefined ? cur.max_steps : Math.min(Math.max(Number(b.maxSteps) || 24, 3), 60),
    b.keepLogin === undefined ? cur.keep_login : b.keepLogin ? 1 : 0,
    JSON.stringify(b.variables ?? safeParse(cur.variables, {}) ?? {}),
    b.enabled === undefined ? cur.enabled : b.enabled ? 1 : 0,
    now(),
    Number(id)
  );
  return getMission(id);
}

export const deleteMission = (id) => db.prepare('DELETE FROM missions WHERE id = ?').run(Number(id));

export function touchMission(id, status, mode = '') {
  db.prepare('UPDATE missions SET last_status = ?, last_mode = ?, updated_at = ? WHERE id = ?').run(
    status,
    mode,
    now(),
    Number(id)
  );
}

function traceOut(r) {
  return { ...r, actions: safeParse(r.actions, []) || [] };
}

export const listTraces = (missionId) =>
  db.prepare('SELECT * FROM traces WHERE mission_id = ? ORDER BY version DESC').all(Number(missionId)).map(traceOut);

/** 当前生效的轨迹；没有则返回 null（说明还没跑通过，得让 agent 找路） */
export function activeTrace(missionId) {
  const r = db
    .prepare(`SELECT * FROM traces WHERE mission_id = ? AND status = 'active' ORDER BY version DESC LIMIT 1`)
    .get(Number(missionId));
  if (!r) return null;
  const t = traceOut(r);
  return t.actions.length ? t : null;
}

export const getTrace = (id) => {
  const r = db.prepare('SELECT * FROM traces WHERE id = ?').get(Number(id));
  return r ? traceOut(r) : null;
};

/**
 * 存一条新轨迹并让它生效。
 * 旧版本不删只置为 superseded——回归出问题时要能看到「上次走的是哪条路」。
 */
export function saveTrace({ missionId, actions, source = 'agent', note = '' }) {
  const max = db.prepare('SELECT COALESCE(MAX(version),0) AS m FROM traces WHERE mission_id = ?').get(Number(missionId)).m;
  db.prepare(`UPDATE traces SET status = 'superseded' WHERE mission_id = ? AND status = 'active'`).run(Number(missionId));
  const r = db
    .prepare(
      `INSERT INTO traces (mission_id, version, actions, source, status, note, created_at)
       VALUES (?, ?, ?, ?, 'active', ?, ?)`
    )
    .run(Number(missionId), max + 1, JSON.stringify(actions || []), source, note, now());
  return getTrace(Number(r.lastInsertRowid));
}

/** 记一次命中/未命中：miss 多了说明这条路不稳，界面在变 */
export function bumpTrace(id, kind) {
  const col = kind === 'hit' ? 'hits' : 'misses';
  db.prepare(`UPDATE traces SET ${col} = ${col} + 1 WHERE id = ?`).run(Number(id));
}

/**
 * 就地更新轨迹的动作（只用于回放时 AI 自愈找回的选择器）。
 * 不升版本：走的还是同一条路，只是某一步的定位方式换了，
 * 升版本会让「第几版轨迹」这条线索失真。
 */
export function patchTrace(id, actions) {
  db.prepare('UPDATE traces SET actions = ? WHERE id = ?').run(JSON.stringify(actions || []), Number(id));
  return getTrace(id);
}

/** 人工作废轨迹：下次执行会重新唤起 agent 找路 */
export function retireTrace(id) {
  db.prepare(`UPDATE traces SET status = 'superseded' WHERE id = ?`).run(Number(id));
}

/* ---------- 变量 ---------- */

/** 合并变量：环境 < 场景 < 运行时 */
export function mergeVars({ envId, scenario, runtime = {} }) {
  const env = envId ? db.prepare('SELECT * FROM environments WHERE id = ?').get(Number(envId)) : null;
  const envVars = env ? safeParse(env.variables, {}) || {} : {};
  const builtin = env
    ? { username: env.username || '', password: env.password || '', envName: env.name, packageName: env.package_name || '' }
    : {};
  return { ...builtin, ...envVars, ...(scenario?.variables || {}), ...runtime };
}

/** 替换 ${var} / {{var}}，未定义的变量原样保留并记录 */
export function renderVars(text, vars) {
  if (text == null) return '';
  const missing = [];
  const out = String(text).replace(/\$\{(\w+)\}|\{\{\s*(\w+)\s*\}\}/g, (m, a, b) => {
    const k = a || b;
    if (k in vars && vars[k] !== undefined && vars[k] !== null) return String(vars[k]);
    missing.push(k);
    return m;
  });
  return missing.length ? { text: out, missing } : out;
}

export function renderText(text, vars) {
  const r = renderVars(text, vars);
  return typeof r === 'string' ? r : r.text;
}
