import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { SHOTS_DIR } from './paths.js';

const ADB = process.env.ADB_PATH || 'adb';
const MAX_BUFFER = 64 * 1024 * 1024;

fs.mkdirSync(SHOTS_DIR, { recursive: true });

function run(args, { binary = false, timeout = 30000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      ADB,
      args,
      { maxBuffer: MAX_BUFFER, timeout, encoding: binary ? 'buffer' : 'utf8' },
      (err, stdout, stderr) => {
        if (err) {
          const detail = (binary ? stderr?.toString() : stderr) || err.message;
          reject(new Error(`adb ${args.join(' ')} 失败: ${detail.trim()}`));
          return;
        }
        resolve(stdout);
      }
    );
  });
}

/** adb 命令是否可用 */
export async function adbAvailable() {
  try {
    await run(['version'], { timeout: 5000 });
    return true;
  } catch {
    return false;
  }
}

/** 已连接设备列表 */
export async function listDevices() {
  const out = await run(['devices', '-l'], { timeout: 10000 });
  return out
    .split('\n')
    .slice(1)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('*'))
    .map((line) => {
      const [serial, state, ...rest] = line.split(/\s+/);
      const meta = Object.fromEntries(
        rest
          .filter((kv) => kv.includes(':'))
          .map((kv) => {
            const i = kv.indexOf(':');
            return [kv.slice(0, i), kv.slice(i + 1)];
          })
      );
      return {
        serial,
        state,
        model: meta.model || '',
        product: meta.product || '',
        device: meta.device || '',
        transportId: meta.transport_id || '',
      };
    });
}

/** 没指定 serial 时挑第一台在线设备 */
export async function resolveSerial(serial) {
  const devices = await listDevices();
  const online = devices.filter((d) => d.state === 'device');
  if (serial) {
    if (!online.some((d) => d.serial === serial)) {
      throw new Error(`设备 ${serial} 未在线（当前在线：${online.map((d) => d.serial).join(', ') || '无'}）`);
    }
    return serial;
  }
  if (!online.length) throw new Error('没有在线的 adb 设备，请连接手机并开启 USB 调试');
  return online[0].serial;
}

const sh = (serial, cmd, opts) => run(['-s', serial, 'shell', cmd], opts);

export async function deviceInfo(serial) {
  const [size, sdk, release, brand, model] = await Promise.all([
    sh(serial, 'wm size'),
    sh(serial, 'getprop ro.build.version.sdk'),
    sh(serial, 'getprop ro.build.version.release'),
    sh(serial, 'getprop ro.product.brand'),
    sh(serial, 'getprop ro.product.model'),
  ]);
  const m = /Override size:\s*(\d+)x(\d+)/.exec(size) || /Physical size:\s*(\d+)x(\d+)/.exec(size);
  return {
    serial,
    width: m ? Number(m[1]) : 1080,
    height: m ? Number(m[2]) : 1920,
    sdk: sdk.trim(),
    release: release.trim(),
    brand: brand.trim(),
    model: model.trim(),
  };
}

/** 已安装的第三方包 */
export async function listPackages(serial, keyword = '') {
  const out = await sh(serial, 'pm list packages -3');
  return out
    .split('\n')
    .map((l) => l.trim().replace(/^package:/, ''))
    .filter(Boolean)
    .filter((p) => !keyword || p.toLowerCase().includes(keyword.toLowerCase()))
    .sort();
}

export async function currentActivity(serial) {
  // 多屏设备会输出多组 mCurrentFocus，前面几组常为 null，取最后一个有效的
  const out = await sh(serial, 'dumpsys window 2>/dev/null | grep -E "mCurrentFocus|mFocusedApp"');
  const matches = [...out.matchAll(/mCurrentFocus=Window\{\S+\s+\S+\s+([^}\s]+)/g)].map((m) => m[1]);
  const focus = matches.filter((v) => v && v !== 'null').pop();
  if (focus) {
    const [pkg, act = ''] = focus.split('/');
    return { packageName: pkg, activity: act, raw: focus };
  }
  const app = [...out.matchAll(/mFocusedApp=ActivityRecord\{\S+\s+\S+\s+([^\s}]+)/g)].map((m) => m[1]);
  const last = app.filter((v) => v && v !== 'null').pop();
  if (last) {
    const [pkg, act = ''] = last.split('/');
    return { packageName: pkg, activity: act, raw: last };
  }
  return { packageName: '', activity: '', raw: '' };
}

/* ---------- 基础动作 ---------- */

export const tap = (serial, x, y) => sh(serial, `input tap ${Math.round(x)} ${Math.round(y)}`);

export const swipe = (serial, x1, y1, x2, y2, ms = 300) =>
  sh(serial, `input swipe ${Math.round(x1)} ${Math.round(y1)} ${Math.round(x2)} ${Math.round(y2)} ${ms}`);

export const longPress = (serial, x, y, ms = 800) =>
  sh(serial, `input swipe ${Math.round(x)} ${Math.round(y)} ${Math.round(x)} ${Math.round(y)} ${ms}`);

export const keyEvent = (serial, key) => sh(serial, `input keyevent ${String(key).replace(/[^A-Z0-9_]/gi, '')}`);

export async function inputText(serial, text) {
  // 优先走 adb shell input text（需转义），非 ASCII 走剪贴板兜底提示
  const ascii = /^[\x20-\x7E]*$/.test(text);
  if (ascii) {
    const escaped = text.replace(/(["'\\$`&|;<>()\s])/g, '\\$1');
    await sh(serial, `input text ${escaped || "''"}`);
    return { method: 'input-text' };
  }
  // 非 ASCII：拆成 unicode 逐字输入不可靠，改用 am broadcast + ADBKeyboard（若装了）
  const b64 = Buffer.from(text, 'utf8').toString('base64');
  await sh(serial, `am broadcast -a ADB_INPUT_B64 --es msg '${b64}'`);
  return { method: 'adb-keyboard-broadcast', note: '非 ASCII 文本需设备安装 ADBKeyboard 输入法' };
}

export const launchApp = (serial, pkg) =>
  sh(serial, `monkey -p ${pkg} -c android.intent.category.LAUNCHER 1`, { timeout: 20000 });

/** 屏幕是否真正亮着（AOD / Dozing 一律视为熄屏，需要 WAKEUP） */
export async function isScreenOn(serial) {
  const power = await sh(serial, 'dumpsys power 2>/dev/null | grep -E "mWakefulness=" | head -1');
  if (/mWakefulness=/.test(power)) return /mWakefulness=Awake/.test(power);
  const disp = await sh(serial, 'dumpsys display 2>/dev/null | grep -E "mScreenState" | head -1');
  return /mScreenState=ON\b/i.test(disp);
}

/** 是否还停在锁屏/keyguard 上 */
export async function isLocked(serial) {
  // 小米等定制系统在锁屏和 PIN 输入页时 mCurrentFocus 都是 NotificationShade，
  // 用「前台焦点窗口」判定比 mDreamingLockscreen 可靠（后者在已解锁后仍可能为 true）。
  const focus = await currentActivity(serial);
  const name = `${focus.packageName}/${focus.activity}`;
  if (/NotificationShade|Keyguard|Lockscreen|StatusBar/i.test(name)) return true;
  return !focus.packageName;
}

/** 当前是否停在密码/PIN 输入页 */
export async function isPinPad(serial) {
  try {
    const els = await dumpUi(serial);
    const digits = new Set(els.map((e) => e.text).filter((t) => /^[0-9]$/.test(t)));
    return digits.size >= 8;
  } catch {
    return false;
  }
}

/**
 * 亮屏 + 划开锁屏（可选输入 PIN）。
 * 从 Dozing/AOD 唤醒后系统需要一点时间才响应触摸，所以上滑会重试几次。
 * 图案锁/指纹这类 adb 无法模拟的锁会明确抛错。
 */
export async function ensureAwake(serial, pin = '') {
  if (!(await isScreenOn(serial))) {
    await keyEvent(serial, 'KEYCODE_WAKEUP');
    await new Promise((r) => setTimeout(r, 1500));
  }
  if (!(await isLocked(serial))) return { unlocked: true, action: 'none' };

  const info = await deviceInfo(serial);
  const digits = String(pin).replace(/\D/g, '');

  for (let attempt = 1; attempt <= 3; attempt++) {
    await keyEvent(serial, 'KEYCODE_WAKEUP').catch(() => {});
    await swipe(serial, info.width / 2, info.height * 0.78, info.width / 2, info.height * 0.22, 400);
    await new Promise((r) => setTimeout(r, 1800));

    if (!(await isLocked(serial))) return { unlocked: true, action: `swipe(第${attempt}次)` };

    if (await isPinPad(serial)) {
      if (!digits) {
        throw new Error(
          '设备锁屏需要输入数字密码。请到「系统设置 → 执行环境 → 锁屏解锁」填写 PIN 码，或在测试机上关闭锁屏密码。'
        );
      }
      await sh(serial, `input text ${digits}`);
      await new Promise((r) => setTimeout(r, 600));
      await keyEvent(serial, 'KEYCODE_ENTER');
      await new Promise((r) => setTimeout(r, 2000));
      if (!(await isLocked(serial))) return { unlocked: true, action: 'swipe+pin' };
      throw new Error('已输入 PIN 但仍未解锁，请检查「系统设置」里填写的 PIN 是否正确。');
    }
  }

  // 部分 ROM 支持这个命令，作为最后兜底
  await sh(serial, 'wm dismiss-keyguard').catch(() => {});
  await new Promise((r) => setTimeout(r, 1500));
  if (!(await isLocked(serial))) return { unlocked: true, action: 'dismiss-keyguard' };

  throw new Error(
    '设备处于锁屏状态且无法自动解锁（图案锁与指纹无法通过 adb 模拟）。请在测试机上关闭锁屏密码，或改用数字 PIN 并在「系统设置 → 锁屏解锁」中填写。'
  );
}

export const stopApp = (serial, pkg) => sh(serial, `am force-stop ${pkg}`);

export const clearApp = (serial, pkg) => sh(serial, `pm clear ${pkg}`);

/** 供「shell 步骤」使用的裸命令通道，默认关闭，需在系统设置里显式开启 */
export const shellRaw = (serial, cmd) => sh(serial, cmd, { timeout: 30000 });

/* ---------- 截图 ---------- */

export async function screenshot(serial, tag = 'shot') {
  const buf = await run(['-s', serial, 'exec-out', 'screencap', '-p'], { binary: true, timeout: 30000 });
  const name = `${Date.now()}-${tag.replace(/[^\w.-]/g, '_')}.png`;
  const file = path.join(SHOTS_DIR, name);
  fs.writeFileSync(file, buf);
  return { file, name, url: `/screenshots/${name}`, bytes: buf.length };
}

/* ---------- UI 层级 ---------- */

const ATTR_RE = /([\w-]+)="([^"]*)"/g;

function parseBounds(raw) {
  const m = /\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/.exec(raw || '');
  if (!m) return null;
  const [x1, y1, x2, y2] = m.slice(1).map(Number);
  return { x1, y1, x2, y2, cx: Math.round((x1 + x2) / 2), cy: Math.round((y1 + y2) / 2), w: x2 - x1, h: y2 - y1 };
}

/**
 * dump 当前界面控件树，返回给 LLM 的扁平元素列表。
 * 每个元素带稳定的 ref 序号，模型只需回 ref 就能点击。
 */
export async function dumpUi(serial) {
  return (await dumpUiRaw(serial)).elements;
}

/**
 * 同 dumpUi,但连原始 XML 一起返回。用于证据落盘:
 * 判定依据的第一手材料是控件树本身,必须能存档回溯。
 */
export async function dumpUiRaw(serial) {
  const remote = '/sdcard/pathfinder_ui_dump.xml';
  await sh(serial, `uiautomator dump ${remote} >/dev/null 2>&1`, { timeout: 30000 });
  const xml = await run(['-s', serial, 'exec-out', 'cat', remote], { timeout: 20000 });
  if (!xml.includes('<node')) throw new Error('UI 层级为空，可能当前界面禁止抓取（如支付页/安全键盘）');
  return { elements: parseUiXml(xml), xml };
}

/**
 * 纯函数:把一份 uiautomator dump 的 XML 解析成扁平元素列表。
 * 不碰设备,因此离线 eval 和单测可以直接喂录制好的 XML 复现「AI 当时看到的界面」——
 * 这是「AI 取数,程序判卷」里「取数」那半段能被回归测试的关键。
 */
export function parseUiXml(xml) {
  const elements = [];
  const nodeRe = /<node\b([^>]*?)\/?>/g;
  let m;
  while ((m = nodeRe.exec(xml)) !== null) {
    const attrs = {};
    let a;
    ATTR_RE.lastIndex = 0;
    while ((a = ATTR_RE.exec(m[1])) !== null) attrs[a[1]] = a[2];

    const bounds = parseBounds(attrs.bounds);
    if (!bounds || bounds.w <= 0 || bounds.h <= 0) continue;

    const text = (attrs.text || '').trim();
    const desc = (attrs['content-desc'] || '').trim();
    const resId = attrs['resource-id'] || '';
    const clickable = attrs.clickable === 'true';
    const editable = attrs.class?.includes('EditText') || attrs.focusable === 'true';
    const checkable = attrs.checkable === 'true';
    const scrollable = attrs.scrollable === 'true';

    // 只保留对交互/断言有意义的节点，控制送给模型的 token 量
    if (!text && !desc && !clickable && !scrollable && !checkable && !resId) continue;

    elements.push({
      ref: elements.length + 1,
      text,
      desc,
      resId: resId.split('/').pop() || '',
      cls: (attrs.class || '').split('.').pop(),
      clickable,
      editable: !!editable,
      checked: attrs.checked === 'true',
      selected: attrs.selected === 'true',
      scrollable,
      enabled: attrs.enabled !== 'false',
      bounds,
    });
  }
  // 同类控件里的第几个。cls 选择器要靠它才能钉到具体一个，
  // 否则「第 N 个 Button」永远解析成第 0 个，静默点错控件还看不出来。
  const seen = new Map();
  for (const e of elements) {
    const n = seen.get(e.cls) || 0;
    e.clsIndex = n;
    seen.set(e.cls, n + 1);
  }
  return elements;
}

/** 压成紧凑文本喂给 LLM */
export function uiToPrompt(elements, limit = 90) {
  const kept = elements
    .filter((e) => e.text || e.desc || e.clickable || e.scrollable || e.editable)
    .slice(0, limit);
  const lines = kept.map((e) => {
    const flags = [
      e.clickable ? 'clickable' : '',
      e.editable ? 'editable' : '',
      e.scrollable ? 'scrollable' : '',
      e.checked ? 'checked' : '',
      e.enabled ? '' : 'disabled',
    ]
      .filter(Boolean)
      .join(',');
    const label = e.text || e.desc || e.resId || e.cls;
    return `#${e.ref} <${e.cls}> "${label}"${e.resId ? ` id=${e.resId}` : ''}${flags ? ` [${flags}]` : ''} @(${e.bounds.cx},${e.bounds.cy})`;
  });
  return lines.join('\n') || '(当前页面没有可识别控件)';
}

/** 页面指纹，用于判断动作后界面是否变化 / 是否卡死 */
export function screenSignature(elements) {
  return elements
    .slice(0, 40)
    .map((e) => `${e.cls}:${e.text || e.desc || e.resId}`)
    .join('|');
}
