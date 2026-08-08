/**
 * 选择器体系：一个步骤带「主选择器 + 备选选择器」，都失败时交给 AI 自愈。
 * 选择器只描述控件特征，坐标永远由后端从命中控件的 bounds 换算，不让模型猜像素。
 */
import { chat, parseJson } from './llm.js';

/** 支持的定位方式 */
export const BY = ['resId', 'text', 'textContains', 'desc', 'cls', 'xpath'];

const norm = (s) => String(s ?? '').trim();
const lower = (s) => norm(s).toLowerCase();

/** 从一个控件生成推荐选择器（拾取/录制时用）：resId 最稳，其次文本，再其次描述 */
export function selectorFromElement(el) {
  const cands = [];
  if (el.resId) cands.push({ by: 'resId', value: el.resId });
  if (el.text) cands.push({ by: 'text', value: el.text });
  if (el.desc) cands.push({ by: 'desc', value: el.desc });
  if (el.text && el.text.length > 6) cands.push({ by: 'textContains', value: el.text.slice(0, 6) });
  if (el.cls) cands.push({ by: 'cls', value: el.cls, index: el.clsIndex ?? 0 });

  return {
    primary: cands[0] || { by: 'cls', value: el.cls || 'View', index: 0 },
    fallbacks: cands.slice(1, 4),
    snapshot: {
      text: el.text || '',
      desc: el.desc || '',
      resId: el.resId || '',
      cls: el.cls || '',
      clickable: !!el.clickable,
      editable: !!el.editable,
      cx: el.bounds?.cx ?? 0,
      cy: el.bounds?.cy ?? 0,
    },
  };
}

/** 单条定位规则求值，返回命中的控件数组 */
function matchOne(elements, rule) {
  if (!rule || !rule.by) return [];
  const v = norm(rule.value);
  if (!v) return [];
  const lv = lower(v);

  switch (rule.by) {
    case 'resId':
      return elements.filter((e) => lower(e.resId) === lv);
    case 'text':
      return elements.filter((e) => lower(e.text) === lv);
    case 'textContains':
      return elements.filter((e) => lower(e.text).includes(lv) || lower(e.desc).includes(lv));
    case 'desc':
      return elements.filter((e) => lower(e.desc) === lv);
    case 'cls': {
      const hit = elements.filter((e) => lower(e.cls) === lv);
      const i = Number(rule.index) || 0;
      return hit[i] ? [hit[i]] : [];
    }
    case 'xpath':
      // 简化 xpath：//cls[@text='x'] / //*[@resource-id='y'] / //*[contains(@text,'z')]
      return matchXpath(elements, v);
    default:
      return [];
  }
}

function matchXpath(elements, xp) {
  const cls = /\/\/([\w.]+)\b/.exec(xp)?.[1];
  const eqText = /@text=['"]([^'"]+)['"]/.exec(xp)?.[1];
  const eqId = /@resource-id=['"]([^'"]+)['"]/.exec(xp)?.[1];
  const eqDesc = /@content-desc=['"]([^'"]+)['"]/.exec(xp)?.[1];
  const ct = /contains\(@?[\w-]*text[^,]*,\s*['"]([^'"]+)['"]\)/.exec(xp)?.[1];
  const idx = Number(/\[(\d+)\]\s*$/.exec(xp)?.[1] || 0);

  let hit = elements;
  if (cls && cls !== '*') hit = hit.filter((e) => lower(e.cls) === lower(cls));
  if (eqText) hit = hit.filter((e) => lower(e.text) === lower(eqText));
  if (eqId) hit = hit.filter((e) => lower(e.resId) === lower(eqId) || lower(e.resId).endsWith(lower(eqId)));
  if (eqDesc) hit = hit.filter((e) => lower(e.desc) === lower(eqDesc));
  if (ct) hit = hit.filter((e) => lower(e.text).includes(lower(ct)));
  if (idx > 0) return hit[idx - 1] ? [hit[idx - 1]] : [];
  return hit;
}

export function ruleText(rule) {
  if (!rule?.by) return '(空)';
  return `${rule.by}=${rule.value}${rule.index ? `[${rule.index}]` : ''}`;
}

/** 单条定位规则求值，返回命中的控件数组（对外暴露给断言的 scope 用） */
export function matchRule(elements, rule) {
  return matchOne(elements, rule);
}

/**
 * 按「主 → 备 → 备…」顺序定位控件。
 * prefer 指明这一步要拿控件干什么：'clickable' / 'editable'。
 * 一条规则命中多个控件时（比如 textContains=3 同时命中历史记录文本和数字键），
 * 优先挑能真正接受这个操作的那个，避免点到一段只读文本上。
 * 返回 { el, rule, via:'primary'|'fallback'|null, tried:[] }
 */
export function locate(elements, selector = {}, { prefer = '' } = {}) {
  const tried = [];
  const rules = [selector.primary, ...(selector.fallbacks || [])].filter((r) => r && r.by);
  for (let i = 0; i < rules.length; i++) {
    const hit = matchOne(elements, rules[i]);
    tried.push({ rule: rules[i], count: hit.length });
    const alive = hit.filter((e) => e.enabled !== false);
    const pool = alive.length ? alive : hit;
    const usable =
      (prefer === 'clickable' && pool.find((e) => e.clickable && !e.editable)) ||
      (prefer === 'editable' && pool.find((e) => e.editable)) ||
      (prefer && pool.find((e) => e.clickable || e.editable)) ||
      pool[0];
    if (usable) return { el: usable, rule: rules[i], via: i === 0 ? 'primary' : 'fallback', tried, count: pool.length };
  }
  return { el: null, rule: null, via: null, tried };
}

const HEAL_SYSTEM = `你是 Android UI 自动化的元素自愈助手。
一个测试步骤的主选择器和备选选择器在当前界面都没匹配到控件。请从当前控件列表里找出「最可能是同一个控件」的那一个。

判断依据（按重要性）：
1. 原控件的 resource-id / 文本 / 描述 是否有相似或改版后的对应项
2. 步骤意图（步骤名、动作、要输入的值）对应的功能是否就是这个控件
3. 位置是否接近原坐标、控件类型是否一致

严格输出 JSON，不要 markdown：
{"ref": 12, "confidence": 0.86, "reason": "原 id 为 btn_login，当前界面 id 为 login_btn 且文本仍是登录", "newSelector": {"by":"resId","value":"login_btn"}}

找不到任何可信控件时输出：{"ref": 0, "confidence": 0, "reason": "当前界面不存在对应控件，可能未跳转到目标页面"}
by 只能取 resId | text | textContains | desc | cls。confidence 低于 0.6 视为不可信，请诚实给分。`;

/**
 * 主备选择器都失败时的 AI 自愈：让模型在当前控件列表里找回同一个控件。
 * 命中后步骤会被标记 pending_confirm（待人工确认），不会静默改掉用例。
 */
export async function healSelector({ step, selector, elements, uiText, signal }) {
  const snap = selector.snapshot || {};
  const user = `【步骤】${step.name || step.action}
动作：${step.action}${step.value ? ` 值："${step.value}"` : ''}
原主选择器：${ruleText(selector.primary)}
原备选选择器：${(selector.fallbacks || []).map(ruleText).join(' / ') || '(无)'}
录制时该控件长这样：文本="${snap.text}" 描述="${snap.desc}" id="${snap.resId}" 类型=${snap.cls} 位置=(${snap.cx},${snap.cy})

【当前界面控件列表】
${uiText}

请找出对应控件并输出 JSON。`;

  const { text } = await chat(
    [
      { role: 'system', content: HEAL_SYSTEM },
      { role: 'user', content: user },
    ],
    { json: true, temperature: 0, maxTokens: 400, signal }
  );
  const d = parseJson(text);
  const ref = Number(d.ref) || 0;
  const confidence = Number(d.confidence) || 0;
  const el = ref ? elements.find((e) => e.ref === ref) : null;
  if (!el || confidence < 0.6) {
    return { ok: false, confidence, reason: d.reason || '模型未找到可信控件' };
  }
  const newRule =
    d.newSelector?.by && BY.includes(d.newSelector.by) && norm(d.newSelector.value)
      ? { by: d.newSelector.by, value: norm(d.newSelector.value) }
      : selectorFromElement(el).primary;

  return { ok: true, el, confidence, reason: d.reason || '', newRule };
}

/** 自愈成功后把新规则提到 primary，老规则降级为 fallback（保留历史，便于回滚） */
export function promoteRule(selector, newRule) {
  const old = [selector.primary, ...(selector.fallbacks || [])].filter(
    (r) => r && r.by && !(r.by === newRule.by && lower(r.value) === lower(newRule.value))
  );
  return { ...selector, primary: newRule, fallbacks: old.slice(0, 3) };
}

/**
 * 把「控件上的文字」映射到真实控件并生成选择器（AI 生成/导入用例时用）。
 * 探索信息里见过这个控件就用它的 resId 等强特征，没见过就退化成文本包含匹配，
 * 执行时若定位失败会走 AI 自愈。
 */
export function selectorForLabel(elements, label) {
  const t = lower(label);
  if (!t) return {};
  const hit =
    elements.find((e) => lower(e.text) === t || lower(e.desc) === t) ||
    elements.find((e) => lower(e.text).includes(t) || lower(e.desc).includes(t)) ||
    elements.find((e) => lower(e.resId).includes(t));
  if (hit) return selectorFromElement(hit);
  return {
    primary: { by: 'textContains', value: norm(label) },
    fallbacks: [{ by: 'desc', value: norm(label) }],
    snapshot: { text: norm(label), guessed: true },
  };
}


