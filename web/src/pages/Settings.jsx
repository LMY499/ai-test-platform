import React, { useEffect, useState } from 'react';
import { api } from '../api.js';
import { Card, ErrorBar, Toast, Field } from '../components.jsx';

const PRESETS = [
  { label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  { label: '通义千问', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' },
  { label: 'Kimi', baseUrl: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k' },
  { label: '智谱 GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-plus' },
  { label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  { label: '本地 vLLM/Ollama', baseUrl: 'http://localhost:11434/v1', model: 'qwen2.5:14b' },
];

const VISION_PRESETS = [
  { label: '通义 qwen-vl', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-vl-max' },
  { label: '智谱 GLM-4V', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4v-plus' },
  { label: '豆包视觉', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', model: 'doubao-vision-pro-32k' },
  { label: 'OpenAI gpt-4o', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o' },
];

export default function Settings() {
  const [llm, setLlm] = useState({ baseUrl: '', apiKey: '', model: '', temperature: 0.2, maxTokens: 4096 });
  const [vision, setVision] = useState({ enabled: false, baseUrl: '', apiKey: '', model: '' });
  const [pin, setPin] = useState('');
  const [allowShell, setAllowShell] = useState(false);
  const [shellEnvAllowed, setShellEnvAllowed] = useState(false);
  const [meta, setMeta] = useState(null);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState('');

  const load = () =>
    api.get('/settings').then((d) => {
      setMeta(d);
      setLlm({ baseUrl: d.llm.baseUrl, apiKey: '', model: d.llm.model, temperature: d.llm.temperature, maxTokens: d.llm.maxTokens });
      setVision({ enabled: !!d.vision.enabled, apiKey: '', baseUrl: d.vision.inherited ? '' : d.vision.baseUrl, model: d.vision.inherited ? '' : d.vision.model });
      setAllowShell(!!d.allowShell);
      setShellEnvAllowed(!!d.shellEnvAllowed);
    }).catch((e) => setError(e.message));

  useEffect(() => { load(); }, []);

  const act = async (key, fn, okMsg) => {
    setBusy(key); setError('');
    try { const r = await fn(); setMsg(typeof okMsg === 'function' ? okMsg(r) : okMsg); await load(); }
    catch (e) { setError(e.message); } finally { setBusy(''); }
  };

  return (
    <>
      <ErrorBar error={error} onClose={() => setError('')} />
      <Toast text={msg} onClose={() => setMsg('')} />

      <Card title="文本模型" sub="任何 OpenAI 兼容的 /chat/completions 都能用。用来生成用例、失败归因、探索决策。Key 只存在本机 SQLite">
        <div className="row" style={{ marginBottom: 14 }}>
          {PRESETS.map((p) => (
            <button key={p.label} className="btn sm" onClick={() => setLlm((f) => ({ ...f, baseUrl: p.baseUrl, model: p.model }))}>{p.label}</button>
          ))}
        </div>
        <div className="row">
          <Field label="Base URL" hint="要带 /v1">
            <input value={llm.baseUrl} onChange={(e) => setLlm({ ...llm, baseUrl: e.target.value })} placeholder="https://api.deepseek.com/v1" />
          </Field>
          <Field label="模型名">
            <input value={llm.model} onChange={(e) => setLlm({ ...llm, model: e.target.value })} placeholder="deepseek-chat" />
          </Field>
          <Field label={meta?.hasApiKey ? `API Key（已配置 ${meta.llm.apiKey}）` : 'API Key'}>
            <input type="password" value={llm.apiKey} onChange={(e) => setLlm({ ...llm, apiKey: e.target.value })}
              placeholder={meta?.hasApiKey ? '留空则保持不变' : 'sk-...'} />
          </Field>
          <Field label="temperature">
            <input type="number" step="0.1" min="0" max="2" value={llm.temperature} onChange={(e) => setLlm({ ...llm, temperature: e.target.value })} style={{ maxWidth: 110 }} />
          </Field>
          <Field label="max tokens">
            <input type="number" min="256" max="32000" value={llm.maxTokens} onChange={(e) => setLlm({ ...llm, maxTokens: e.target.value })} style={{ maxWidth: 120 }} />
          </Field>
        </div>
        <div className="row" style={{ marginTop: 16 }}>
          <button className="btn primary" disabled={busy === 'llm'} onClick={() => act('llm', () => api.put('/settings/llm', llm), '已保存')}>
            {busy === 'llm' ? '保存中…' : '保存配置'}
          </button>
          <button className="btn" disabled={busy === 'test' || !meta?.hasApiKey}
            onClick={() => act('test', () => api.post('/settings/llm/test'), (r) => `连通正常 · 模型 ${r.model} · 延迟 ${r.latencyMs}ms · 回复「${r.reply}」`)}>
            {busy === 'test' ? '测试中…' : '测试连通性'}
          </button>
        </div>
      </Card>

      <Card
        title="视觉模型"
        sub="用于「视觉验收」断言和失败截图判读——文本断言查不出的空白页、布局错乱、图表没渲染，只有视觉模型能看出来"
        right={meta?.visionReady ? <span className="tag ok">已就绪</span> : <span className="tag">未启用</span>}
      >
        <label className="checkline" style={{ marginBottom: 12 }}>
          <input type="checkbox" checked={vision.enabled} onChange={(e) => setVision({ ...vision, enabled: e.target.checked })} />
          启用视觉能力
        </label>
        <div className="row" style={{ marginBottom: 14 }}>
          {VISION_PRESETS.map((p) => (
            <button key={p.label} className="btn sm" onClick={() => setVision((f) => ({ ...f, baseUrl: p.baseUrl, model: p.model }))}>{p.label}</button>
          ))}
        </div>
        <div className="row">
          <Field label="Base URL" hint="留空复用文本模型">
            <input value={vision.baseUrl} onChange={(e) => setVision({ ...vision, baseUrl: e.target.value })} placeholder={llm.baseUrl} />
          </Field>
          <Field label="模型名" hint="必须支持图片输入">
            <input value={vision.model} onChange={(e) => setVision({ ...vision, model: e.target.value })} placeholder="qwen-vl-max" />
          </Field>
          <Field label="API Key" hint="留空复用文本模型的 Key">
            <input type="password" value={vision.apiKey} onChange={(e) => setVision({ ...vision, apiKey: e.target.value })} placeholder="留空则复用" />
          </Field>
        </div>
        <div className="note" style={{ marginTop: 12 }}>
          视觉验收<b>只在模型足够确定时才判失败</b>（默认置信度阈值 0.7），达不到阈值就把疑点写进报告，
          避免模型幻觉把好用例判成 bug。文本模型不支持图片的话，这里一定要单独配一个视觉模型。
        </div>
        <div className="row" style={{ marginTop: 16 }}>
          <button className="btn primary" disabled={busy === 'vision'} onClick={() => act('vision', () => api.put('/settings/vision', vision), (r) => (r.ready ? '已保存，视觉能力可用' : '已保存，但配置还不完整'))}>
            {busy === 'vision' ? '保存中…' : '保存视觉配置'}
          </button>
        </div>
      </Card>

      <Card title="执行环境" sub="真机执行依赖本机 adb">
        <table>
          <tbody>
            <tr>
              <th style={{ width: 160 }}>adb 命令</th>
              <td>
                {meta == null ? '检测中…' : meta.adbAvailable ? <span className="tag ok">可用</span> : <span className="tag fail">未找到</span>}
                {meta && !meta.adbAvailable && (
                  <div className="muted" style={{ marginTop: 6 }}>
                    请安装 Android Platform Tools（macOS: <code className="mono">brew install android-platform-tools</code>），或用环境变量 <code className="mono">ADB_PATH</code> 指向 adb。
                  </div>
                )}
              </td>
            </tr>
            <tr>
              <th>锁屏 PIN</th>
              <td>
                <div className="row" style={{ maxWidth: 420, marginBottom: 6 }}>
                  <input type="password" value={pin} onChange={(e) => setPin(e.target.value)}
                    placeholder={meta?.devicePin ? '已配置，留空则不变' : '数字 PIN，如 123456'} />
                  <button className="btn" disabled={busy === 'pin'}
                    onClick={() => act('pin', async () => { await api.put('/settings/device', { devicePin: pin }); setPin(''); }, '已保存，执行前会自动亮屏解锁')}>
                    保存
                  </button>
                </div>
                <div className="muted">
                  执行前平台会自动亮屏并上滑解锁；有数字密码就填这里。图案锁和指纹无法通过 adb 解开，建议测试机关掉锁屏。
                </div>
              </td>
            </tr>
            <tr>
              <th>Shell 步骤</th>
              <td>
                <label className="checkline" style={{ marginBottom: 6, opacity: shellEnvAllowed ? 1 : 0.5 }}>
                  <input type="checkbox" checked={allowShell} disabled={!shellEnvAllowed}
                    onChange={(e) => { setAllowShell(e.target.checked); act('shell', () => api.put('/settings/device', { allowShell: e.target.checked }), '已保存'); }} />
                  允许步骤直接执行 adb shell 命令
                </label>
                <div className="muted">
                  打开后场景里可以放任意 shell 命令（清缓存、mock 数据等）。权限很大，只在你完全清楚命令内容时开启，默认关闭。
                  {!shellEnvAllowed && (
                    <div style={{ marginTop: 4, color: 'var(--warn, #b26b00)' }}>
                      当前进程未启用该能力：需在后端启动环境设置 <code>ALLOW_SHELL=1</code> 后此开关才生效（双保险，防公开部署误开）。
                    </div>
                  )}
                </div>
              </td>
            </tr>
            <tr>
              <th>中文输入</th>
              <td className="muted">
                adb 原生只能输入 ASCII。要输入中文，请在手机上安装 ADBKeyboard 并设为默认输入法，平台会自动走广播输入。
              </td>
            </tr>
            <tr>
              <th>生产环境保护</th>
              <td className="muted">
                环境标记为「预发 / 生产」时，批量执行、智能测试都会被拦住，必须在页面上显式勾选确认才放行——AI 会真的点下单和删除按钮。
              </td>
            </tr>
            <tr>
              <th>数据存储</th>
              <td className="muted mono">ai-test-platform/data/platform.db 与 data/screenshots/</td>
            </tr>
          </tbody>
        </table>
      </Card>
    </>
  );
}
