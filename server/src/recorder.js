/**
 * 录制 / 拾取：前端把截图上的点击位置发过来，后端在控件树里找出对应控件，
 * 生成主备选择器并真机执行，然后把这一步追加到场景里。
 * 这是保证用例 100% 准确的路径——不依赖模型猜控件，模型只在自愈时兜底。
 */
import * as adb from './adb.js';
import { selectorFromElement } from './selector.js';
import { insertStep, getScenario, listSteps } from './store.js';
import { emitEvent } from './bus.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 抓一次「投屏帧」：截图 + 控件树 + 设备尺寸，前端据此在图上画热区 */
export async function captureFrame(serial, { withUi = true } = {}) {
  const target = await adb.resolveSerial(serial);
  const info = await adb.deviceInfo(target);
  const shot = await adb.screenshot(target, 'frame');
  const focus = await adb.currentActivity(target).catch(() => ({ packageName: '', activity: '' }));
  let elements = [];
  if (withUi) elements = await adb.dumpUi(target).catch(() => []);
  return {
    serial: target,
    width: info.width,
    height: info.height,
    screenshot: shot.url,
    focus,
    elements: elements.map(pickable),
  };
}

function pickable(e) {
  return {
    ref: e.ref,
    text: e.text,
    desc: e.desc,
    resId: e.resId,
    cls: e.cls,
    clickable: e.clickable,
    editable: e.editable,
    scrollable: e.scrollable,
    enabled: e.enabled,
    bounds: e.bounds,
  };
}

/** 命中最内层（面积最小）的可交互控件；没有可交互的就取最小的可见控件 */
export function hitTest(elements, x, y) {
  const inside = elements.filter(
    (e) => x >= e.bounds.x1 && x <= e.bounds.x2 && y >= e.bounds.y1 && y <= e.bounds.y2
  );
  if (!inside.length) return null;
  const area = (e) => e.bounds.w * e.bounds.h;
  const interactive = inside.filter((e) => e.clickable || e.editable);
  const pool = interactive.length ? interactive : inside;
  return pool.slice().sort((a, b) => area(a) - area(b))[0];
}

/** 「检查元素」：点一下图，返回这个控件的全部信息和推荐选择器，不执行动作 */
export async function inspect({ serial, x, y }) {
  const target = await adb.resolveSerial(serial);
  const elements = await adb.dumpUi(target);
  const el = hitTest(elements, Number(x), Number(y));
  if (!el) return { hit: null, message: '该位置没有可识别控件（可能是纯图片区域，可改用坐标步骤或视觉断言）' };
  const selector = selectorFromElement(el);
  // 唯一性检查：主选择器在当前页命中几个，>1 说明不稳，提示用备选
  const uniqueness = uniquenessOf(elements, selector.primary);
  return { hit: pickable(el), selector, uniqueness };
}

function uniquenessOf(elements, rule) {
  if (!rule?.by) return { count: 0, unique: false };
  const v = String(rule.value || '').toLowerCase();
  const map = {
    resId: (e) => e.resId?.toLowerCase() === v,
    text: (e) => e.text?.toLowerCase() === v,
    textContains: (e) => e.text?.toLowerCase().includes(v),
    desc: (e) => e.desc?.toLowerCase() === v,
    cls: (e) => e.cls?.toLowerCase() === v,
  };
  const f = map[rule.by];
  const count = f ? elements.filter(f).length : 0;
  return { count, unique: count === 1 };
}

/**
 * 录制一步：拾取控件 → 真机执行 → 落库成步骤。
 * action: tap | long_press | input
 */
export async function recordAction({ scenarioId, serial, x, y, action = 'tap', value = '', name = '' }) {
  const scenario = getScenario(scenarioId, { withSteps: false });
  if (!scenario) throw new Error('场景不存在');
  const target = await adb.resolveSerial(serial);
  const elements = await adb.dumpUi(target);
  const el = hitTest(elements, Number(x), Number(y));
  if (!el) throw new Error('该位置没有可识别控件，无法录制成稳定步骤');

  const selector = selectorFromElement(el);
  const label = el.text || el.desc || el.resId || el.cls;

  if (action === 'tap') await adb.tap(target, el.bounds.cx, el.bounds.cy);
  else if (action === 'long_press') await adb.longPress(target, el.bounds.cx, el.bounds.cy);
  else if (action === 'input') {
    await adb.tap(target, el.bounds.cx, el.bounds.cy);
    await sleep(400);
    await adb.keyEvent(target, 'KEYCODE_MOVE_END');
    for (let i = 0; i < 40; i++) await adb.keyEvent(target, 'KEYCODE_DEL');
    await adb.inputText(target, value);
  } else throw new Error(`录制不支持的动作：${action}`);

  await sleep(1200);
  const after = await adb.screenshot(target, `rec${scenarioId}`).catch(() => ({ url: '' }));

  const step = insertStep(scenarioId, {
    name: name || `${action === 'input' ? '输入' : action === 'long_press' ? '长按' : '点击'} ${label}`.slice(0, 60),
    action,
    selector,
    value: action === 'input' ? value : '',
    options: {},
  });

  emitEvent('record:step', { scenarioId, step, screenshot: after.url });
  return { step, screenshot: after.url, total: listSteps(scenarioId).length, hit: pickable(el) };
}

/** 录制无控件的动作：滑动 / 按键 / 等待 / 断言 */
export async function recordRaw({ scenarioId, serial, action, options = {}, value = '', assertion = {}, name = '' }) {
  if (!getScenario(scenarioId, { withSteps: false })) throw new Error('场景不存在');
  const target = await adb.resolveSerial(serial);

  if (action === 'swipe') {
    const info = await adb.deviceInfo(target);
    const dir = ['up', 'down', 'left', 'right'].includes(options.direction) ? options.direction : 'up';
    const map = {
      up: [info.width / 2, info.height * 0.75, info.width / 2, info.height * 0.3],
      down: [info.width / 2, info.height * 0.3, info.width / 2, info.height * 0.75],
      left: [info.width * 0.85, info.height / 2, info.width * 0.15, info.height / 2],
      right: [info.width * 0.15, info.height / 2, info.width * 0.85, info.height / 2],
    };
    await adb.swipe(target, ...map[dir], 350);
  } else if (action === 'key') {
    const keys = { back: 'KEYCODE_BACK', home: 'KEYCODE_HOME', enter: 'KEYCODE_ENTER' };
    await adb.keyEvent(target, keys[String(value).toLowerCase()] || 'KEYCODE_BACK');
  } else if (action === 'wait' || action === 'assert' || action === 'assert_visual' || action === 'ref') {
    // 这些步骤录制时不需要真机动作
  } else {
    throw new Error(`录制不支持的动作：${action}`);
  }

  await sleep(action === 'wait' ? 0 : 900);
  const step = insertStep(scenarioId, { name, action, selector: {}, value, assertion, options });
  const shot = await adb.screenshot(target, `rec${scenarioId}`).catch(() => ({ url: '' }));
  emitEvent('record:step', { scenarioId, step, screenshot: shot.url });
  return { step, screenshot: shot.url, total: listSteps(scenarioId).length };
}

/** 按坐标比例点击（图片按钮等抓不到控件的场景兜底） */
export async function recordPoint({ scenarioId, serial, x, y, name = '' }) {
  const target = await adb.resolveSerial(serial);
  const info = await adb.deviceInfo(target);
  await adb.tap(target, x, y);
  await sleep(1200);
  const step = insertStep(scenarioId, {
    name: name || `按坐标点击 (${Math.round(x)},${Math.round(y)})`,
    action: 'tap',
    selector: {
      primary: { by: 'point', value: `${(x / info.width).toFixed(4)},${(y / info.height).toFixed(4)}` },
      fallbacks: [],
      snapshot: { cx: Math.round(x), cy: Math.round(y), cls: 'Point' },
    },
    options: { byPoint: true },
  });
  const shot = await adb.screenshot(target, `rec${scenarioId}`).catch(() => ({ url: '' }));
  return { step, screenshot: shot.url };
}
