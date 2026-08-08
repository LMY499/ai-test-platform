const BASE = '/api';

/**
 * 可选 API Token：默认回环部署不需要。若后端设了 API_TOKEN 并把服务对外暴露，
 * 同源 UI 通过 ?token=xxx 打开一次即记住（存 localStorage），后续请求与 SSE 自动带上。
 */
const TOKEN_KEY = 'pathfinder_api_token';
function readToken() {
  try {
    const url = new URL(window.location.href);
    const q = url.searchParams.get('token');
    if (q) {
      localStorage.setItem(TOKEN_KEY, q);
      url.searchParams.delete('token');
      window.history.replaceState({}, '', url); // 别把 token 留在地址栏
      return q;
    }
    return localStorage.getItem(TOKEN_KEY) || '';
  } catch {
    return '';
  }
}
const TOKEN = readToken();

async function request(method, path, body) {
  const headers = {};
  if (body) headers['Content-Type'] = 'application/json';
  if (TOKEN) headers.Authorization = `Bearer ${TOKEN}`;
  const res = await fetch(BASE + path, {
    method,
    headers: Object.keys(headers).length ? headers : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  let json;
  try {
    json = await res.json();
  } catch {
    throw new Error(`服务端返回异常 (${res.status})`);
  }
  if (!json.ok) throw new Error(json.error || '请求失败');
  return json.data;
}

export const api = {
  get: (p) => request('GET', p),
  post: (p, b) => request('POST', p, b),
  put: (p, b) => request('PUT', p, b),
  patch: (p, b) => request('PATCH', p, b),
  del: (p) => request('DELETE', p),
};

/** 订阅后端 SSE 事件流（EventSource 不能带头，token 走查询参数兜底） */
export function subscribe(onEvent) {
  const url = TOKEN ? `${BASE}/events?token=${encodeURIComponent(TOKEN)}` : `${BASE}/events`;
  const es = new EventSource(url);
  es.onmessage = (e) => {
    try {
      onEvent(JSON.parse(e.data));
    } catch {
      /* ignore */
    }
  };
  return () => es.close();
}
