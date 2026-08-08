import React, { useEffect, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import { api } from '../api.js';
import { Card, ErrorBar, Toast, StatusTag, Stat, StepList, DeviceSelect } from '../components.jsx';

const SEV = { high: ['fail', '高'], medium: ['warn', '中'], low: ['', '低'] };
const CAUSE_HINT = {
  defect: '判为产品缺陷 —— 平台不会改用例，请提 bug',
  script: '判为用例过期 —— 可以一键修复选择器/断言',
  env: '判为环境问题 —— 修环境后重跑即可',
};

export default function ReportDetail() {
  const { batchId } = useParams();
  const [batch, setBatch] = useState(null);
  const [open, setOpen] = useState(null);
  const [analysis, setAnalysis] = useState({});   // runId -> 归因结果
  const [report, setReport] = useState(null);
  const [devices, setDevices] = useState([]);
  const [serial, setSerial] = useState('');
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState('');

  const load = async () => {
    try {
      const d = await api.get(`/batches/${batchId}`);
      setBatch(d);
      if (d.report) setReport(d.report);
      const fromDb = {};
      for (const r of d.runs || []) if (r.analysis) fromDb[r.id] = r.analysis;
      setAnalysis((m) => ({ ...fromDb, ...m }));
      return d;
    } catch (e) { setError(e.message); return null; }
  };

  useEffect(() => {
    let stop = false;
    const tick = async () => {
      const d = await load();
      // 跑完就不再轮询，省点请求
      if (!stop && d?.running) setTimeout(tick, 3000);
    };
    tick();
    api.get('/devices').then((x) => setDevices(x.devices || [])).catch(() => {});
    return () => { stop = true; };
  }, [batchId]);

  const analyze = async (runId) => {
    setBusy(`a${runId}`);
    try {
      const a = await api.post(`/ai/analyze/run/${runId}`);
      setAnalysis((m) => ({ ...m, [runId]: a }));
      setOpen(runId);
      setMsg(`归因完成：${CAUSE_HINT[a.rootCause] || a.rootCause}`);
    } catch (e) { setError(e.message); } finally { setBusy(''); }
  };

  const fix = async (runId, rerun) => {
    setBusy(`f${runId}`);
    try {
      const r = rerun
        ? await api.post(`/ai/fix/run/${runId}/rerun`, { serial })
        : await api.post(`/ai/fix/run/${runId}`);
      setMsg(
        rerun
          ? `已修复 ${r.applied.length} 步并重跑：${r.rerun.status === 'passed' ? '通过' : '仍失败'}`
          : `已修复 ${r.applied.length} 步，步骤已标为「待确认」，去场景编辑器确认后才算稳定`
      );
      load();
    } catch (e) { setError(e.message); } finally { setBusy(''); }
  };

  const genReport = async () => {
    setBusy('report');
    try { setReport(await api.post(`/ai/report/${batchId}`)); setMsg('测试结论已生成'); }
    catch (e) { setError(e.message); } finally { setBusy(''); }
  };

  const cancel = async () => {
    try { await api.post(`/batches/${batchId}/cancel`); setMsg('已请求取消'); load(); }
    catch (e) { setError(e.message); }
  };

  if (!batch) return <><ErrorBar error={error} onClose={() => setError('')} /><div className="empty">加载中…</div></>;

  const rate = batch.total ? Math.round((batch.passed / batch.total) * 100) : 0;
  const missionCount = (batch.mission_ids || []).length;
  const kindLabel = missionCount && batch.scenario_ids?.length ? '场景 + 任务' : missionCount ? '任务' : '场景';

  return (
    <>
      <ErrorBar error={error} onClose={() => setError('')} />
      <Toast text={msg} onClose={() => setMsg('')} />

      <div className="row" style={{ marginBottom: 16, alignItems: 'center' }}>
        <Link className="btn sm" to="/reports">← 返回列表</Link>
        <b style={{ fontSize: 15 }}>{batch.name}</b>
        <StatusTag status={batch.status} />
        {batch.running && <span className="tag run">进行中</span>}
        <div style={{ flex: 1 }} />
        {batch.running ? (
          <button className="btn sm danger" onClick={cancel}>取消执行</button>
        ) : (
          <button className="btn sm primary" disabled={busy === 'report'} onClick={genReport}>
            {busy === 'report' ? '汇总中…' : 'AI 生成测试结论'}
          </button>
        )}
      </div>

      <div className="grid c4" style={{ marginBottom: 16 }}>
        <Stat n={batch.total} l={`${kindLabel}总数`} />
        <Stat n={batch.passed} l="通过" color="var(--ok)" />
        <Stat n={batch.failed} l="失败" color="var(--fail)" />
        <Stat n={`${rate}%`} l="通过率" color={rate === 100 ? 'var(--ok)' : rate >= 60 ? 'var(--warn)' : 'var(--fail)'} />
      </div>

      {!!batch.healed && (
        <div className="note" style={{ marginBottom: 16 }}>
          本批次有 <b>{batch.healed}</b> 个步骤是 AI 自愈后才通过的。这些步骤的选择器已更新并标为
          <b>「待确认」</b>，请到对应场景编辑器里核对——自愈不会静默生效。
        </div>
      )}

      {report && (
        <Card title="AI 测试结论" sub={report.passRate || ''}>
          <div className="note" style={{ marginBottom: 12 }}>{report.conclusion}</div>
          {report.defects?.length ? (
            <table style={{ marginBottom: 12 }}>
              <thead><tr><th style={{ width: 50 }}>级别</th><th>缺陷</th><th style={{ width: 160 }}>场景</th><th>证据</th></tr></thead>
              <tbody>
                {report.defects.map((d, i) => {
                  const [cls, label] = SEV[d.severity] || ['', d.severity];
                  return (
                    <tr key={i}>
                      <td><span className={`tag ${cls}`}>{label}</span></td>
                      <td>{d.title}</td>
                      <td className="muted">{d.scenario}</td>
                      <td className="muted">{d.evidence}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : null}
          <div className="grid c2">
            {report.risks?.length ? (
              <div>
                <b style={{ fontSize: 13 }}>风险点</b>
                <ul className="muted" style={{ marginTop: 6, paddingLeft: 18, fontSize: 13 }}>
                  {report.risks.map((r, i) => <li key={i}>{r}</li>)}
                </ul>
              </div>
            ) : null}
            {report.nextActions?.length ? (
              <div>
                <b style={{ fontSize: 13 }}>后续动作</b>
                <ul className="muted" style={{ marginTop: 6, paddingLeft: 18, fontSize: 13 }}>
                  {report.nextActions.map((r, i) => <li key={i}>{r}</li>)}
                </ul>
              </div>
            ) : null}
          </div>
        </Card>
      )}

      <Card
        title="执行明细"
        sub={`包名 ${batch.package_name || '-'} · 设备 ${batch.serial || '-'} · 触发 ${batch.trigger} · 点名称展开每步截图`}
        right={<div style={{ width: 220 }}><DeviceSelect devices={devices} value={serial} onChange={setSerial} /></div>}
      >
        {!batch.runs?.length ? (
          <div className="empty">暂无执行记录</div>
        ) : (
          batch.runs.map((r) => {
            const a = analysis[r.id];
            const bad = r.status !== 'passed';
            const criteria = r.verdict?.criteria || [];
            const unmet = criteria.filter((x) => x.status !== 'verified');
            return (
              <div key={r.id} style={{ borderBottom: '1px solid var(--border)', padding: '12px 0' }}>
                <div className="row" style={{ alignItems: 'center' }}>
                  <span style={{ flex: 1, cursor: 'pointer' }} onClick={() => setOpen(open === r.id ? null : r.id)}>
                    <b style={{ fontWeight: 500 }}>{open === r.id ? '▾' : '▸'} {r.title}</b>
                    {r.mission_id ? (
                      <span className="tag" style={{ marginLeft: 6 }}>
                        {r.exec_mode === 'replay' ? '轨迹回放' : 'agent 找路'}
                      </span>
                    ) : null}
                    {r.summary && <div className="muted" style={{ fontSize: 13 }}>{r.summary}</div>}
                  </span>
                  <span className="muted" style={{ fontSize: 12 }}>{r.step_count} 步</span>
                  {r.healed ? <span className="tag warn">{r.healed} 步自愈</span> : null}
                  <StatusTag status={r.status} />
                  {bad && !a && !r.mission_id && (
                    <button className="btn sm" disabled={busy === `a${r.id}`} onClick={() => analyze(r.id)}>
                      {busy === `a${r.id}` ? '分析中…' : 'AI 失败分析'}
                    </button>
                  )}
                  {r.scenario_id ? <Link className="btn sm" to={`/scenarios/${r.scenario_id}`}>场景</Link> : null}
                  {r.mission_id ? <Link className="btn sm" to={`/missions/${r.mission_id}`}>任务</Link> : null}
                </div>

                {r.mission_id && criteria.length ? (
                  <div className="note" style={{ marginTop: 10 }}>
                    <div style={{ marginBottom: 6 }}>
                      <b>验收标准逐条核对</b>
                      {unmet.length ? <span className="tag fail" style={{ marginLeft: 6 }}>{unmet.length} 条未取证/未通过</span> : <span className="tag ok" style={{ marginLeft: 6 }}>全部取证通过</span>}
                    </div>
                    <ul className="muted" style={{ margin: 0, paddingLeft: 18, fontSize: 13 }}>
                      {criteria.map((x) => {
                        const ok = x.status === 'verified';
                        const mark = ok ? '✓' : x.status === 'failed' ? '✗' : '○';
                        return (
                          <li key={x.index} style={{ color: ok ? '' : 'var(--fail)' }}>
                            {mark} {x.text}
                            {x.evidence ? <span className="muted">　{x.evidence}</span> : null}
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ) : null}

                {a && (
                  <div className="note" style={{ marginTop: 10 }}>
                    <div className="row" style={{ alignItems: 'center', marginBottom: 6 }}>
                      <StatusTag status={a.rootCause} />
                      <span className="muted">置信度 {a.confidence}</span>
                      <span>{CAUSE_HINT[a.rootCause]}</span>
                    </div>
                    <div><b>结论：</b>{a.conclusion}</div>
                    {a.evidence && <div className="muted" style={{ marginTop: 4 }}>证据：{a.evidence}</div>}
                    {a.defect && (
                      <div style={{ marginTop: 8 }}>
                        <b>缺陷：</b>{a.defect.title}
                        <div className="muted" style={{ fontSize: 13 }}>
                          复现：{a.defect.reproduce}<br />
                          预期：{a.defect.expected}｜实际：{a.defect.actual}
                        </div>
                      </div>
                    )}
                    {a.fixes?.length ? (
                      <>
                        <div style={{ marginTop: 8, marginBottom: 4 }}><b>可应用的修复（{a.fixes.length} 处）</b></div>
                        <ul className="muted" style={{ margin: 0, paddingLeft: 18, fontSize: 13 }}>
                          {a.fixes.map((f, i) => (
                            <li key={i}>
                              步骤 #{f.stepId}：{f.reason}
                              <span className="mono"> {JSON.stringify(f.patch?.selector?.primary || f.patch || {})}</span>
                            </li>
                          ))}
                        </ul>
                        <div className="row" style={{ marginTop: 10 }}>
                          <button className="btn sm" disabled={busy === `f${r.id}`} onClick={() => fix(r.id, false)}>应用修复</button>
                          <button className="btn sm primary" disabled={busy === `f${r.id}`} onClick={() => fix(r.id, true)}>
                            {busy === `f${r.id}` ? '执行中…' : '应用并重跑验证'}
                          </button>
                        </div>
                      </>
                    ) : (
                      <div className="muted" style={{ marginTop: 8, fontSize: 13 }}>
                        {a.rootCause === 'defect' ? '产品缺陷不提供用例修复，避免掩盖真实问题。' : '没有可自动应用的修复项。'}
                      </div>
                    )}
                    {a.nextActions?.length ? (
                      <ul className="muted" style={{ marginTop: 8, paddingLeft: 18, fontSize: 13 }}>
                        {a.nextActions.map((x, i) => <li key={i}>{x}</li>)}
                      </ul>
                    ) : null}
                  </div>
                )}

                {open === r.id && (
                  <div style={{ marginTop: 12 }}>
                    <StepList steps={r.steps || []} />
                  </div>
                )}
              </div>
            );
          })
        )}
      </Card>
    </>
  );
}
