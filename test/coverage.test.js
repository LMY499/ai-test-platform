/**
 * 用例设计侧的「确定性自检」单测。
 * reviewCoverage 是纯函数——和 judge.js 同一套纪律：不让模型自己吹「覆盖全了」，
 * 而是用规则逐维度扫。这里把「按类型+关键词识别盲区」的判断钉死，回归时一眼看出哪维塌了。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reviewCoverage } from '../server/src/generator.js';

const mk = (over = {}) => ({
  title: '用例',
  module: '登录',
  priority: 'P1',
  type: 'functional',
  preconditions: '无',
  steps: ['打开 App', '操作'],
  expected: '成功',
  ...over,
});

test('空用例集：全部维度都缺，覆盖度 0', () => {
  const r = reviewCoverage([]);
  assert.equal(r.coveredCount, 0);
  assert.equal(r.score, 0);
  assert.equal(r.gaps.length, r.total);
});

test('只有一条 P0 功能正例：命中 p0 与 functional，其余维度算盲区', () => {
  const r = reviewCoverage([mk({ priority: 'P0', type: 'functional' })]);
  const keys = r.covered.map((c) => c.key);
  assert.ok(keys.includes('p0'));
  assert.ok(keys.includes('functional'));
  // 边界/异常/界面都没写 → 一定在盲区里
  const gapKeys = r.gaps.map((g) => g.key);
  assert.ok(gapKeys.includes('boundary-empty'));
  assert.ok(gapKeys.includes('exc-network'));
  assert.ok(gapKeys.includes('ui-empty'));
});

test('类型对但文案没提盲区关键词：不算覆盖（防「挂羊头」）', () => {
  // type=boundary 但标题/步骤/预期都没提空值、超长等 → boundary 各子维度都不该点亮
  const r = reviewCoverage([mk({ type: 'boundary', title: '随便一条边界', expected: '正常' })]);
  const gapKeys = r.gaps.map((g) => g.key);
  assert.ok(gapKeys.includes('boundary-empty'));
  assert.ok(gapKeys.includes('boundary-long'));
});

test('类型对且文案含关键词：识别为覆盖', () => {
  const cs = [
    mk({ type: 'boundary', title: '手机号超长输入', expected: '限制最多11位' }),
    mk({ type: 'exception', title: '弱网提交', expected: '网络失败提示重试' }),
    mk({ type: 'ui', title: '列表空数据', expected: '显示暂无数据占位' }),
  ];
  const r = reviewCoverage(cs);
  const covered = r.covered.map((c) => c.key);
  assert.ok(covered.includes('boundary-long'));
  assert.ok(covered.includes('exc-network'));
  assert.ok(covered.includes('ui-empty'));
});

test('summary 与 score 自洽', () => {
  const r = reviewCoverage([mk({ priority: 'P0' })]);
  assert.equal(r.score, Math.round((r.coveredCount / r.total) * 100));
  assert.ok(typeof r.summary === 'string' && r.summary.length > 0);
});
