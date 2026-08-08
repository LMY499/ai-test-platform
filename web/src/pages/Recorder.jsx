import React, { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../api.js';
import { Card, ErrorBar, Toast, Field, DeviceSelect, StatusTag, selectorText, ACTION_LABEL } from '../components.jsx';

const MODES = [
  ['tap', '点击', '在图上点控件 → 真机点击 → 自动生成步骤'],
  ['long_press', '长按', '同上，动作为长按'],
  ['input', '输入', '点输入框，先填好下面的内容'],
  ['inspect', '检查元素', '只看控件信息和推荐选择器，不操作真机'],
  ['point', '坐标兜底', '抓不到控件的图片按钮，按相对坐标点击'],
];

export default function Recorder() {
  const { scenarioId } = useParams();
  const [sc, setSc] = useState(null);
  const [devices, setDevices] = useState([]);
  const [serial, setSerial] = useState('');
  const [frame, setFrame] = useState(null);
  const [mode, setMode] = useState('tap');
  const [inputValue, setInputValue] = useState('');
  const [hover, setHover] = useState(null);
  const [inspected, setInspected] = useState(null);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [showBoxes, setShowBoxes] = useState(true);
  const [autoRefresh, setAutoRefresh] = useState(false);
  const imgRef = useRef(null);

  const loadSc = () => api.get(`/scenarios/${scenarioId}`).then(setSc).catch((e) => setError(e.message));
  useEffect(() => { loadSc(); }, [scenarioId]);
  useEffect(() => {
    api.get('/devices').then((d) => {
      setDevices(d.devices || []);
      const first = (d.devices || []).find((x) => x.state === 'device');
      if (first) setSerial((s) => s || first.serial);
    }).catch((e) => setError(e.message));
  }, []);

  const grab = async (sil = false) => {
    if (!serial) return;
    if (!sil) setBusy(true);
    try {
      setFrame(await api.get(`/mirror/${serial}`));
    } catch (e) { if (!sil) setError(e.message); } finally { if (!sil) setBusy(false); }
  };
  useEffect(() => { if (serial) grab(); }, [serial]);
  useEffect(() => {
    if (!autoRefresh || !serial) return undefined;
    const t = setInterval(() => grab(true), 3000);
    return () => clearInterval(t);
  }, [autoRefresh, serial]);

  /** 把图上的点击换算成设备真实坐标 */
  const toDevice = (e) => {
    const r = imgRef.current.getBoundingClientRect();
    return {
      x: ((e.clientX - r.left) / r.width) * frame.width,
      y: ((e.clientY - r.top) / r.height) * frame.height,
    };
  };

  const onImgMove = (e) => {
    if (!frame || !showBoxes) return;
    const { x, y } = toDevice(e);
    const inside = frame.elements.filter((el) => x >= el.bounds.x1 && x <= el.bounds.x2 && y >= el.bounds.y1 && y <= el.bounds.y2);
    if (!inside.length) return setHover(null);
    const pool = inside.filter((el) => el.clickable || el.editable);
    const arr = (pool.length ? pool : inside).slice().sort((a, b) => a.bounds.w * a.bounds.h - b.bounds.w * b.bounds.h);
    setHover(arr[0]);
  };

  const onImgClick = async (e) => {
    if (!frame || busy) return;
    const { x, y } = toDevice(e);
    setBusy(true);
    setInspected(null);
    try {
      if (mode === 'inspect') {
        setInspected(await api.post(`/mirror/${serial}/inspect`, { x, y }));
      } else if (mode === 'point') {
        const r = await api.post(`/record/${scenarioId}/point`, { serial, x, y });
        setMsg(`已录制坐标步骤：${r.step.name}`);
        loadSc(); grab(true);
      } else {
        if (mode === 'input' && !inputValue) throw new Error('请先在下面填写要输入的内容');
        const r = await api.post(`/record/${scenarioId}/pick`, { serial, x, y, action: mode, value: inputValue });
        setMsg(`已录制第 ${r.step.idx} 步：${r.step.name}`);
        setInspected({ hit: r.hit, selector: r.step.selector });
        loadSc(); grab(true);
      }
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  };

  const raw = async (action, options = {}, value = '', name = '') => {
    setBusy(true);
    try {
      const r = await api.post(`/record/${scenarioId}/raw`, { serial, action, options, value, name });
      setMsg(`已录制：${r.step.name || ACTION_LABEL[action] || action}`);
      loadSc(); grab(true);
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  };

  const scale = frame ? 360 / frame.width : 1;

  return (
    <>
      <ErrorBar error={error} onClose={() => setError('')} />
      <Toast text={msg} onClose={() => setMsg('')} />

      <div className="note" style={{ marginBottom: 16 }}>
        <b>录制是最可靠的用例来源</b>：你在截图上点的每一下，后端都会在控件树里找到对应控件、生成
        <code className="mono"> resource-id / 文本 / 描述 </code>主备选择器，再在真机上真实执行一次。
        步骤里存的是控件特征而不是像素坐标，AI 只在定位失败时兜底自愈。
      </div>

      <div className="grid" style={{ gridTemplateColumns: 'minmax(360px, 400px) 1fr', alignItems: 'start' }}>
        <Card
          title="投屏"
          sub={frame ? `${frame.width}×${frame.height} · ${frame.focus?.packageName || ''}` : '选择设备后抓取画面'}
          right={<button className="btn sm" disabled={busy || !serial} onClick={() => grab()}>刷新</button>}
        >
          <div className="row" style={{ marginBottom: 10 }}>
            <Field label="设备"><DeviceSelect devices={devices} value={serial} onChange={setSerial} allowEmpty={false} /></Field>
          </div>
          <div className="row" style={{ marginBottom: 10 }}>
            <label className="checkline">
              <input type="checkbox" checked={showBoxes} onChange={(e) => setShowBoxes(e.target.checked)} />显示控件热区
            </label>
            <label className="checkline">
              <input type="checkbox" checked={autoRefresh} onChange={(e) => setAutoRefresh(e.target.checked)} />每 3 秒自动刷新
            </label>
          </div>

          {!frame ? (
            <div className="empty">{serial ? '点「刷新」抓取画面' : '没有在线设备，先用 adb 连上手机'}</div>
          ) : (
            <div className="mirror" style={{ width: 360, height: frame.height * scale }}>
              <img ref={imgRef} src={frame.screenshot} alt="mirror" onClick={onImgClick} onMouseMove={onImgMove} onMouseLeave={() => setHover(null)} />
              {showBoxes && hover && (
                <div
                  className="hot"
                  style={{
                    left: hover.bounds.x1 * scale, top: hover.bounds.y1 * scale,
                    width: hover.bounds.w * scale, height: hover.bounds.h * scale,
                  }}
                />
              )}
              {busy && <div className="mirror-busy">执行中…</div>}
            </div>
          )}
          {hover && (
            <div className="mono" style={{ fontSize: 12, marginTop: 8, color: 'var(--muted)' }}>
              {[hover.text && `text=${hover.text}`, hover.resId && `id=${hover.resId}`, hover.desc && `desc=${hover.desc}`, hover.cls]
                .filter(Boolean).join('  ')}
            </div>
          )}
        </Card>

        <div>
          <Card title="录制模式" sub={MODES.find((m) => m[0] === mode)?.[2]}>
            <div className="row" style={{ marginBottom: 12 }}>
              {MODES.map(([v, l]) => (
                <button key={v} className={`btn sm ${mode === v ? 'primary' : ''}`} onClick={() => setMode(v)}>{l}</button>
              ))}
            </div>
            {mode === 'input' && (
              <Field label="要输入的内容" hint="可用 ${username} ${password} 等变量">
                <input value={inputValue} onChange={(e) => setInputValue(e.target.value)} placeholder="${username}" />
              </Field>
            )}
            <div className="sub" style={{ margin: '14px 0 8px' }}>无控件动作</div>
            <div className="row">
              <button className="btn sm" disabled={busy} onClick={() => raw('swipe', { direction: 'up' }, '', '向上滑动')}>滑动 ↑</button>
              <button className="btn sm" disabled={busy} onClick={() => raw('swipe', { direction: 'down' }, '', '向下滑动')}>滑动 ↓</button>
              <button className="btn sm" disabled={busy} onClick={() => raw('swipe', { direction: 'left' }, '', '向左滑动')}>滑动 ←</button>
              <button className="btn sm" disabled={busy} onClick={() => raw('swipe', { direction: 'right' }, '', '向右滑动')}>滑动 →</button>
              <button className="btn sm" disabled={busy} onClick={() => raw('key', {}, 'back', '返回')}>返回键</button>
              <button className="btn sm" disabled={busy} onClick={() => raw('key', {}, 'enter', '回车')}>回车</button>
              <button className="btn sm" disabled={busy} onClick={() => raw('wait', { seconds: 2 }, '', '等待 2s')}>等待 2s</button>
            </div>
          </Card>

          {inspected && (
            <Card title="控件信息" sub={inspected.message || '推荐选择器已按稳定性排序'}>
              {!inspected.hit ? (
                <div className="empty">{inspected.message || '该位置没有可识别控件'}</div>
              ) : (
                <>
                  <table>
                    <tbody>
                      <tr><th style={{ width: 110 }}>文本</th><td className="mono">{inspected.hit.text || '-'}</td></tr>
                      <tr><th>resource-id</th><td className="mono">{inspected.hit.resId || '-'}</td></tr>
                      <tr><th>content-desc</th><td className="mono">{inspected.hit.desc || '-'}</td></tr>
                      <tr><th>类型</th><td className="mono">{inspected.hit.cls}</td></tr>
                      <tr><th>可点击 / 可输入</th><td>{inspected.hit.clickable ? '是' : '否'} / {inspected.hit.editable ? '是' : '否'}</td></tr>
                      <tr><th>推荐主选择器</th><td className="mono">{selectorText(inspected.selector)}</td></tr>
                      {inspected.uniqueness && (
                        <tr>
                          <th>唯一性</th>
                          <td>
                            当前页命中 {inspected.uniqueness.count} 个
                            {inspected.uniqueness.unique
                              ? <span className="tag ok" style={{ marginLeft: 6 }}>唯一，稳定</span>
                              : <span className="tag warn" style={{ marginLeft: 6 }}>不唯一，建议配合备选选择器</span>}
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                  {inspected.selector?.fallbacks?.length ? (
                    <div className="mono" style={{ marginTop: 10, fontSize: 12, color: 'var(--muted)' }}>
                      备选：{inspected.selector.fallbacks.map((f) => `${f.by}=${f.value}`).join('  /  ')}
                    </div>
                  ) : null}
                </>
              )}
            </Card>
          )}

          <Card
            title={sc ? `已录制步骤 · ${sc.name}` : '已录制步骤'}
            sub={`${sc?.steps?.length || 0} 步`}
            right={<Link className="btn sm" to={`/scenarios/${scenarioId}`}>去编辑器细调</Link>}
          >
            {!sc?.steps?.length ? (
              <div className="empty">还没有步骤，在左边截图上点一下就会自动录制</div>
            ) : (
              <table>
                <thead><tr><th style={{ width: 40 }}>#</th><th>步骤</th><th>动作</th><th>选择器</th><th style={{ width: 70 }}>状态</th></tr></thead>
                <tbody>
                  {sc.steps.map((s) => (
                    <tr key={s.id}>
                      <td>{s.idx}</td>
                      <td>{s.name}</td>
                      <td>{ACTION_LABEL[s.action] || s.action}</td>
                      <td className="mono" style={{ fontSize: 12 }}>{selectorText(s.selector) || '-'}</td>
                      <td>{s.state === 'pending_confirm' ? <StatusTag status="pending_confirm" /> : '-'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>
        </div>
      </div>
    </>
  );
}
