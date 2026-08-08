import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../api.js';
import { Card, ErrorBar, Toast, StatusTag, Field, Confirm, EnvSelect, DeviceSelect } from '../components.jsx';

export default function Scenarios() {
  const nav = useNavigate();
  const [list, setList] = useState([]);
  const [envs, setEnvs] = useState([]);
  const [devices, setDevices] = useState([]);
  const [q, setQ] = useState('');
  const [kind, setKind] = useState('');
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [sel, setSel] = useState([]);
  const [confirm, setConfirm] = useState(null);
  const [creating, setCreating] = useState(null);
  const [runCfg, setRunCfg] = useState({ serial: '', strategy: 'serial', stopOnFail: true, confirmProd: false, name: '' });
  const [busy, setBusy] = useState(false);

  const load = () => {
    const p = new URLSearchParams();
    if (q) p.set('q', q);
    if (kind) p.set('kind', kind);
    api.get(`/scenarios?${p}`).then(setList).catch((e) => setError(e.message));
  };
  useEffect(() => { load(); }, [q, kind]);
  useEffect(() => {
    api.get('/envs').then(setEnvs).catch(() => {});
    api.get('/devices').then((d) => setDevices(d.devices || [])).catch(() => {});
  }, []);

  const envName = useMemo(() => Object.fromEntries(envs.map((e) => [e.id, e])), [envs]);
  const toggle = (id) => setSel(sel.includes(id) ? sel.filter((x) => x !== id) : [...sel, id]);
  const normals = list.filter((s) => s.kind === 'normal');

  const create = async () => {
    if (!creating.name.trim()) return setError('请填写场景名称');
    setBusy(true);
    try {
      const sc = await api.post('/scenarios', creating);
      nav(`/scenarios/${sc.id}`);
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  };

  const del = async (id) => {
    setConfirm(null);
    try { await api.del(`/scenarios/${id}`); setMsg('已删除'); setSel(sel.filter((x) => x !== id)); load(); }
    catch (e) { setError(e.message); }
  };

  const copy = async (id) => {
    try { await api.post(`/scenarios/${id}/copy`); setMsg('已复制'); load(); }
    catch (e) { setError(e.message); }
  };

  const runBatch = async () => {
    if (!sel.length) return setError('请先勾选要执行的场景');
    setBusy(true);
    try {
      const r = await api.post('/run/batch', {
        name: runCfg.name || `手动回归 ${new Date().toLocaleString('zh-CN')}`,
        scenarioIds: sel,
        serials: runCfg.serial ? [runCfg.serial] : [],
        strategy: runCfg.strategy,
        stopOnFail: runCfg.stopOnFail,
        confirmProd: runCfg.confirmProd,
      });
      nav(`/reports/${r.batchId}`);
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  };

  const prodSelected = sel.some((id) => {
    const sc = list.find((s) => s.id === id);
    return sc && envName[sc.env_id] && envName[sc.env_id].kind !== 'test';
  });

  return (
    <>
      <ErrorBar error={error} onClose={() => setError('')} />
      <Toast text={msg} onClose={() => setMsg('')} />

      <Card
        title="批量执行"
        sub={`已勾选 ${sel.length} 个场景。多设备时并行模式会按设备分道执行（同一台手机不能并发点击）`}
        right={
          <>
            <button className="btn" onClick={() => setSel(normals.map((s) => s.id))}>全选普通场景</button>
            <button className="btn" onClick={() => setSel([])}>清空</button>
            <button className="btn primary" disabled={busy || !sel.length} onClick={runBatch}>
              {busy ? '发起中…' : `执行 ${sel.length} 个场景`}
            </button>
          </>
        }
      >
        <div className="row">
          <Field label="批次名称">
            <input value={runCfg.name} onChange={(e) => setRunCfg({ ...runCfg, name: e.target.value })} placeholder="留空自动生成" />
          </Field>
          <Field label="执行设备">
            <DeviceSelect devices={devices} value={runCfg.serial} onChange={(v) => setRunCfg({ ...runCfg, serial: v })} />
          </Field>
          <Field label="执行策略">
            <select value={runCfg.strategy} onChange={(e) => setRunCfg({ ...runCfg, strategy: e.target.value })}>
              <option value="serial">串行（一个个跑）</option>
              <option value="parallel">并行（多设备分道）</option>
            </select>
          </Field>
        </div>
        <div className="row" style={{ marginTop: 10 }}>
          <label className="checkline">
            <input type="checkbox" checked={runCfg.stopOnFail} onChange={(e) => setRunCfg({ ...runCfg, stopOnFail: e.target.checked })} />
            场景内失败即停（定位问题更快）
          </label>
          {prodSelected && (
            <label className="checkline" style={{ color: 'var(--fail)' }}>
              <input type="checkbox" checked={runCfg.confirmProd} onChange={(e) => setRunCfg({ ...runCfg, confirmProd: e.target.checked })} />
              我确认要在非测试环境执行（AI 会真实点击下单/删除按钮）
            </label>
          )}
        </div>
      </Card>

      <Card
        title="场景列表"
        sub="公共场景（如登录）可被其他场景通过「引用」步骤复用，改一处全部生效"
        right={
          <>
            <button className="btn" onClick={() => setCreating({ name: '', kind: 'common', packageName: '', envId: null, keepLogin: true })}>
              新建公共场景
            </button>
            <button className="btn primary" onClick={() => setCreating({ name: '', kind: 'normal', packageName: '', envId: null, keepLogin: true })}>
              新建场景
            </button>
          </>
        }
      >
        <div className="row" style={{ marginBottom: 12 }}>
          <Field label="搜索"><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="场景名 / 模块 / 包名" /></Field>
          <Field label="类型">
            <select value={kind} onChange={(e) => setKind(e.target.value)}>
              <option value="">全部</option>
              <option value="normal">普通场景</option>
              <option value="common">公共场景</option>
            </select>
          </Field>
        </div>

        {!list.length ? (
          <div className="empty">
            还没有场景。可以「录制」一条、让 AI 生成，或者把你已有的用例<Link to="/case-gen" style={{ color: 'var(--brand)' }}>导入进来</Link>
          </div>
        ) : (
          <table>
            <thead>
              <tr>
                <th style={{ width: 34 }}></th>
                <th>场景</th><th>类型</th><th>环境</th><th>包名</th><th>步骤</th><th>最近结果</th><th>来源</th>
                <th style={{ width: 170 }}>操作</th>
              </tr>
            </thead>
            <tbody>
              {list.map((s) => (
                <tr key={s.id}>
                  <td>
                    <input
                      type="checkbox" style={{ width: 'auto' }}
                      checked={sel.includes(s.id)} onChange={() => toggle(s.id)}
                      disabled={s.kind === 'common'} title={s.kind === 'common' ? '公共场景通过引用执行，不单独批量跑' : ''}
                    />
                  </td>
                  <td>
                    <Link to={`/scenarios/${s.id}`} style={{ color: 'var(--brand)', fontWeight: 500 }}>{s.name}</Link>
                    {s.module && <div className="muted" style={{ fontSize: 12 }}>{s.module}</div>}
                  </td>
                  <td>{s.kind === 'common' ? <span className="tag">公共</span> : <span className="tag">普通</span>}</td>
                  <td>{s.env_id ? <StatusTag status={envName[s.env_id]?.kind || 'test'} /> : <span className="muted">-</span>}</td>
                  <td className="mono">{s.package_name || '-'}</td>
                  <td>
                    {s.step_count}
                    {s.pending_count ? <> <span className="tag warn">{s.pending_count} 待确认</span></> : null}
                  </td>
                  <td>{s.last_status ? <StatusTag status={s.last_status} /> : <span className="muted">未执行</span>}</td>
                  <td><StatusTag status={s.source} /></td>
                  <td>
                    <div className="row" style={{ gap: 6 }}>
                      <Link className="btn sm" to={`/record/${s.id}`}>录制</Link>
                      <button className="btn sm" onClick={() => copy(s.id)}>复制</button>
                      <button className="btn sm danger" onClick={() => setConfirm(s)}>删除</button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      {creating && (
        <Card title={creating.kind === 'common' ? '新建公共场景' : '新建场景'}>
          <div className="row">
            <Field label="场景名称">
              <input value={creating.name} onChange={(e) => setCreating({ ...creating, name: e.target.value })}
                placeholder={creating.kind === 'common' ? '如 公共-登录' : '如 首页-搜索商品'} />
            </Field>
            <Field label="所属模块">
              <input value={creating.module || ''} onChange={(e) => setCreating({ ...creating, module: e.target.value })} placeholder="如 交易" />
            </Field>
            <Field label="被测包名">
              <input className="mono" value={creating.packageName} onChange={(e) => setCreating({ ...creating, packageName: e.target.value })} placeholder="com.example.app" />
            </Field>
            <Field label="绑定环境">
              <EnvSelect envs={envs} value={creating.envId} onChange={(v) => setCreating({ ...creating, envId: v })} />
            </Field>
          </div>
          <div className="row" style={{ marginTop: 12, justifyContent: 'flex-end' }}>
            <button className="btn" onClick={() => setCreating(null)}>取消</button>
            <button className="btn primary" disabled={busy} onClick={create}>创建并去编辑</button>
          </div>
        </Card>
      )}

      <Confirm
        text={confirm ? `删除场景「${confirm.name}」？步骤会一起删除，引用它的场景会提示引用失效。` : ''}
        onOk={() => del(confirm.id)}
        onCancel={() => setConfirm(null)}
      />
    </>
  );
}
