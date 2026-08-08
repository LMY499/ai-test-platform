/**
 * Excel/CSV 导入的「按列名映射」单测。
 * casesFromRows 是纯函数——已经结构化的用例不该再喂给模型「结构化」一次，程序直接映射即可。
 * 这里把表头识别、中英文列名别名、优先级/类型归一、脏数据容错钉死。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { casesFromRows } from '../server/src/generator.js';

const HEAD_CN = ['用例标题', '所属模块', '优先级', '用例类型', '前置条件', '操作步骤', '预期结果'];

test('中文表头 + 高/中/低优先级 + 换行分步：正确映射', () => {
  const rows = [
    HEAD_CN,
    ['登录成功', '登录', '高', '功能', '已注册', '打开App\n输入手机号\n点击登录', '进入首页'],
    ['密码为空', '登录', '中', '边界', '无', '打开App；点登录', '提示请输入密码'],
  ];
  const r = casesFromRows(rows);
  assert.equal(r.source, 'excel');
  assert.equal(r.count, 2);
  const [a, b] = r.cases;
  assert.equal(a.title, '登录成功');
  assert.equal(a.priority, 'P0'); // 高 → P0
  assert.equal(a.type, 'functional');
  assert.deepEqual(a.steps, ['打开App', '输入手机号', '点击登录']); // 换行拆成 3 步
  assert.equal(b.priority, 'P1'); // 中 → P1
  assert.equal(b.type, 'boundary');
  assert.deepEqual(b.steps, ['打开App', '点登录']); // 分号也能拆
  assert.ok(r.review && typeof r.review.score === 'number'); // 带上覆盖度自检
});

test('英文表头 + P0/P1 直写：同样识别', () => {
  const rows = [
    ['title', 'module', 'priority', 'type', 'steps', 'expected'],
    ['search works', 'home', 'P0', 'functional', 'tap search; type keyword; tap go', 'results shown'],
  ];
  const r = casesFromRows(rows);
  assert.equal(r.count, 1);
  assert.equal(r.cases[0].priority, 'P0');
  assert.equal(r.cases[0].preconditions, '无'); // 没有前置列 → 默认「无」
});

test('列顺序打乱 + 前面有空行/说明行：仍能定位表头并映射', () => {
  const rows = [
    ['', '', ''],               // 空行
    ['本表用于登录模块', ''],     // 说明行（识别不到 ≥2 个已知列）
    ['优先级', '操作步骤', '用例标题', '预期结果'], // 表头，列顺序打乱
    ['低', '打开App\n点关于', '查看版本号', '显示版本号'],
  ];
  const r = casesFromRows(rows);
  assert.equal(r.count, 1);
  assert.equal(r.cases[0].title, '查看版本号');
  assert.equal(r.cases[0].priority, 'P2'); // 低 → P2
  assert.deepEqual(r.cases[0].steps, ['打开App', '点关于']);
});

test('识别不了的优先级/类型 → 落到默认值 P1 / functional', () => {
  const rows = [
    HEAD_CN,
    ['随便一条', '模块', '巨高', '玄学', '无', '打开App\n随便点', '有反应'],
  ];
  const r = casesFromRows(rows);
  assert.equal(r.cases[0].priority, 'P1');
  assert.equal(r.cases[0].type, 'functional');
});

test('空表 / 无有效行 / 无表头：抛出可读错误', () => {
  assert.throws(() => casesFromRows([]), /空/);
  assert.throws(() => casesFromRows([['随便', '几个', '字']]), /表头/); // 没有可识别列名
  // 有表头但数据行全空（标题和步骤都缺）
  assert.throws(
    () => casesFromRows([HEAD_CN, ['', '登录', '高', '功能', '无', '', '']]),
    /有效用例/,
  );
});

test('跳过标题和步骤都为空的行，只保留有效用例', () => {
  const rows = [
    HEAD_CN,
    ['有效用例', '登录', '高', '功能', '无', '打开App\n登录', '成功'],
    ['', '', '', '', '', '', ''],           // 全空 → 跳过
    ['', '登录', '中', '边界', '无', '', ''], // 标题+步骤都空 → 跳过
  ];
  const r = casesFromRows(rows);
  assert.equal(r.count, 1);
  assert.equal(r.cases[0].title, '有效用例');
});
