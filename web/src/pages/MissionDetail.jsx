import React, { useEffect, useRef, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import { api } from '../api.js';
import { Card, ErrorBar, Toast, Field, StatusTag, Stat, StepList, DeviceSelect, EnvSelect, Confirm, actionText, selectorText } from '../components.jsx';

const MODES = [
  ['auto', '智能执行', '有轨迹先回放，回放失败自动降级给 agent 重新找路'],
  ['agent', '强制 agent 找路', '忽略已有轨迹，重新探路（改了目标或界面大改版后用）'],
  ['replay', '只回放', '只按轨迹执行，失败就直接判失败，不消耗大模型（CI 里用）'],
];

export default function MissionDetail() {
  const { id } = useParams();
  const [m, setM] = useState(null);
  const [envs, setEnvs] = useState([]);
  const [devices, setDevices] = useState([]);
  const [serial, setSerial] = useState('');
  const [mode, setMode] = useState('auto');
  const [confirmProd, setConfirmProd] = useState(false);
  const [run, setRun] = useState(null);
  const [edit, setEdit] = useState(null);
  const [trace, setTrace] = useState(null);
  const [retire, setRetire] = useState(null);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState('');
  const runIdRef = useRef(null);

  const load = () => api.get(`/missions/${id}`).then(setM).catch((e) => setError(e.message));

  useEffect(() => {
    load();
    api.get('/envs').then(setEnvs).catch(() => {});
    api.get('/devices').then((d) => {
      const online = (d.devices || []).filter((x) => x.state === 'device');
      setDevices(online);
      if (online.length) setSerial((s) => s || online[0].serial);
    }).catch(() => {});
  }, [id]);

  // 执行中每 2 秒拉一次步骤，跑完停轮询并刷新任务（轨迹版本可能变了）
  useEffect(() => {
    if (!run?.id || !run.live) return undefined;
    const t = setInterval(async () => {
      try {
        const d = await api.get(`/runs/${run.id}`);
        setRun(d);
        if (!d.live && d.status !== 'running') { clearInterval(t); load(); }
      } catch { /* ignore */ }
    }, 2000);
    return () => clearInterval(t);
  }, [run?.id, run?.live]);

  const env = envs.find((e) => e.id === m?.env_id);

  const start = async () => {
    setBusy('run'); setError('');
    try {
      const r = await api.post(`/missions/${id}/run`, { serial, mode, confirmProd });
      runIdRef.current = r.runId;
      setRun({ id: r.runId, live: true, status: 'running', steps: [] });
      setMsg(mode === 'replay' ? '开始按轨迹回放' : '已开始执行，下面实时显示每一步');
    } catch (e) { setError(e.message); } finally { setBusy(''); }
  };

  const cancel = async () => {
    try { await api.post(`/missions/runs/${run.id}/cancel`); setMsg('已请求取消'); }
    catch (e) { setError(e.message); }
  };

  const openRun = async (runId) => {
    try { setRun(await api.get(`/runs/${runId}`)); } catch (e) { setError(e.message); }
  };

  const openTrace = async (tid) => {
    try { setTrace(await api.get(`/traces/${tid}`)); } catch (e) { setError(e.message); }
  };

  const doRetire = async () => {
    try {
      await api.post(`/traces/${retire.id}/retire`);
      setMsg(`轨迹 v${retire.version} 已作废，下次执行会重新唤起 agent 找路`);
      setRetire(null); setTrace(null); load();
    } catch (e) { setError(e.message); }
  };

  const save = async () => {
    setBusy('save');
    try {
      await api.put(`/missions/${id}`, { ...edit, maxSteps: Number(edit.maxSteps) });
      setMsg('已保存'); setEdit(null); load();
    } catch (e) { setError(e.message); } finally { setBusy(''); }
  };

  if (!m) return <ErrorBar error={error} onClose={() => setError('')} />;

  const active = m.traces.find((t) => t.status === 'active');
  const verdict = run?.verdict;

  return (
    <>
      <ErrorBar error={error} onClose={() => setError('')} />
      <Toast text={msg} onClose={() => setMsg('')} />
      <Confirm
        text={retire ? `作废轨迹 v${retire.version}？下次执行会重新唤起 agent 找路（会消耗大模型调用）。历史版本仍可查看。` : ''}
        onOk={doRetire}
        onCancel={() => setRetire(null)}
      />

      <Card
        title={m.name}
        sub={`${m.package_name || '未指定包名'} · ${m.module || '未分组'} · 步数上限 ${m.max_steps} 轮`}
        right={
          <>
            <Link className="btn sm" to="/missions">返回列表</Link>
            <button className="btn sm" onClick={() => setEdit({
              name: m.name, packageName: m.package_name, envId: m.env_id, module: m.module,
              goal: m.goal, acceptance: m.acceptance.join('\n'), maxSteps: m.max_steps, keepLogin: m.keepLogin,
            })}>编辑</button>
          </>
        }
      >
        <div className="grid c2">
          <div>
            <div className="muted" style={{ fontSize: 12, marginBottom: 4 }}>测试目标</div>
            <div>{m.goal}</div>
          </div>
          <div>
            <div className="muted" style={{ fontSize: 12, marginBottom: 4 }}>验收标准（每条都要被真实校验过）</div>
            {m.acceptance.length ? (
              <ol style={{ margin: 0, paddingLeft: 20 }}>
                {m.acceptance.map((a, i) => <li key={i}>{a}</li>)}
              </ol>
            ) : <span className="muted">未设置，达成目标即算通过</span>}
          </div>
        </div>
      </Card>

      {edit && (
        <Card title="编辑任务" sub="改了目标或验收标准后，建议用「强制 agent 找路」重新探一次">
          <div className="row">
            <Field label="任务名称"><input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></Field>
            <Field label="被测包名"><input className="mono" value={edit.packageName} onChange={(e) => setEdit({ ...edit, packageName: e.target.value })} /></Field>
            <Field label="环境"><EnvSelect envs={envs} value={edit.envId} onChange={(v) => setEdit({ ...edit, envId: v })} /></Field>
            <Field label="模块"><input value={edit.module} onChange={(e) => setEdit({ ...edit, module: e.target.value })} /></Field>
          </div>
          <div style={{ marginTop: 12 }}>
            <Field label="测试目标"><textarea rows={2} value={edit.goal} onChange={(e) => setEdit({ ...edit, goal: e.target.value })} /></Field>
          </div>
          <div style={{ marginTop: 12 }}>
            <Field label="验收标准" hint="一行一条"><textarea rows={3} value={edit.acceptance} onChange={(e) => setEdit({ ...edit, acceptance: e.target.value })} /></Field>
          </div>
          <div className="row" style={{ marginTop: 12 }}>
            <Field label="步数上限"><input type="number" min="3" max="60" value={edit.maxSteps} onChange={(e) => setEdit({ ...edit, maxSteps: e.target.value })} style={{ maxWidth: 110 }} /></Field>
            <label className="checkline" style={{ alignSelf: 'flex-end', paddingBottom: 8 }}>
              <input type="checkbox" checked={edit.keepLogin} onChange={(e) => setEdit({ ...edit, keepLogin: e.target.checked })} />
              复用登录态
            </label>
          </div>
          <div className="row" style={{ marginTop: 16 }}>
            <button className="btn primary" disabled={busy === 'save'} onClick={save}>保存</button>
            <button className="btn" onClick={() => setEdit(null)}>取消</button>
          </div>
        </Card>
      )}

      <Card
        title="执行"
        sub={active
          ? `已有轨迹 v${active.version}（回放成功 ${active.hits} 次 / 失败 ${active.misses} 次），智能执行会先回放`
          : '还没有轨迹，首次执行由 agent 自己看屏找路'}
        right={run?.live ? <button className="btn sm danger" onClick={cancel}>取消执行</button> : null}
      >
        <div className="row">
          <Field label="执行方式">
            <select value={mode} onChange={(e) => setMode(e.target.value)}>
              {MODES.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
            </select>
          </Field>
          <Field label="设备">
            <DeviceSelect devices={devices} value={serial} onChange={setSerial} />
          </Field>
        </div>
        <div className="muted" style={{ fontSize: 13, marginTop: 8 }}>
          {MODES.find(([v]) => v === mode)?.[2]}
        </div>
        {env && env.kind !== 'test' && (
          <label className="checkline" style={{ marginTop: 12, color: 'var(--fail)' }}>
            <input type="checkbox" checked={confirmProd} onChange={(e) => setConfirmProd(e.target.checked)} />
            我确认在{env.kind === 'prod' ? '生产' : '预发'}环境执行（agent 会真实点击，风险自负）
          </label>
        )}
        <div className="row" style={{ marginTop: 16 }}>
          <button className="btn primary" disabled={busy === 'run' || run?.live} onClick={start}>
            {run?.live ? '执行中…' : busy === 'run' ? '启动中…' : '开始执行'}
          </button>
          <span className="muted" style={{ alignSelf: 'center', fontSize: 13 }}>
            {active && mode !== 'agent' ? '回放通常十几秒' : 'agent 找路通常 1~5 分钟'}
          </span>
        </div>
      </Card>

      {run && (
        <Card
          title={`本次执行 #${run.id}`}
          sub={`${run.exec_mode === 'replay' ? '轨迹回放' : 'agent 自主执行'} · ${run.serial || ''}`}
          right={<StatusTag status={run.live ? 'running' : run.status} />}
        >
          {run.summary && <div className="note" style={{ marginBottom: 12 }}>{run.summary}</div>}

          {!!verdict?.criteria?.length && (
            <table style={{ marginBottom: 12 }}>
              <thead><tr><th style={{ width: 88 }}>结论</th><th>验收标准</th><th>取证依据</th></tr></thead>
              <tbody>
                {verdict.criteria.map((c) => (
                  <tr key={c.index}>
                    <td><CriterionTag status={c.status} /></td>
                    <td>{c.text}</td>
                    <td className="muted">{c.evidence || '-'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          <StepList steps={run.steps || []} />
        </Card>
      )}

      <Card title={`轨迹版本 · ${m.traces.length}`} sub="agent 跑通后固化的路径。回放失败次数多说明界面在变，可以作废让它重新探路">
        {!m.traces.length ? (
          <div className="empty">还没有轨迹。执行一次并通过后会自动固化。</div>
        ) : (
          <table>
            <thead>
              <tr>
                <th style={{ width: 70 }}>版本</th><th style={{ width: 80 }}>步数</th>
                <th style={{ width: 110 }}>来源</th><th style={{ width: 120 }}>回放战绩</th>
                <th>说明</th><th style={{ width: 90 }}>状态</th><th style={{ width: 140 }}>操作</th>
              </tr>
            </thead>
            <tbody>
              {m.traces.map((t) => (
                <tr key={t.id}>
                  <td className="mono">v{t.version}</td>
                  <td>{t.actions.length}</td>
                  <td className="muted">{t.source === 'repair' ? '回放失败后重探' : 'agent 首次探明'}</td>
                  <td className="muted">{t.hits} 通 / {t.misses} 挂</td>
                  <td className="muted" style={{ fontSize: 12 }}>{t.note || '-'}</td>
                  <td><span className={`tag ${t.status === 'active' ? 'ok' : ''}`}>{t.status === 'active' ? '生效中' : '已停用'}</span></td>
                  <td>
                    <div className="row" style={{ gap: 6 }}>
                      <button className="btn sm" onClick={() => openTrace(t.id)}>查看</button>
                      {t.status === 'active' && <button className="btn sm danger" onClick={() => setRetire(t)}>作废</button>}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      {trace && (
        <Card
          title={`轨迹 v${trace.version} 的步骤`}
          sub="这就是回放时真正执行的内容，和手工录制的步骤同一种结构"
          right={<button className="btn sm" onClick={() => setTrace(null)}>关闭</button>}
        >
          <table>
            <thead><tr><th style={{ width: 50 }}>#</th><th style={{ width: 200 }}>步骤名</th><th style={{ width: 160 }}>动作</th><th>定位 / 断言</th></tr></thead>
            <tbody>
              {trace.actions.map((a, i) => (
                <tr key={i}>
                  <td className="mono">{i + 1}</td>
                  <td>{a.name || '-'}</td>
                  <td>{actionText({ action: a.action, value: a.value, direction: a.options?.direction })}</td>
                  <td className="muted mono" style={{ fontSize: 12 }}>
                    {selectorText(a.selector) ||
                      [
                        a.assertion?.scope ? `范围 ${a.assertion.scope.by}=${a.assertion.scope.value}${a.assertion.scope.index != null ? `[${a.assertion.scope.index}]` : ''}` : '',
                        a.assertion?.equals ? `== ${a.assertion.equals}` : '',
                        a.assertion?.contains?.length ? `含 ${a.assertion.contains.join('、')}` : '',
                        a.assertion?.prompt || '',
                      ].filter(Boolean).join(' · ') || '-'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      <Card title="历史执行" sub="回放 vs agent 找路各占多少，一眼看出这个任务稳不稳">
        {!m.runs.length ? (
          <div className="empty">还没有执行记录</div>
        ) : (
          <>
            <div className="row" style={{ marginBottom: 12 }}>
              <Stat n={m.runs.filter((r) => r.status === 'passed').length} l="通过" />
              <Stat n={m.runs.filter((r) => r.exec_mode === 'replay').length} l="走轨迹回放" />
              <Stat n={m.runs.filter((r) => r.exec_mode === 'agent').length} l="唤起 agent" />
            </div>
            <table>
              <thead>
                <tr>
                  <th style={{ width: 60 }}>#</th><th style={{ width: 110 }}>方式</th>
                  <th style={{ width: 90 }}>状态</th><th style={{ width: 70 }}>步数</th>
                  <th>结论</th><th style={{ width: 150 }}>时间</th>
                </tr>
              </thead>
              <tbody>
                {m.runs.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <a href="#" style={{ color: 'var(--brand)' }} onClick={(e) => { e.preventDefault(); openRun(r.id); }}>{r.id}</a>
                    </td>
                    <td className="muted">{r.exec_mode === 'replay' ? `回放 v${m.traces.find((t) => t.id === r.trace_id)?.version ?? '-'}` : 'agent'}</td>
                    <td><StatusTag status={r.live ? 'running' : r.status} /></td>
                    <td>{r.step_count}</td>
                    <td className="muted" style={{ fontSize: 12 }}>{r.summary || '-'}</td>
                    <td className="muted">{new Date(r.started_at).toLocaleString('zh-CN')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </Card>
    </>
  );
}

/** 逐条验收标准的状态标签：verified 绿 / failed 红 / unverified 灰（未取证不等于失败，也绝不等于通过） */
function CriterionTag({ status }) {
  const map = {
    verified: ['ok', '已取证'],
    failed: ['fail', '未通过'],
    unverified: ['warn', '未取证'],
  };
  const [cls, label] = map[status] || ['warn', '未取证'];
  return <span className={`tag ${cls}`}>{label}</span>;
}
