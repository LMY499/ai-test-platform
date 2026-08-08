import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './paths.js';

fs.mkdirSync(DATA_DIR, { recursive: true });

export const db = new DatabaseSync(path.join(DATA_DIR, 'platform.db'));

/**
 * 迁移：早期原型的 suites/cases 结构已被 环境/场景/步骤 取代。
 * CREATE TABLE IF NOT EXISTS 不会补列，所以旧的 suites/cases 表要先清掉再建新表。
 *
 * 注意：这里只删原型期从没进过正式版本的 suites/cases。
 * 绝不 DROP runs/run_steps/batches——那是用户的历史执行记录和证据，
 * 列结构不匹配要走下面 addColumns() 的 ALTER 增量补列，宁可留着不完整也不能删。
 */
(function migrateLegacy() {
  const tables = new Set(
    db.prepare(`SELECT name FROM sqlite_master WHERE type='table'`).all().map((r) => r.name)
  );
  if (!tables.has('suites') && !tables.has('cases')) return;

  db.exec('PRAGMA foreign_keys = OFF');
  for (const t of ['cases', 'suites']) if (tables.has(t)) db.exec(`DROP TABLE ${t}`);
  db.exec('PRAGMA foreign_keys = ON');
  console.log('  [migrate] 已清理原型期遗留的 suites/cases 表');
})();

db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

/* ---------- 环境：账号密码、变量、测试/生产标记 ---------- */
CREATE TABLE IF NOT EXISTS environments (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  name         TEXT NOT NULL,
  package_name TEXT DEFAULT '',
  username     TEXT DEFAULT '',
  password     TEXT DEFAULT '',
  kind         TEXT NOT NULL DEFAULT 'test',      -- test | staging | prod
  variables    TEXT NOT NULL DEFAULT '{}',        -- 环境变量 KV
  note         TEXT DEFAULT '',
  created_at   TEXT NOT NULL
);

/* ---------- 场景：有序步骤集合，公共场景可被引用 ---------- */
CREATE TABLE IF NOT EXISTS scenarios (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  name         TEXT NOT NULL,
  package_name TEXT NOT NULL DEFAULT '',
  env_id       INTEGER REFERENCES environments(id) ON DELETE SET NULL,
  kind         TEXT NOT NULL DEFAULT 'normal',    -- normal | common(公共步骤)
  module       TEXT DEFAULT '',
  description  TEXT DEFAULT '',
  source       TEXT NOT NULL DEFAULT 'manual',    -- manual | record | ai | smart
  keep_login   INTEGER NOT NULL DEFAULT 1,        -- 执行前是否保留登录态（不强杀）
  variables    TEXT NOT NULL DEFAULT '{}',        -- 场景变量，优先级高于环境变量
  enabled      INTEGER NOT NULL DEFAULT 1,
  last_status  TEXT DEFAULT '',
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);

/* ---------- 步骤：主备选择器 + 断言 + 自愈状态 ---------- */
CREATE TABLE IF NOT EXISTS steps (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  scenario_id  INTEGER NOT NULL REFERENCES scenarios(id) ON DELETE CASCADE,
  idx          INTEGER NOT NULL,
  name         TEXT DEFAULT '',
  action       TEXT NOT NULL,                     -- tap/input/swipe/key/wait/assert/assert_visual/launch/ref/shell
  selector     TEXT NOT NULL DEFAULT '{}',        -- {primary:{}, fallbacks:[]}
  value        TEXT DEFAULT '',
  assertion    TEXT NOT NULL DEFAULT '{}',        -- {contains:[], notContains:[], prompt:'', minConfidence:0.7}
  options      TEXT NOT NULL DEFAULT '{}',        -- {timeout, refScenarioId, direction, seconds, optional}
  state        TEXT NOT NULL DEFAULT 'ok',        -- ok | pending_confirm(自愈后待人工确认)
  heal_note    TEXT DEFAULT '',
  created_at   TEXT NOT NULL
);

/* ---------- 智能测试：探索 → 旅程规划 → 并发生成场景 ---------- */
CREATE TABLE IF NOT EXISTS smart_runs (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  name         TEXT NOT NULL,
  package_name TEXT NOT NULL,
  env_id       INTEGER REFERENCES environments(id) ON DELETE SET NULL,
  serial       TEXT DEFAULT '',
  intent       TEXT DEFAULT '',                   -- 自然语言意图
  concurrency  INTEGER NOT NULL DEFAULT 2,
  phase        TEXT NOT NULL DEFAULT 'login',     -- login|explore|plan|generate|done
  status       TEXT NOT NULL DEFAULT 'running',
  explored     TEXT NOT NULL DEFAULT '[]',        -- 探索到的页面
  findings     TEXT NOT NULL DEFAULT '[]',        -- 点不到/查询为空等发现
  error        TEXT DEFAULT '',
  created_at   TEXT NOT NULL,
  finished_at  TEXT
);

CREATE TABLE IF NOT EXISTS journeys (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  smart_run_id INTEGER NOT NULL REFERENCES smart_runs(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  module       TEXT DEFAULT '',
  entry        TEXT DEFAULT '',                   -- 入口控件描述
  test_points  TEXT NOT NULL DEFAULT '[]',
  scenario_id  INTEGER REFERENCES scenarios(id) ON DELETE SET NULL,
  status       TEXT NOT NULL DEFAULT 'planned',   -- planned|selected|generating|done|failed
  step_count   INTEGER NOT NULL DEFAULT 0,
  message      TEXT DEFAULT '',
  created_at   TEXT NOT NULL
);

/* ---------- 任务：自然语言目标 + 验收标准，由 agent 自己找路 ---------- */
CREATE TABLE IF NOT EXISTS missions (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  name         TEXT NOT NULL,
  package_name TEXT NOT NULL DEFAULT '',
  env_id       INTEGER REFERENCES environments(id) ON DELETE SET NULL,
  module       TEXT DEFAULT '',
  goal         TEXT NOT NULL,                      -- 自然语言目标：要做成什么
  acceptance   TEXT NOT NULL DEFAULT '[]',         -- 验收标准数组，每条一句话
  max_steps    INTEGER NOT NULL DEFAULT 24,
  keep_login   INTEGER NOT NULL DEFAULT 1,
  variables    TEXT NOT NULL DEFAULT '{}',
  enabled      INTEGER NOT NULL DEFAULT 1,
  last_status  TEXT DEFAULT '',
  last_mode    TEXT DEFAULT '',                    -- 上次是走缓存还是走 agent
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);

/* ---------- 轨迹：agent 跑通后固化的动作序列，复跑直接重放 ---------- */
CREATE TABLE IF NOT EXISTS traces (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  mission_id  INTEGER NOT NULL REFERENCES missions(id) ON DELETE CASCADE,
  version     INTEGER NOT NULL DEFAULT 1,
  actions     TEXT NOT NULL DEFAULT '[]',          -- 步骤序列（含主备选择器与断言）
  source      TEXT NOT NULL DEFAULT 'agent',       -- agent(首次探明) | repair(重放失败后重新探明)
  status      TEXT NOT NULL DEFAULT 'active',      -- active | superseded
  hits        INTEGER NOT NULL DEFAULT 0,          -- 重放成功次数
  misses      INTEGER NOT NULL DEFAULT 0,          -- 重放失败次数
  note        TEXT DEFAULT '',
  created_at  TEXT NOT NULL
);

/* ---------- 执行：批次 / 单次 / 步骤明细 ---------- */
CREATE TABLE IF NOT EXISTS batches (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  name         TEXT NOT NULL,
  scenario_ids TEXT NOT NULL DEFAULT '[]',
  env_id       INTEGER,
  package_name TEXT DEFAULT '',
  serial       TEXT DEFAULT '',
  trigger      TEXT NOT NULL DEFAULT 'manual',    -- manual | schedule | api
  status       TEXT NOT NULL DEFAULT 'running',
  total        INTEGER NOT NULL DEFAULT 0,
  passed       INTEGER NOT NULL DEFAULT 0,
  failed       INTEGER NOT NULL DEFAULT 0,
  healed       INTEGER NOT NULL DEFAULT 0,
  report       TEXT DEFAULT '',
  created_at   TEXT NOT NULL,
  finished_at  TEXT
);

CREATE TABLE IF NOT EXISTS runs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  batch_id    INTEGER REFERENCES batches(id) ON DELETE CASCADE,
  scenario_id INTEGER REFERENCES scenarios(id) ON DELETE SET NULL,
  mission_id  INTEGER REFERENCES missions(id) ON DELETE SET NULL,
  trace_id    INTEGER,                             -- 本次重放用的轨迹版本
  exec_mode   TEXT NOT NULL DEFAULT 'steps',       -- steps(固定步骤) | replay(轨迹重放) | agent(自主执行)
  title       TEXT NOT NULL DEFAULT '',
  serial      TEXT DEFAULT '',
  mode        TEXT NOT NULL DEFAULT 'run',        -- run | debug
  status      TEXT NOT NULL DEFAULT 'running',
  summary     TEXT DEFAULT '',
  analysis    TEXT DEFAULT '',                    -- AI 失败分析结果 JSON
  verdict     TEXT DEFAULT '',                    -- agent 的验收判定 JSON
  step_count  INTEGER NOT NULL DEFAULT 0,
  healed      INTEGER NOT NULL DEFAULT 0,
  started_at  TEXT NOT NULL,
  finished_at TEXT
);

CREATE TABLE IF NOT EXISTS run_steps (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id     INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  step_id    INTEGER,
  idx        INTEGER NOT NULL,
  name       TEXT DEFAULT '',
  thought    TEXT DEFAULT '',
  action     TEXT DEFAULT '{}',
  target     TEXT DEFAULT '',
  result     TEXT DEFAULT 'ok',                   -- ok | fail | skip | healed
  message    TEXT DEFAULT '',
  screenshot TEXT DEFAULT '',
  duration   INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

/* ---------- 定时任务 ---------- */
CREATE TABLE IF NOT EXISTS tasks (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  name         TEXT NOT NULL,
  scenario_ids TEXT NOT NULL DEFAULT '[]',
  env_id       INTEGER,
  serial       TEXT DEFAULT '',
  cron         TEXT NOT NULL,
  strategy     TEXT NOT NULL DEFAULT 'serial',    -- serial | parallel
  webhook      TEXT DEFAULT '',
  webhook_kind TEXT DEFAULT 'feishu',             -- feishu | dingtalk | custom
  enabled      INTEGER NOT NULL DEFAULT 1,
  last_run_at  TEXT,
  last_status  TEXT DEFAULT '',
  created_at   TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_steps_scenario ON steps(scenario_id, idx);
CREATE INDEX IF NOT EXISTS idx_runs_batch ON runs(batch_id);
CREATE INDEX IF NOT EXISTS idx_run_steps ON run_steps(run_id, idx);
CREATE INDEX IF NOT EXISTS idx_journeys_run ON journeys(smart_run_id);
CREATE INDEX IF NOT EXISTS idx_traces_mission ON traces(mission_id, status);
`);

/**
 * 增量列迁移：CREATE TABLE IF NOT EXISTS 对已存在的表不会补列，
 * 而 runs/batches 里有历史执行记录不能像原型期那样直接 DROP，只能 ALTER 补。
 */
(function addColumns() {
  const want = {
    runs: {
      mission_id: 'INTEGER',
      trace_id: 'INTEGER',
      exec_mode: "TEXT NOT NULL DEFAULT 'steps'",
      verdict: "TEXT DEFAULT ''",
    },
    batches: { mission_ids: "TEXT NOT NULL DEFAULT '[]'" },
    tasks: { mission_ids: "TEXT NOT NULL DEFAULT '[]'" },
  };
  for (const [table, cols] of Object.entries(want)) {
    const have = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
    for (const [col, decl] of Object.entries(cols)) {
      if (!have.has(col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${decl}`);
    }
  }
})();

export const now = () => new Date().toISOString();

export function getSetting(key, fallback = null) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  if (!row) return fallback;
  try {
    return JSON.parse(row.value);
  } catch {
    return fallback;
  }
}

export function setSetting(key, value) {
  db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run(key, JSON.stringify(value));
}

export function safeParse(s, fallback = null) {
  try {
    const v = JSON.parse(s);
    return v ?? fallback;
  } catch {
    return fallback;
  }
}

/** 默认环境：首次启动建一个空的测试环境，避免用户无处下手 */
if (!db.prepare('SELECT COUNT(*) AS n FROM environments').get().n) {
  db.prepare(
    `INSERT INTO environments (name, kind, note, created_at) VALUES (?, 'test', ?, ?)`
  ).run('默认测试环境', '在这里配置被测 App 的登录账号密码与变量', now());
}
