import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../api.js';
import { Card, ErrorBar, Toast, Field, StatusTag, EnvSelect, DeviceSelect, Confirm } from '../components.jsx';

const BLANK = {
  name: '',
  packageName: '',
  envId: null,
  module: '',
  goal: '',
  acceptance: '',
  maxSteps: 24,
  keepLogin: true,
};

export default function Missions() {
  const nav = useNavigate();
  const [list, setList] = useState([]);
  const [envs, setEnvs] = useState([]);
  const [devices, setDevices] = useState([]);
  const [form, setForm] = useState(BLANK);
  const [open, setOpen] = useState(false);
  const [del, setDel] = useState(null);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [sel, setSel] = useState([]);
  const [runCfg, setRunCfg] = useState({ name: '', serial: '', strategy: 'serial', missionMode: 'auto' });

  const load = () => api.get('/missions').then(setList).catch((e) => setError(e.message));

  useEffect(() => {
    load();
    api.get('/envs').then(setEnvs).catch(() => {});
    api.get('/devices').then((d) => setDevices(d.devices || [])).catch(() => {});
  }, []);

  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const toggle = (id) => setSel(sel.includes(id) ? sel.filter((x) => x !== id) : [...sel, id]);

  const runBatch = async () => {
    if (!sel.length) return setError('请先勾选要执行的任务');
    setBusy(true);
    try {
      const r = await api.post('/run/batch', {
        name: runCfg.name || `任务回归 ${new Date().toLocaleString('zh-CN')}`,
        missionIds: sel,
        serials: runCfg.serial ? [runCfg.serial] : [],
        strategy: runCfg.strategy,
        missionMode: runCfg.missionMode,
      });
      nav(`/reports/${r.batchId}`);
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  };

  const create = async () => {
    if (!form.goal.trim()) { setError('请先写清测试目标：这次要把什么事做成'); return; }
    setBusy(true); setError('');
    try {
      const m = await api.post('/missions', { ...form, maxSteps: Number(form.maxSteps) });
      setMsg('任务已创建，进去点「执行」让 agent 自己找路');
      setForm(BLANK); setOpen(false); load();
      nav(`/missions/${m.id}`);
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  };

  const remove = async () => {
    try { await api.del(`/missions/${del.id}`); setMsg('已删除'); setDel(null); load(); }
    catch (e) { setError(e.message); }
  };

  return (
    <>
      <ErrorBar error={error} onClose={() => setError('')} />
      <Toast text={msg} onClose={() => setMsg('')} />
      <Confirm
        text={del ? `删除任务「${del.name}」？它跑通后固化的轨迹也会一起删除。` : ''}
        onOk={remove}
        onCancel={() => setDel(null)}
      />

      <div className="note" style={{ marginBottom: 16 }}>
        <b>任务 = 一句目标 + 几条验收标准，不用写步骤。</b>
        第一次执行由 agent 看着真实界面自己找路，每条验收标准都要被真实断言校验过才算通过；
        跑通后平台会把它实际走过的路固化成<b>轨迹</b>，下次复跑直接回放——快、稳、不烧 token。
        只有回放失败（界面改版了）才会重新唤起 agent 找路，找到后自动升一个轨迹版本。
      </div>

      {list.length > 0 && (
        <Card
          title="批量执行任务"
          sub={`已勾选 ${sel.length} 个任务。多设备并行时按设备分道，同一台手机内串行`}
          right={
            <>
              <button className="btn" onClick={() => setSel(list.map((m) => m.id))}>全选</button>
              <button className="btn" onClick={() => setSel([])}>清空</button>
              <button className="btn primary" disabled={busy || !sel.length} onClick={runBatch}>
                {busy ? '发起中…' : `执行 ${sel.length} 个任务`}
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
            <Field label="执行方式" hint="回归建议用「优先回放」，稳且不烧 token">
              <select value={runCfg.missionMode} onChange={(e) => setRunCfg({ ...runCfg, missionMode: e.target.value })}>
                <option value="auto">优先回放，失败降级 agent</option>
                <option value="replay">只回放（要确定性，不调大模型）</option>
                <option value="agent">强制 agent 重新找路</option>
              </select>
            </Field>
          </div>
        </Card>
      )}

      <Card
        title="测试任务"
        sub={`${list.length} 个任务 · 有轨迹的任务复跑不消耗大模型`}
        right={
          <>
            <button className="btn sm" onClick={load}>刷新</button>
            <button className="btn sm primary" onClick={() => setOpen((v) => !v)}>{open ? '收起' : '+ 新建任务'}</button>
          </>
        }
      >
        {open && (
          <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 14, marginBottom: 16 }}>
            <div className="row">
              <Field label="任务名称">
                <input value={form.name} onChange={(e) => set({ name: e.target.value })} placeholder="如：计算器加法正确" />
              </Field>
              <Field label="被测包名">
                <input className="mono" value={form.packageName} onChange={(e) => set({ packageName: e.target.value })} placeholder="com.example.app" />
              </Field>
              <Field label="环境">
                <EnvSelect envs={envs} value={form.envId} onChange={(v) => {
                  const e = envs.find((x) => x.id === v);
                  set({ envId: v, packageName: form.packageName || e?.package_name || '' });
                }} />
              </Field>
              <Field label="模块" hint="用于报告分组">
                <input value={form.module} onChange={(e) => set({ module: e.target.value })} placeholder="计算 / 会员中心" />
              </Field>
            </div>

            <div style={{ marginTop: 12 }}>
              <Field label="测试目标" hint="一句话说清要做成什么，别写点击步骤">
                <textarea
                  rows={2}
                  value={form.goal}
                  onChange={(e) => set({ goal: e.target.value })}
                  placeholder="在计算器里算出 3 + 4，确认结果正确"
                />
              </Field>
            </div>

            <div style={{ marginTop: 12 }}>
              <Field label="验收标准" hint="一行一条，每条都会被真实断言逐条校验">
                <textarea
                  rows={3}
                  value={form.acceptance}
                  onChange={(e) => set({ acceptance: e.target.value })}
                  placeholder={'结果区显示 7\n输入区显示 3+4\n页面没有报错弹窗'}
                />
              </Field>
            </div>

            <div className="row" style={{ marginTop: 12 }}>
              <Field label="步数上限" hint="agent 最多决策几轮，3-60">
                <input type="number" min="3" max="60" value={form.maxSteps} onChange={(e) => set({ maxSteps: e.target.value })} style={{ maxWidth: 110 }} />
              </Field>
              <label className="checkline" style={{ alignSelf: 'flex-end', paddingBottom: 8 }}>
                <input type="checkbox" checked={form.keepLogin} onChange={(e) => set({ keepLogin: e.target.checked })} />
                复用登录态（执行前不强杀 App）
              </label>
            </div>

            <div className="row" style={{ marginTop: 16 }}>
              <button className="btn primary" disabled={busy} onClick={create}>{busy ? '创建中…' : '创建任务'}</button>
              <button className="btn" onClick={() => { setForm(BLANK); setOpen(false); }}>取消</button>
            </div>
          </div>
        )}

        {!list.length ? (
          <div className="empty">还没有任务。点右上角「新建任务」，写一句目标就能跑。</div>
        ) : (
          <table>
            <thead>
              <tr>
                <th style={{ width: 34 }}></th>
                <th style={{ width: 50 }}>#</th>
                <th>任务 / 目标</th>
                <th style={{ width: 90 }}>验收</th>
                <th style={{ width: 130 }}>轨迹</th>
                <th style={{ width: 130 }}>上次执行</th>
                <th style={{ width: 130 }}>操作</th>
              </tr>
            </thead>
            <tbody>
              {list.map((m) => (
                <tr key={m.id}>
                  <td>
                    <input type="checkbox" style={{ width: 'auto' }} checked={sel.includes(m.id)} onChange={() => toggle(m.id)} />
                  </td>
                  <td className="mono">{m.id}</td>
                  <td>
                    <Link to={`/missions/${m.id}`} style={{ color: 'var(--brand)' }}>{m.name}</Link>
                    <div className="muted" style={{ fontSize: 12 }}>{m.goal}</div>
                    {m.module && <span className="tag" style={{ marginTop: 4 }}>{m.module}</span>}
                  </td>
                  <td>{m.acceptance.length ? `${m.acceptance.length} 条` : <span className="muted">未设置</span>}</td>
                  <td>
                    {m.trace_version
                      ? <><span className="tag ok">v{m.trace_version}</span> <span className="muted" style={{ fontSize: 12 }}>回放 {m.trace_hits || 0} 次</span></>
                      : <span className="muted">未探明</span>}
                  </td>
                  <td>
                    {m.last_status ? <StatusTag status={m.last_status} /> : <span className="muted">-</span>}
                    {m.last_mode && <div className="muted" style={{ fontSize: 12 }}>{m.last_mode === 'replay' ? '轨迹回放' : 'agent 找路'}</div>}
                  </td>
                  <td>
                    <div className="row" style={{ gap: 6 }}>
                      <Link className="btn sm" to={`/missions/${m.id}`}>打开</Link>
                      <button className="btn sm danger" onClick={() => setDel(m)}>删除</button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </>
  );
}
