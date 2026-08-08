/**
 * 「取数」半段的单测：parseUiXml 把 dump 的 XML 解析成模型看到的元素列表，
 * buildAssertion + textAssert 在这份列表上做确定性断言。
 * 这三者都是纯函数，喂录制的 XML 就能复现真机上的判断，是离线回归的地基。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseUiXml, uiToPrompt } from '../server/src/adb.js';
import { textAssert } from '../server/src/runner.js';
import { buildAssertion } from '../server/src/agent.js';

const CALC_XML = `<hierarchy>
  <node text="3+4" resource-id="com.calc:id/expression" bounds="[0,0][400,80]" class="android.widget.TextView"/>
  <node text="7" resource-id="com.calc:id/result" bounds="[0,80][400,160]" class="android.widget.TextView"/>
  <node text="=" resource-id="com.calc:id/eq" clickable="true" bounds="[300,600][400,700]" class="android.widget.Button"/>
</hierarchy>`;

test('parseUiXml：解析出带 ref 的元素，过滤零面积/无意义节点', () => {
  const els = parseUiXml(CALC_XML);
  assert.equal(els.length, 3);
  assert.equal(els[0].ref, 1);
  assert.equal(els[1].text, '7');
  assert.equal(els[1].resId, 'result');
  assert.equal(els[2].clickable, true);
  assert.equal(els[2].cls, 'Button');
});

test('parseUiXml：忽略 bounds 退化(宽或高<=0)的节点', () => {
  const els = parseUiXml('<node text="x" bounds="[10,10][10,50]" class="a.b.C"/>');
  assert.equal(els.length, 0);
});

test('parseUiXml：clsIndex 标记同类控件的序号', () => {
  const els = parseUiXml(
    '<node text="a" clickable="true" bounds="[0,0][10,10]" class="a.Button"/>' +
      '<node text="b" clickable="true" bounds="[0,10][10,20]" class="a.Button"/>'
  );
  assert.equal(els[0].clsIndex, 0);
  assert.equal(els[1].clsIndex, 1);
});

test('buildAssertion + textAssert：钉到 result 控件精确等值 7 → 通过', () => {
  const els = parseUiXml(CALC_XML);
  const scopeEl = els.find((e) => e.ref === 2);
  const a = buildAssertion({ equals: '7' }, scopeEl);
  const r = textAssert(els, a, {});
  assert.equal(r.ok, true);
});

test('textAssert：result 显示 6 但期望 7 → 不通过（这是最该守住的一类：防误判通过）', () => {
  const els = parseUiXml(CALC_XML.replace('text="7"', 'text="6"'));
  const scopeEl = els.find((e) => e.ref === 2);
  const a = buildAssertion({ equals: '7' }, scopeEl);
  const r = textAssert(els, a, {});
  assert.equal(r.ok, false);
});

test('textAssert：整页 contains 命中页面文案', () => {
  const els = parseUiXml(CALC_XML);
  const r = textAssert(els, buildAssertion({ contains: ['3+4'] }, null), {});
  assert.equal(r.ok, true);
});

test('textAssert：notContains 出现了不该有的文本 → 不通过', () => {
  const els = parseUiXml(CALC_XML);
  const r = textAssert(els, buildAssertion({ notContains: ['7'] }, null), {});
  assert.equal(r.ok, false);
});

test('uiToPrompt：压成带 ref 与坐标的紧凑文本喂模型', () => {
  const out = uiToPrompt(parseUiXml(CALC_XML));
  assert.match(out, /#2 <TextView> "7"/);
  assert.match(out, /@\(200,120\)/);
});
