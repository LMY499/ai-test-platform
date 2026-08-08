import { getSetting } from './db.js';

export const DEFAULT_LLM = {
  baseUrl: 'https://api.deepseek.com/v1',
  apiKey: '',
  model: 'deepseek-chat',
  temperature: 0.2,
  maxTokens: 4096,
};

/** 视觉模型可以和文本模型不同（如文本用 GLM，视觉用豆包），留空则复用文本模型配置 */
export const DEFAULT_VISION = {
  baseUrl: '',
  apiKey: '',
  model: '',
  enabled: false,
};

export function llmConfig() {
  return { ...DEFAULT_LLM, ...(getSetting('llm') || {}) };
}

export function visionConfig() {
  const v = { ...DEFAULT_VISION, ...(getSetting('vision') || {}) };
  const base = llmConfig();
  return {
    enabled: !!v.enabled,
    baseUrl: v.baseUrl || base.baseUrl,
    apiKey: v.apiKey || base.apiKey,
    model: v.model || base.model,
    inherited: !v.baseUrl && !v.model,
  };
}

export function llmConfigured() {
  const c = llmConfig();
  return Boolean(c.baseUrl && c.apiKey && c.model);
}

export function visionConfigured() {
  const v = visionConfig();
  return Boolean(v.enabled && v.baseUrl && v.apiKey && v.model);
}

/**
 * 调用任意 OpenAI 兼容的 /chat/completions。
 * messages: [{role, content}]，content 可为字符串或多模态数组。
 * profile: 'text' | 'vision'
 */
export async function chat(
  messages,
  { json = false, temperature, maxTokens, timeout = 120000, signal, profile = 'text' } = {}
) {
  const cfg = profile === 'vision' ? visionConfig() : llmConfig();
  if (!cfg.apiKey) throw new Error('尚未配置大模型 API Key，请到「系统设置」填写');

  const url = `${cfg.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const body = {
    model: cfg.model,
    messages,
    temperature: temperature ?? cfg.temperature ?? 0.2,
    max_tokens: maxTokens ?? cfg.maxTokens ?? 2048,
    stream: false,
  };
  if (json) body.response_format = { type: 'json_object' };

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeout);
  const onAbort = () => ac.abort();
  signal?.addEventListener('abort', onAbort);

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.apiKey}` },
      body: JSON.stringify(body),
      signal: ac.signal,
    });
    const raw = await res.text();
    if (!res.ok) throw new Error(`大模型返回 ${res.status}: ${raw.slice(0, 500)}`);
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      throw new Error(`大模型返回非 JSON: ${raw.slice(0, 300)}`);
    }
    const text = data.choices?.[0]?.message?.content ?? '';
    return { text, usage: data.usage || null, model: data.model || cfg.model };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

/** 容错解析模型输出的 JSON（去 ```json 包裹、截取首个 {} 或 []） */
export function parseJson(text) {
  let s = String(text || '').trim();
  s = s.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  try {
    return JSON.parse(s);
  } catch {
    /* 继续尝试截取 */
  }
  const start = s.search(/[{[]/);
  if (start < 0) throw new Error(`模型输出无法解析为 JSON：${s.slice(0, 200)}`);
  const open = s[start];
  const close = open === '{' ? '}' : ']';
  const end = s.lastIndexOf(close);
  if (end <= start) throw new Error(`模型输出无法解析为 JSON：${s.slice(0, 200)}`);
  return JSON.parse(s.slice(start, end + 1));
}

/** 连通性自检 */
export async function pingLlm() {
  const started = Date.now();
  const { text, model } = await chat(
    [
      { role: 'system', content: '你是连通性测试助手，只回复 pong。' },
      { role: 'user', content: 'ping' },
    ],
    { maxTokens: 16, timeout: 30000 }
  );
  return { ok: true, model, latencyMs: Date.now() - started, reply: text.trim().slice(0, 50) };
}
