/**
 * 定时任务：轻量 cron（分 时 日 月 周），每分钟对齐检查一次。
 * 跑完通过 Webhook 推飞书/钉钉/自定义。
 */
import { db, now, safeParse } from './db.js';
import { emitEvent } from './bus.js';
import { runBatch, setWebhookHook } from './batch.js';

let timer = null;

/* ---------- cron 解析：支持 * , - / ---------- */

function matchField(expr, value, min, max) {
  for (const part of String(expr).split(',')) {
    const [range, stepRaw] = part.split('/');
    const step = stepRaw ? Number(stepRaw) : 1;
    if (!step || step < 1) return false;
    let lo = min;
    let hi = max;
    if (range !== '*') {
      const [a, b] = range.split('-');
      lo = Number(a);
      hi = b === undefined ? Number(a) : Number(b);
      if (Number.isNaN(lo) || Number.isNaN(hi)) return false;
      if (b === undefined && !stepRaw) {
        if (value === lo) return true;
        continue;
      }
    }
    for (let v = lo; v <= hi; v += step) if (v === value) return true;
  }
  return false;
}

/** 表达式是否匹配某个时刻 */
export function cronMatch(expr, d = new Date()) {
  const f = String(expr || '').trim().split(/\s+/);
  if (f.length !== 5) return false;
  const dow = d.getDay(); // 0=周日
  return (
    matchField(f[0], d.getMinutes(), 0, 59) &&
    matchField(f[1], d.getHours(), 0, 23) &&
    matchField(f[2], d.getDate(), 1, 31) &&
    matchField(f[3], d.getMonth() + 1, 1, 12) &&
    (matchField(f[4], dow, 0, 6) || (dow === 0 && matchField(f[4], 7, 0, 7)))
  );
}

export function validateCron(expr) {
  const f = String(expr || '').trim().split(/\s+/);
  if (f.length !== 5) throw new Error('cron 需要 5 段：分 时 日 月 周，例如 0 2 * * * 表示每天凌晨 2 点');
  const probe = new Date();
  probe.setSeconds(0, 0);
  // 用一年内的分钟采样一下，确保表达式至少能命中一次
  for (let i = 0; i < 366 * 24; i++) {
    const t = new Date(probe.getTime() + i * 60000);
    if (cronMatch(expr, t)) return true;
  }
  throw new Error('cron 表达式一年内不会触发，请检查');
}

/** 人话描述，前端展示用 */
const DOW_NAMES = { 0: '周日', 1: '周一', 2: '周二', 3: '周三', 4: '周四', 5: '周五', 6: '周六', 7: '周日' };

function dowText(dow) {
  return dow
    .split(',')
    .map((part) => {
      const m = /^(\d)-(\d)$/.exec(part);
      if (!m) return DOW_NAMES[part] || part;
      const [a, b] = [Number(m[1]), Number(m[2])];
      if (a === 1 && b === 5) return '工作日';
      const names = [];
      for (let v = a; v <= b; v++) names.push(DOW_NAMES[v] || v);
      return names.join('、');
    })
    .join('、');
}

export function describeCron(expr) {
  const f = String(expr || '').trim().split(/\s+/);
  if (f.length !== 5) return expr;
  const [mi, h, dom, mon, dow] = f;
  // 分/时不是纯数字时不能拼成 02:00，否则会出现「工作日 9-18:*/30」这种看不懂的描述
  const hhmm = timeText(h, mi);
  if (dom === '*' && mon === '*' && dow === '*') {
    const everyMin = /^\*\/(\d+)$/.exec(mi);
    if (h === '*') return everyMin ? `每 ${everyMin[1]} 分钟` : `每小时的第 ${mi} 分`;
    return `每天 ${hhmm}`;
  }
  if (dow !== '*' && dom === '*') {
    const d = dowText(dow);
    return d === '工作日' ? `工作日 ${hhmm}` : `每${d} ${hhmm}`;
  }
  if (dom !== '*' && dow === '*' && mon === '*') return `每月 ${dom} 日 ${hhmm}`;
  return expr;
}

/** 把「时 分」两段一起说成人话，只有纯数字时才写成 02:00 */
function timeText(h, mi) {
  const hs = String(h);
  const ms = String(mi);
  if (/^\d+$/.test(ms) && /^\d+$/.test(hs)) {
    return `${hs.padStart(2, '0')}:${ms.padStart(2, '0')}`;
  }
  const everyMin = /^\*\/(\d+)$/.exec(ms);
  const scope = hourScope(hs);
  // 「9-18 点之间每 30 分钟」比「9-18 点每小时 每 30 分钟」好读
  if (everyMin) return `${scope}每 ${everyMin[1]} 分钟`;
  if (ms === '*') return `${scope}每分钟`;
  return `${scope}${Number(ms) === 0 ? '整点' : `第 ${ms} 分`}`;
}

/** 小时字段 → 「9-18 点之间」「每隔 2 小时」这类范围描述，后面接分钟描述 */
function hourScope(v) {
  if (v === '*') return '';
  const every = /^\*\/(\d+)$/.exec(v);
  if (every) return `每隔 ${every[1]} 小时的`;
  const rangeStep = /^(\d+)-(\d+)\/(\d+)$/.exec(v);
  if (rangeStep) return `${rangeStep[1]}-${rangeStep[2]} 点之间每隔 ${rangeStep[3]} 小时的`;
  const range = /^(\d+)-(\d+)$/.exec(v);
  if (range) return `${range[1]}-${range[2]} 点之间`;
  return `${v} 点的`;
}

/* ---------- CRUD ---------- */

const taskOut = (r) => ({
  ...r,
  scenario_ids: safeParse(r.scenario_ids, []) || [],
  mission_ids: safeParse(r.mission_ids, []) || [],
  enabled: !!r.enabled,
  cronText: describeCron(r.cron),
});

export const listTasks = () => db.prepare('SELECT * FROM tasks ORDER BY id DESC').all().map(taskOut);

export function createTask(b) {
  validateCron(b.cron);
  const scenarioIds = (b.scenarioIds || []).map(Number).filter(Boolean);
  const missionIds = (b.missionIds || []).map(Number).filter(Boolean);
  if (!scenarioIds.length && !missionIds.length) throw new Error('请至少选择一个场景或任务');
  const r = db
    .prepare(
      `INSERT INTO tasks (name, scenario_ids, mission_ids, env_id, serial, cron, strategy, webhook, webhook_kind, enabled, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      b.name || '定时回归',
      JSON.stringify(scenarioIds),
      JSON.stringify(missionIds),
      b.envId ? Number(b.envId) : null,
      b.serial || '',
      b.cron.trim(),
      b.strategy === 'parallel' ? 'parallel' : 'serial',
      b.webhook || '',
      b.webhookKind || 'feishu',
      b.enabled === false ? 0 : 1,
      now()
    );
  return taskOut(db.prepare('SELECT * FROM tasks WHERE id = ?').get(Number(r.lastInsertRowid)));
}

export function updateTask(id, b) {
  const cur = db.prepare('SELECT * FROM tasks WHERE id = ?').get(Number(id));
  if (!cur) throw new Error('任务不存在');
  if (b.cron) validateCron(b.cron);
  const scenarioIds = b.scenarioIds ? b.scenarioIds.map(Number).filter(Boolean) : safeParse(cur.scenario_ids, []) || [];
  const missionIds = b.missionIds ? b.missionIds.map(Number).filter(Boolean) : safeParse(cur.mission_ids, []) || [];
  if (!scenarioIds.length && !missionIds.length) throw new Error('请至少选择一个场景或任务');
  db.prepare(
    `UPDATE tasks SET name=?, scenario_ids=?, mission_ids=?, env_id=?, serial=?, cron=?, strategy=?, webhook=?, webhook_kind=?, enabled=? WHERE id=?`
  ).run(
    b.name ?? cur.name,
    JSON.stringify(scenarioIds),
    JSON.stringify(missionIds),
    b.envId === undefined ? cur.env_id : b.envId ? Number(b.envId) : null,
    b.serial ?? cur.serial,
    (b.cron ?? cur.cron).trim(),
    b.strategy ?? cur.strategy,
    b.webhook ?? cur.webhook,
    b.webhookKind ?? cur.webhook_kind,
    b.enabled === undefined ? cur.enabled : b.enabled ? 1 : 0,
    Number(id)
  );
  return taskOut(db.prepare('SELECT * FROM tasks WHERE id = ?').get(Number(id)));
}

export const deleteTask = (id) => db.prepare('DELETE FROM tasks WHERE id = ?').run(Number(id));

/* ---------- 触发 ---------- */

export async function triggerTask(id, { trigger = 'schedule' } = {}) {
  const t = db.prepare('SELECT * FROM tasks WHERE id = ?').get(Number(id));
  if (!t) throw new Error('任务不存在');
  const res = await runBatch({
    name: `${t.name}（${trigger === 'manual' ? '手动' : '定时'}）`,
    scenarioIds: safeParse(t.scenario_ids, []) || [],
    missionIds: safeParse(t.mission_ids, []) || [],
    serials: t.serial ? [t.serial] : [],
    strategy: t.strategy,
    envId: t.env_id,
    trigger,
  });
  db.prepare('UPDATE tasks SET last_run_at = ?, last_status = ? WHERE id = ?').run(now(), 'running', Number(id));
  taskOfBatch.set(res.batchId, Number(id));
  emitEvent('task:trigger', { taskId: Number(id), name: t.name, batchId: res.batchId });
  return res;
}

/** batchId -> taskId，用于批次结束后回写状态并发通知 */
const taskOfBatch = new Map();

export function startScheduler() {
  if (timer) return;
  setWebhookHook(onBatchFinished);
  const tick = async () => {
    const d = new Date();
    d.setSeconds(0, 0);
    for (const t of db.prepare('SELECT * FROM tasks WHERE enabled = 1').all()) {
      try {
        if (!cronMatch(t.cron, d)) continue;
        if (t.last_run_at && Math.abs(new Date(t.last_run_at).getTime() - d.getTime()) < 55000) continue;
        await triggerTask(t.id, { trigger: 'schedule' });
      } catch (e) {
        db.prepare('UPDATE tasks SET last_status = ? WHERE id = ?').run(`error: ${e.message}`.slice(0, 200), t.id);
        emitEvent('task:error', { taskId: t.id, error: e.message });
      }
    }
  };
  // 对齐到下一分钟的 00 秒再开始，避免同一分钟重复触发
  const delay = 60000 - (Date.now() % 60000);
  setTimeout(() => {
    tick();
    timer = setInterval(tick, 60000);
  }, delay);
}

export function stopScheduler() {
  if (timer) clearInterval(timer);
  timer = null;
}

/* ---------- Webhook ---------- */

async function onBatchFinished(batchId) {
  const taskId = taskOfBatch.get(Number(batchId));
  const batch = db.prepare('SELECT * FROM batches WHERE id = ?').get(Number(batchId));
  if (!batch) return;
  if (taskId) {
    db.prepare('UPDATE tasks SET last_status = ? WHERE id = ?').run(batch.status, taskId);
    taskOfBatch.delete(Number(batchId));
  }
  const task = taskId ? db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId) : null;
  if (!task?.webhook) return;
  await sendWebhook(task.webhook, task.webhook_kind, buildMessage(batch, task.name));
}

function buildMessage(batch, taskName) {
  const rate = batch.total ? Math.round((batch.passed / batch.total) * 100) : 0;
  const fails = db
    .prepare(`SELECT title, summary FROM runs WHERE batch_id = ? AND status != 'passed' LIMIT 5`)
    .all(batch.id);
  const lines = [
    `【App 自动化回归】${taskName || batch.name}`,
    `结果：${batch.status === 'passed' ? '全部通过 ✅' : batch.status === 'cancelled' ? '已取消' : '存在失败 ❌'}`,
    `通过 ${batch.passed}/${batch.total}（${rate}%）｜失败 ${batch.failed}｜自愈步骤 ${batch.healed}`,
  ];
  if (fails.length) {
    lines.push('失败项：');
    for (const f of fails) lines.push(`· ${f.title}：${(f.summary || '').slice(0, 80)}`);
  }
  lines.push(`批次 #${batch.id}｜${new Date().toLocaleString('zh-CN')}`);
  return lines.join('\n');
}

export async function sendWebhook(url, kind, text) {
  const body =
    kind === 'dingtalk'
      ? { msgtype: 'text', text: { content: text } }
      : kind === 'feishu'
        ? { msg_type: 'text', content: { text } }
        : { text };
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  const raw = await res.text();
  if (!res.ok) throw new Error(`Webhook 返回 ${res.status}: ${raw.slice(0, 200)}`);
  return { ok: true, response: raw.slice(0, 200) };
}
