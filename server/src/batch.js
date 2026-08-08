/**
 * 批次调度：串行 / 多设备并发执行场景与任务。
 * App 自动化的并发上限取决于在线设备数——同一台手机没法真正并行点击，
 * 所以 parallel 策略下按「设备数」分组，每台设备串行跑自己那一份。
 */
import { db, now, safeParse } from './db.js';
import { emitEvent } from './bus.js';
import * as adb from './adb.js';
import { runScenario } from './runner.js';
import { runMission } from './agent.js';
import { assertTestEnv } from './store.js';

const running = new Map(); // batchId -> { ctl, ac }

export const isBatchRunning = (id) => running.has(Number(id));

export function cancelBatch(id) {
  const h = running.get(Number(id));
  if (!h) return false;
  h.ctl.cancelled = true;
  h.ac.abort();
  return true;
}

export const runningBatches = () => [...running.keys()];

/**
 * @param {object} p
 * @param {number[]} p.scenarioIds  精确步骤型场景
 * @param {number[]} p.missionIds   目标驱动型任务（有轨迹走回放，没有才唤起 agent）
 * @param {string[]} p.serials      指定设备；parallel 时用多台
 * @param {'serial'|'parallel'} p.strategy
 */
export async function runBatch({
  name,
  scenarioIds = [],
  missionIds = [],
  serials = [],
  strategy = 'serial',
  envId = null,
  trigger = 'manual',
  runtimeVars = {},
  stopOnFail = true,
  confirmProd = false,
  missionMode = 'auto',
}) {
  const sIds = scenarioIds.map(Number).filter(Boolean);
  const mIds = missionIds.map(Number).filter(Boolean);
  if (!sIds.length && !mIds.length) throw new Error('请至少选择一个场景或任务');

  const pick = (table, ids) =>
    ids.length
      ? db
          .prepare(`SELECT id, name, env_id, package_name, enabled FROM ${table} WHERE id IN (${ids.map(() => '?').join(',')})`)
          .all(...ids)
          .filter((r) => r.enabled)
      : [];

  const scRows = pick('scenarios', sIds);
  const mRows = pick('missions', mIds);
  if (!scRows.length && !mRows.length) throw new Error('选中的场景/任务都被禁用了');

  for (const r of [...scRows, ...mRows]) assertTestEnv(envId || r.env_id, confirmProd);

  // 解析设备
  const online = (await adb.listDevices()).filter((d) => d.state === 'device').map((d) => d.serial);
  if (!online.length) throw new Error('没有在线的 adb 设备');
  let targets = serials.filter((s) => online.includes(s));
  if (!targets.length) targets = [online[0]];
  if (strategy === 'parallel' && serials.length === 0) targets = online;

  // 保持前端传进来的顺序：先任务后场景，各自按 id 数组顺序
  const ordered = [
    ...mIds.map((id) => mRows.find((r) => r.id === id)).filter(Boolean).map((r) => ({ ...r, kind: 'mission' })),
    ...sIds.map((id) => scRows.find((r) => r.id === id)).filter(Boolean).map((r) => ({ ...r, kind: 'scenario' })),
  ];

  const b = db
    .prepare(
      `INSERT INTO batches (name, scenario_ids, mission_ids, env_id, package_name, serial, trigger, status, total, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'running', ?, ?)`
    )
    .run(
      name || `回归 ${new Date().toLocaleString('zh-CN')}`,
      JSON.stringify(ordered.filter((r) => r.kind === 'scenario').map((r) => r.id)),
      JSON.stringify(ordered.filter((r) => r.kind === 'mission').map((r) => r.id)),
      envId ? Number(envId) : null,
      ordered[0]?.package_name || '',
      targets.join(','),
      trigger,
      ordered.length,
      now()
    );
  const batchId = Number(b.lastInsertRowid);

  const ctl = { cancelled: false };
  const ac = new AbortController();
  running.set(batchId, { ctl, ac });
  emitEvent('batch:start', {
    batchId,
    name,
    total: ordered.length,
    serials: targets,
    strategy: targets.length > 1 ? 'parallel' : 'serial',
  });

  const counters = { passed: 0, failed: 0, healed: 0, done: 0 };

  const bump = (res) => {
    if (res.status === 'passed') counters.passed++;
    else counters.failed++;
    counters.healed += res.healed || 0;
    counters.done++;
    db.prepare('UPDATE batches SET passed=?, failed=?, healed=? WHERE id=?').run(
      counters.passed,
      counters.failed,
      counters.healed,
      batchId
    );
    emitEvent('batch:progress', { batchId, ...counters, total: ordered.length });
  };

  (async () => {
    try {
      // 轮转分配：设备 i 领第 i, i+n, i+2n… 条
      const lanes = targets.map((serial, i) => ({ serial, items: ordered.filter((_, k) => k % targets.length === i) }));

      await Promise.all(
        lanes.map(async (lane) => {
          for (const item of lane.items) {
            if (ctl.cancelled) break;
            try {
              const res =
                item.kind === 'mission'
                  ? await runMission({
                      missionId: item.id,
                      serial: lane.serial,
                      batchId,
                      // 批次里默认 auto：有轨迹先回放，回放挂了才降级回 agent 重新找路
                      mode: missionMode,
                      runtimeVars,
                      confirmProd: true,
                      signal: ac.signal,
                    })
                  : await runScenario({
                      scenarioId: item.id,
                      serial: lane.serial,
                      batchId,
                      runtimeVars,
                      stopOnFail,
                      confirmProd: true, // 批次入口已校验过
                      signal: ac.signal,
                    });
              bump(res);
            } catch (e) {
              bump({ status: 'error' });
              // 还没建 run 就抛了（比如「只回放」但任务没轨迹），补一条记录，
              // 否则报告里只有「失败 1」却找不到是哪一项、为什么失败
              recordDeadOnArrival({ batchId, item, serial: lane.serial, error: e.message });
              emitEvent('batch:error', {
                batchId,
                kind: item.kind,
                [item.kind === 'mission' ? 'missionId' : 'scenarioId']: item.id,
                error: e.message,
              });
            }
          }
        })
      );

      const status = ctl.cancelled ? 'cancelled' : counters.failed ? 'failed' : 'passed';
      db.prepare('UPDATE batches SET status=?, finished_at=? WHERE id=?').run(status, now(), batchId);
      emitEvent('batch:end', { batchId, status, ...counters, total: ordered.length });
      notifyWebhook(batchId).catch(() => {});
    } catch (e) {
      db.prepare('UPDATE batches SET status=?, finished_at=? WHERE id=?').run('error', now(), batchId);
      emitEvent('batch:end', { batchId, status: 'error', error: e.message });
    } finally {
      running.delete(batchId);
    }
  })();

  return { batchId, total: ordered.length, serials: targets };
}

/**
 * 连 run 都没建起来就失败的项（如「只回放」却没有轨迹、场景被删）。
 * 落一条 error 的 run，报告里才看得见是哪一项、原因是什么。
 */
function recordDeadOnArrival({ batchId, item, serial, error }) {
  db.prepare(
    `INSERT INTO runs (batch_id, scenario_id, mission_id, exec_mode, title, serial, mode, status, summary, started_at, finished_at)
     VALUES (?, ?, ?, ?, ?, ?, 'run', 'error', ?, ?, ?)`
  ).run(
    batchId,
    item.kind === 'scenario' ? item.id : null,
    item.kind === 'mission' ? item.id : null,
    item.kind === 'mission' ? 'agent' : 'steps',
    item.name || (item.kind === 'mission' ? `任务 #${item.id}` : `场景 #${item.id}`),
    serial,
    String(error).slice(0, 1500),
    now(),
    now()
  );
}

/* ---------- Webhook 通知 ---------- */
let webhookHook = null;
/** 由 tasks.js 注入，避免循环依赖 */
export const setWebhookHook = (fn) => { webhookHook = fn; };
async function notifyWebhook(batchId) {
  if (webhookHook) await webhookHook(batchId);
}

export function batchDetail(id) {
  const batch = db.prepare('SELECT * FROM batches WHERE id = ?').get(Number(id));
  if (!batch) return null;
  const runs = db.prepare('SELECT * FROM runs WHERE batch_id = ? ORDER BY id').all(Number(id));
  return {
    ...batch,
    scenario_ids: safeParse(batch.scenario_ids, []) || [],
    mission_ids: safeParse(batch.mission_ids, []) || [],
    report: safeParse(batch.report, null),
    running: isBatchRunning(id),
    runs: runs.map((r) => ({
      ...r,
      analysis: safeParse(r.analysis, null),
      verdict: safeParse(r.verdict, null),
      steps: db.prepare('SELECT * FROM run_steps WHERE run_id = ? ORDER BY idx, id').all(r.id).map((s) => ({
        ...s,
        action: safeParse(s.action, {}) || {},
      })),
    })),
  };
}
