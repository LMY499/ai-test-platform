import React, { useEffect, useState } from 'react';
import { api } from '../api.js';
import { Card, ErrorBar, Shot } from '../components.jsx';

export default function Devices() {
  const [state, setState] = useState(null);
  const [error, setError] = useState('');
  const [sel, setSel] = useState('');
  const [pkgs, setPkgs] = useState(null);
  const [q, setQ] = useState('');
  const [shot, setShot] = useState('');
  const [ui, setUi] = useState(null);
  const [busy, setBusy] = useState('');

  const load = () => api.get('/devices').then(setState).catch((e) => setError(e.message));
  useEffect(() => { load(); }, []);

  const online = (state?.devices || []).filter((d) => d.state === 'device');
  useEffect(() => { if (!sel && online.length) setSel(online[0].serial); }, [state]);

  const act = async (kind) => {
    if (!sel) return setError('请先选择设备');
    setBusy(kind); setError('');
    try {
      if (kind === 'pkgs') setPkgs(await api.get(`/devices/${sel}/packages?q=${encodeURIComponent(q)}`));
      if (kind === 'shot') setShot((await api.get(`/devices/${sel}/screenshot`)).url + `?t=${Date.now()}`);
      if (kind === 'ui') setUi(await api.get(`/devices/${sel}/ui`));
      if (kind === 'unlock') {
        const r = await api.post(`/devices/${sel}/unlock`);
        setShot((await api.get(`/devices/${sel}/screenshot`)).url + `?t=${Date.now()}`);
        setError('');
        load();
        if (r.action === 'none') setUi(null);
      }
    } catch (e) { setError(e.message); } finally { setBusy(''); }
  };

  return (
    <>
      <ErrorBar error={error} onClose={() => setError('')} />

      <Card
        title="已连接设备"
        sub="通过本机 adb 发现，支持 USB 真机与模拟器"
        right={<button className="btn sm" onClick={load}>刷新</button>}
      >
        {state == null ? (
          <div className="empty">检测中…</div>
        ) : !state.adbAvailable ? (
          <div className="err">未找到 adb 命令，请先安装 Android Platform Tools</div>
        ) : !state.devices.length ? (
          <div className="empty">没有检测到设备。请用 USB 连接手机，打开「开发者选项 → USB 调试」，并在手机上允许调试授权。</div>
        ) : (
          <table>
            <thead>
              <tr><th style={{ width: 40 }}></th><th>序列号</th><th>型号</th><th>系统</th><th>分辨率</th><th>当前前台</th><th>状态</th></tr>
            </thead>
            <tbody>
              {state.devices.map((d) => (
                <tr key={d.serial}>
                  <td>
                    <input type="radio" checked={sel === d.serial} onChange={() => setSel(d.serial)} disabled={d.state !== 'device'} />
                  </td>
                  <td className="mono">{d.serial}</td>
                  <td>{d.brand ? `${d.brand} ${d.model}` : d.model || '-'}</td>
                  <td>{d.release ? `Android ${d.release} (SDK ${d.sdk})` : '-'}</td>
                  <td>{d.width ? `${d.width}×${d.height}` : '-'}</td>
                  <td className="mono" style={{ maxWidth: 240, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {d.focus?.packageName || '-'}
                  </td>
                  <td>{d.state === 'device' ? <span className="tag ok">在线</span> : <span className="tag warn">{d.state}</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      <div className="grid c2">
        <Card title="应用包名查询" sub="给 AI 用例生成用的目标包名从这里拿">
          <div className="row" style={{ marginBottom: 12 }}>
            <input placeholder="按关键字过滤，如 taobao" value={q} onChange={(e) => setQ(e.target.value)} />
            <button className="btn primary" onClick={() => act('pkgs')} disabled={busy === 'pkgs' || !sel}>
              {busy === 'pkgs' ? '查询中…' : '查询'}
            </button>
          </div>
          {pkgs == null ? (
            <div className="empty">点击查询列出设备上的第三方应用</div>
          ) : (
            <div style={{ maxHeight: 280, overflow: 'auto' }}>
              {!pkgs.length && <div className="empty">没有匹配的包</div>}
              {pkgs.map((p) => (
                <div key={p} className="mono" style={{ padding: '5px 0', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                  <span>{p}</span>
                  <button className="btn sm" onClick={() => navigator.clipboard?.writeText(p)}>复制</button>
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card
          title="实时画面 / 控件树"
          sub="确认 adb 链路正常，也能看到 AI 实际能读到什么"
          right={
            <>
              <button className="btn sm" onClick={() => act('unlock')} disabled={busy === 'unlock' || !sel}>亮屏解锁</button>
              <button className="btn sm" onClick={() => act('shot')} disabled={busy === 'shot' || !sel}>截图</button>
              <button className="btn sm" onClick={() => act('ui')} disabled={busy === 'ui' || !sel}>抓控件</button>
            </>
          }
        >
          <div className="row" style={{ alignItems: 'flex-start' }}>
            {shot ? (
              <div style={{ flex: '0 0 150px' }}>
                <img
                  src={shot}
                  alt="screen"
                  style={{ width: 150, borderRadius: 8, border: '1px solid var(--border)' }}
                />
              </div>
            ) : null}
            <div style={{ flex: 1, minWidth: 220 }}>
              {ui == null ? (
                <div className="empty">尚未抓取控件</div>
              ) : (
                <>
                  <div className="muted" style={{ marginBottom: 8 }}>
                    当前 {ui.focus.packageName || '未知'} · 共 {ui.count} 个可用控件
                  </div>
                  <div className="log">
                    {ui.elements.slice(0, 60).map((e) => (
                      <div key={e.ref}>
                        <span className="l-info">#{e.ref}</span> {`<${e.cls}>`} "{e.text || e.desc || e.resId}"
                        {e.clickable ? <span className="l-ok"> [clickable]</span> : null}
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>
          </div>
        </Card>
      </div>
    </>
  );
}
