import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';
import { Card, ErrorBar, Toast, Field, StatusTag, DeviceSelect, EnvSelect, Shot } from '../components.jsx';

const PHASES = [
  ['login', '启动 / 登录'],
  ['explore', '自主探索页面'],
  ['plan', '归纳测试点、规划旅程'],
  ['generate', '并发生成可执行场景'],
  ['done', '完成'],
];
const SEV = { high: ['fail', '高'], medium: ['warn', '中'], low: ['', '低'] };

export default function Smart() {
  const [list, setList] = useState([]);
  const [cur, setCur] = useState(null);
  const [devices, setDevices] = useState([]);
  const [envs, setEnvs] = useState([]);
  const [form, setForm] = useState({ name: '', packageName: '', envId: null, serial: '', intent: '', concurrency: 2, confirmProd: false });
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  const loadList = () => api.get('/smart').then(setList).catch((e) => setError(e.message));

  useEffect(() => {
    loadList();
    api.get('/devices').then((d) => {
      const online = (d.devices || []).filter((x) => x.state === 'device');
      setDevices(online);
      if (online.length) setForm((f) => ({ ...f, serial: f.serial || online[0].serial }));
    }).catch(() => {});
    api.get('/envs').then(setEnvs).catch(() => {});
  }, []);

  // 有正在跑的智能测试就轮询，跑完自动停
  useEffect(() => {
    if (!cur?.id) return undefined;
    const t = setInterval(async () => {
      try {
        const d = await api.get(`/smart/${cur.id}`);
        setCur(d);
        if (!d.running) { loadList(); clearInterval(t); }
      } catch { /* ignore */ }
    }, 3000);
    return () => clearInterval(t);
  }, [cur?.id, cur?.running]);

  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const env = envs.find((e) => e.id === form.envId);

  const start = async () => {
    setBusy(true); setError('');
    try {
      const r = await api.post('/smart', { ...form, concurrency: Number(form.concurrency) });
      setMsg('智能测试已启动，下面实时显示进度');
      setCur(await api.get(`/smart/${r.smartRunId}`));
      loadList();
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  };

  const openRun = async (id) => {
    try { setCur(await api.get(`/smart/${id}`)); } catch (e) { setError(e.message); }
  };

  const cancel = async () => {
    try { await api.post(`/smart/${cur.id}/cancel`); setMsg('已请求取消'); } catch (e) { setError(e.message); }
  };

  return (
    <>
      <ErrorBar error={error} onClose={() => setError('')} />
      <Toast text={msg} onClose={() => setMsg('')} />

      <div className="note" style={{ marginBottom: 16 }}>
        <b>智能测试 = 让 AI 自己摸清这个 App</b>：它会启动 App、逐页探索、记下每页能测什么，
        再把这些归纳成「用户旅程 + 测试点」，最后并发生成可执行场景落到场景库里。
        探索过程中发现的异常（点了没反应、空数据、报错）会单独列出来。
        <b>生成的场景仍需人工过一遍</b>——这一步是帮你把 0 变成 1，不是替你保证质量。
      </div>

      <Card title="发起智能测试" sub="只需要包名 + 一句测试意图；建议 App 先手动登录好，勾了「复用登录态」平台不会强杀">
        <div className="row">
          <Field label="任务名称" hint="留空自动命名">
            <input value={form.name} onChange={(e) => set({ name: e.target.value })} placeholder="如：会员中心智能巡检" />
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
          <Field label="设备">
            <DeviceSelect devices={devices} value={form.serial} onChange={(v) => set({ serial: v })} />
          </Field>
        </div>
        <div className="row" style={{ marginTop: 12 }}>
          <Field label="测试意图" hint="写清关注哪些模块，探索会更聚焦">
            <input value={form.intent} onChange={(e) => set({ intent: e.target.value })} placeholder="重点覆盖首页、搜索、我的页面，关注列表加载和空数据" />
          </Field>
          <Field label="生成并发" hint="1-4">
            <input type="number" min="1" max="4" value={form.concurrency} onChange={(e) => set({ concurrency: e.target.value })} style={{ maxWidth: 100 }} />
          </Field>
        </div>
        {env && env.kind !== 'test' && (
          <label className="checkline" style={{ marginTop: 12, color: 'var(--fail)' }}>
            <input type="checkbox" checked={form.confirmProd} onChange={(e) => set({ confirmProd: e.target.checked })} />
            我确认在{env.kind === 'prod' ? '生产' : '预发'}环境上让 AI 自主点击（AI 会真实点按钮，风险自负）
          </label>
        )}
        <div className="row" style={{ marginTop: 16 }}>
          <button className="btn primary" disabled={busy} onClick={start}>{busy ? '启动中…' : '开始智能测试'}</button>
          <span className="muted" style={{ alignSelf: 'center', fontSize: 13 }}>探索 + 规划 + 生成，通常 2~6 分钟</span>
        </div>
      </Card>

      {cur && (
        <>
          <Card
            title={`进度 · ${cur.name}`}
            sub={`包名 ${cur.package_name} · 设备 ${cur.serial}`}
            right={cur.running
              ? <button className="btn sm danger" onClick={cancel}>取消</button>
              : <StatusTag status={cur.status} />}
          >
            <div className="row">
              {PHASES.map(([p, label]) => {
                const order = PHASES.findIndex((x) => x[0] === cur.phase);
                const i = PHASES.findIndex((x) => x[0] === p);
                const cls = i < order ? 'ok' : i === order ? 'run' : '';
                return <span key={p} className={`tag ${cls}`}>{i < order ? '✓ ' : ''}{label}</span>;
              })}
            </div>
            {cur.error && <div className="err" style={{ marginTop: 12 }}>{cur.error}</div>}
          </Card>

          {!!cur.findings?.length && (
            <Card title={`探索中发现的疑点 · ${cur.findings.length} 条`} sub="AI 边走边记的异常，不等于确认缺陷，需人工复核">
              <table>
                <thead><tr><th style={{ width: 60 }}>级别</th><th style={{ width: 150 }}>页面</th><th>现象</th></tr></thead>
                <tbody>
                  {cur.findings.map((f, i) => {
                    const [cls, label] = SEV[f.severity] || ['', f.severity || '-'];
                    return (
                      <tr key={i}>
                        <td><span className={`tag ${cls}`}>{label}</span></td>
                        <td className="muted">{f.page || '-'}</td>
                        <td>{f.desc}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </Card>
          )}

          {!!cur.journeys?.length && (
            <Card title={`旅程与测试点 · ${cur.journeys.length} 条`} sub="每条旅程生成一个可执行场景，测试点写进场景说明">
              <table>
                <thead><tr><th>旅程</th><th style={{ width: 120 }}>模块</th><th>测试点</th><th style={{ width: 80 }}>状态</th><th style={{ width: 110 }}>场景</th></tr></thead>
                <tbody>
                  {cur.journeys.map((j) => (
                    <tr key={j.id}>
                      <td>{j.name}</td>
                      <td className="muted">{j.module || '-'}</td>
                      <td className="muted">{(j.test_points || []).join('；') || '-'}</td>
                      <td>
                        <StatusTag status={j.status} />
                        {j.message && <div className="muted" style={{ fontSize: 12 }}>{j.message}</div>}
                      </td>
                      <td>
                        {j.scenario_id
                          ? <Link className="btn sm" to={`/scenarios/${j.scenario_id}`}>{j.step_count} 步 · 打开</Link>
                          : <span className="muted">-</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          )}

          {!!cur.explored?.length && (
            <Card title={`探索到的页面 · ${cur.explored.length} 个`} sub="每页的可测点是规划旅程的依据">
              <div className="grid c2">
                {cur.explored.map((p, i) => (
                  <div key={i} className="row" style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 12, gap: 12 }}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <b style={{ fontSize: 13 }}>{p.name}</b>
                      <div className="muted mono" style={{ fontSize: 11 }}>{p.activity}</div>
                      <ul className="muted" style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 13 }}>
                        {(p.observations || []).map((o, k) => <li key={k}>{o}</li>)}
                      </ul>
                    </div>
                    <div className="steps" style={{ flex: '0 0 auto' }}><Shot url={p.screenshot} alt={p.name} /></div>
                  </div>
                ))}
              </div>
            </Card>
          )}
        </>
      )}

      <Card title="历史智能测试" right={<button className="btn sm" onClick={loadList}>刷新</button>}>
        {!list.length ? (
          <div className="empty">还没有记录</div>
        ) : (
          <table>
            <thead>
              <tr>
                <th style={{ width: 50 }}>#</th><th>名称</th><th style={{ width: 150 }}>包名</th>
                <th style={{ width: 80 }}>旅程</th><th style={{ width: 80 }}>已生成</th>
                <th style={{ width: 80 }}>疑点</th><th style={{ width: 90 }}>状态</th><th style={{ width: 150 }}>时间</th>
              </tr>
            </thead>
            <tbody>
              {list.map((s) => (
                <tr key={s.id}>
                  <td className="mono">{s.id}</td>
                  <td><a href="#" style={{ color: 'var(--brand)' }} onClick={(e) => { e.preventDefault(); openRun(s.id); }}>{s.name}</a></td>
                  <td className="mono">{s.package_name}</td>
                  <td>{s.journey_count}</td>
                  <td>{s.scenario_count}</td>
                  <td>{s.findings?.length || 0}</td>
                  <td><StatusTag status={s.status === 'done' ? 'done' : s.status} /></td>
                  <td className="muted">{new Date(s.created_at).toLocaleString('zh-CN')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </>
  );
}
