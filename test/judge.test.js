/**
 * 确定性判定引擎单测。
 * judge.js 是纯函数，这里用穷举式样例把「模型说通过不算数」这道门禁的每条分支钉死，
 * 尤其是历史上出过的三个缺陷——它们各自对应一条断言，回归时一眼能看出是哪条塌了。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { judge, claimedIndices, toVerifications } from '../server/src/judge.js';

test('缺陷①：有验收标准但零真实校验，模型自称 pass 也判 fail', () => {
  const v = judge({ acceptance: ['显示 7'], verifications: [], modelVerdict: 'pass', modelMessage: '做完了' });
  assert.equal(v.verdict, 'fail');
  assert.equal(v.realChecks, 0);
  assert.equal(v.criteria[0].status, 'unverified');
});

test('缺陷②：visual_skipped 不计入真实校验', () => {
  const v = judge({
    acceptance: ['布局正常'],
    verifications: [{ index: 0, ok: true, kind: 'visual_skipped' }],
    modelVerdict: 'pass',
  });
  assert.equal(v.verdict, 'fail');
  assert.equal(v.realChecks, 0);
  assert.equal(v.criteria[0].status, 'unverified');
});

test('缺陷③：多条验收只证一条，不能整体判 pass', () => {
  const v = judge({
    acceptance: ['显示 7', '历史里有算式'],
    verifications: [{ index: 0, ok: true, kind: 'text' }],
    modelVerdict: 'pass',
  });
  assert.equal(v.verdict, 'fail');
  assert.equal(v.criteria[0].status, 'verified');
  assert.equal(v.criteria[1].status, 'unverified');
});

test('全部验收都被真实校验证实 → pass', () => {
  const v = judge({
    acceptance: ['显示 7', '历史里有算式'],
    verifications: [
      { index: 0, ok: true, kind: 'text' },
      { index: 1, ok: true, kind: 'text' },
    ],
    modelVerdict: 'pass',
  });
  assert.equal(v.verdict, 'pass');
  assert.equal(v.realChecks, 2);
  assert.ok(v.criteria.every((c) => c.status === 'verified'));
});

test('视觉校验真的跑过（kind=visual）算真实校验', () => {
  const v = judge({
    acceptance: ['布局正常'],
    verifications: [{ index: 0, ok: true, kind: 'visual' }],
    modelVerdict: 'pass',
  });
  assert.equal(v.verdict, 'pass');
  assert.equal(v.realChecks, 1);
});

test('某条校验失败 → 该条 failed，整体 fail，模型说 pass 无效', () => {
  const v = judge({
    acceptance: ['显示 7'],
    verifications: [{ index: 0, ok: false, kind: 'text', detail: '看到 6' }],
    modelVerdict: 'pass',
  });
  assert.equal(v.verdict, 'fail');
  assert.equal(v.criteria[0].status, 'failed');
  assert.match(v.criteria[0].evidence, /6/);
});

test('执行期硬失败优先于一切', () => {
  const v = judge({ acceptance: [], verifications: [{ index: null, ok: true, kind: 'text' }], hardFailure: '断言炸了' });
  assert.equal(v.verdict, 'fail');
  assert.match(v.message, /硬失败/);
});

test('模型诚实上报 blocked 予以尊重', () => {
  const v = judge({ acceptance: ['进主页'], verifications: [], modelVerdict: 'blocked', modelMessage: '未登录' });
  assert.equal(v.verdict, 'blocked');
});

test('模型自报 fail 予以尊重（它可能看到控件树查不出的缺陷）', () => {
  const v = judge({ acceptance: ['显示 7'], verifications: [{ index: 0, ok: true, kind: 'text' }], modelVerdict: 'fail', modelMessage: '数据看着不对' });
  assert.equal(v.verdict, 'fail');
});

test('无验收标准：做过至少一次真实校验才允许 pass', () => {
  const ok = judge({ acceptance: [], verifications: [{ index: null, ok: true, kind: 'text' }], modelVerdict: 'pass' });
  assert.equal(ok.verdict, 'pass');
  const bad = judge({ acceptance: [], verifications: [], modelVerdict: 'pass' });
  assert.equal(bad.verdict, 'fail');
});

test('claimedIndices：兼容 check.acceptance 显式写法与 acceptance[].met', () => {
  assert.deepEqual(claimedIndices({ check: { acceptance: [0, 2] } }, 3), [0, 2]);
  assert.deepEqual(claimedIndices({ acceptance: [{ index: 1, met: true }, { index: 0, met: false }] }, 3), [1]);
  // 越界与非法序号被过滤
  assert.deepEqual(claimedIndices({ check: { acceptance: [5, -1, 'x'] } }, 3), []);
});

test('toVerifications：无绑定标准时仍产出一条 index=null 用于统计', () => {
  assert.deepEqual(toVerifications({ indices: [], ok: true, kind: 'text' }), [
    { index: null, ok: true, kind: 'text', detail: '', evidence: '' },
  ]);
  const two = toVerifications({ indices: [0, 1], ok: true, kind: 'text', detail: 'd' });
  assert.equal(two.length, 2);
  assert.equal(two[1].index, 1);
});
