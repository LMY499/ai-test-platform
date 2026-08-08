import React, { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../api.js';
import {
  Card, ErrorBar, Toast, StatusTag, Field, Confirm, EnvSelect, DeviceSelect,
  StepList, ACTION_LABEL, selectorText,
} from '../components.jsx';
import StepForm from './StepForm.jsx';

const NEED_SELECTOR = ['tap', 'long_press', 'input'];

const blankStep = () => ({
  name: '', action: 'tap', value: '',
  selector: { primary: { by: 'text', value: '' }, fallbacks: [] },
  assertion: {}, options: {},
});

export default function ScenarioEditor() {
  const { id } = useParams();
  const [sc, setSc] = useState(null);
  const [flat, setFlat] = useState([]);
  const [envs, setEnvs] = useState([]);
  const [devices, setDevices] = useState([]);
  const [commons, setCommons] = useState([]);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [editing, setEditing] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const [busy, setBusy] = useState(false);
  const [run, setRun] = useState(null);
  const [runCfg, setRunCfg] = useState({ serial: '', mode: 'run', fromIdx: 0, toIdx: 0, confirmProd: false });
  const [vars, setVars] = useState(null);

  const load = async () => {
    try {
      const [s, f] = await Promise.all([api.get(`/scenarios/${id}`), api.get(`/scenarios/${id}/flat`)]);
      setSc(s);
      setFlat(f);
      if (s.env_id) api.get(`/envs/${s.env_id}/vars?scenarioId=${id}`).then(setVars).catch(() => {});
    } catch (e) { setError(e.message); }
  };
  useEffect(() => { load(); }, [id]);
  useEffect(() => {
    api.get('/envs').then(setEnvs).catch(() => {});
    api.get('/devices').then((d) => setDevices(d.devices || [])).catch(() => {});
    api.get('/scenarios?kind=common').then(setCommons).catch(() => {});
  }, []);

  const commonName = useMemo(() => Object.fromEntries(commons.map((c) => [c.id, c.name])), [commons]);
  const pending = (sc?.steps || []).filter((s) => s.state === 'pending_confirm');

  const saveMeta = async (patch) => {
    try { await api.put(`/scenarios/${id}`, patch); setMsg('已保存'); load(); }
    catch (e) { setError(e.message); }
  };

  const saveStep = async () => {
    const s = editing;
    if (NEED_SELECTOR.includes(s.action) && !s.selector?.primary?.value?.trim()) {
      return setError('这个动作需要填主选择器的值，或者去「录制」页在真机截图上直接拾取控件');
    }
    setBusy(true);
    try {
      if (s.id) await api.patch(`/steps/${s.id}`, s);
      else await api.post(`/scenarios/${id}/steps`, s);
      setEditing(null);
      setMsg('步骤已保存');
      load();
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  };

  const delStep = async (sid) => {
    setConfirm(null);
    try { await api.del(`/steps/${sid}`); setMsg('已删除'); load(); }
    catch (e) { setError(e.message); }
  };

  const move = async (sid, dir) => {
    try { await api.post(`/steps/${sid}/move`, { dir }); load(); }
    catch (e) { setError(e.message); }
  };

  const confirmHeal = async (sid) => {
    try { await api.post(`/steps/${sid}/confirm`); setMsg('已确认，步骤恢复正常'); load(); }
    catch (e) { setError(e.message); }
  };

  const doRun = async () => {
    setBusy(true); setRun(null);
    try {
      const r = await api.post(`/run/scenario/${id}`, runCfg);
      setRun(r);
      const detail = await api.get(`/runs/${r.runId}`);
      setRun({ ...r, steps: detail.steps });
      setMsg(r.status === 'passed' ? '执行通过' : `执行${r.status === 'cancelled' ? '已取消' : '失败'}`);
      load();
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  };

  const suggest = async () => {
    setBusy(true);
    try {
      const list = await api.post(`/ai/suggest-asserts/${id}`, { serial: runCfg.serial });
      if (!list.length) return setMsg('AI 认为当前断言已足够');
      // 从后往前插，避免先插入的把后面的位置顶掉
      for (const a of [...list].sort((x, y) => y.afterIdx - x.afterIdx)) {
        await api.post(`/scenarios/${id}/steps`, { ...a.step, idx: a.afterIdx + 1 });
      }
      setMsg(`已补 ${list.length} 条断言，请检查后确认`);
      load();
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  };

  if (!sc) return <><ErrorBar error={error} onClose={() => setError('')} /><div className="empty">加载中…</div></>;

  const env = envs.find((e) => e.id === sc.env_id);

  return (
    <>
      <ErrorBar error={error} onClose={() => setError('')} />
      <Toast text={msg} onClose={() => setMsg('')} />

      <Card
        title={sc.name}
        sub={`${sc.kind === 'common' ? '公共场景（供其他场景引用）' : '普通场景'} · ${sc.steps.length} 个步骤 · 来源 ${sc.source}`}
        right={
          <>
            <Link className="btn" to={`/record/${id}`}>去录制</Link>
            <Link className="btn" to="/scenarios">返回列表</Link>
          </>
        }
      >
        <div className="row">
          <Field label="场景名称">
            <input defaultValue={sc.name} onBlur={(e) => e.target.value !== sc.name && saveMeta({ name: e.target.value })} />
          </Field>
          <Field label="所属模块">
            <input defaultValue={sc.module || ''} onBlur={(e) => saveMeta({ module: e.target.value })} />
          </Field>
          <Field label="被测包名">
            <input className="mono" defaultValue={sc.package_name || ''} onBlur={(e) => saveMeta({ packageName: e.target.value })} />
          </Field>
          <Field label="绑定环境">
            <EnvSelect envs={envs} value={sc.env_id} onChange={(v) => saveMeta({ envId: v })} />
          </Field>
        </div>
        <div className="row" style={{ marginTop: 12 }}>
          <Field label="测试点 / 预期说明">
            <textarea defaultValue={sc.description || ''} style={{ minHeight: 60 }} onBlur={(e) => saveMeta({ description: e.target.value })} />
          </Field>
        </div>
        <div className="row" style={{ marginTop: 10 }}>
          <label className="checkline">
            <input type="checkbox" defaultChecked={sc.keepLogin} onChange={(e) => saveMeta({ keepLogin: e.target.checked })} />
            复用登录态（执行前不强杀 App，省掉每次重新登录）
          </label>
          {env && env.kind !== 'test' && (
            <span className="tag fail">该场景绑定的是{env.kind === 'prod' ? '生产' : '预发'}环境，执行需显式确认</span>
          )}
        </div>
        {vars && (
          <div className="note" style={{ marginTop: 12 }}>
            <b>最终生效的变量</b>（{vars.priority}）：
            <span className="mono"> {Object.entries(vars.merged).map(([k, v]) => `${k}=${v}`).join('   ') || '无'}</span>
          </div>
        )}
      </Card>

      {!!pending.length && (
        <Card title={`${pending.length} 个步骤等待人工确认`} sub="AI 自愈或一键修复改过的步骤不会静默生效，确认后才算稳定用例">
          <table>
            <thead><tr><th>#</th><th>步骤</th><th>新选择器</th><th>修改原因</th><th style={{ width: 90 }}>操作</th></tr></thead>
            <tbody>
              {pending.map((s) => (
                <tr key={s.id}>
                  <td>{s.idx}</td>
                  <td>{s.name}</td>
                  <td className="mono">{selectorText(s.selector)}</td>
                  <td className="muted">{s.heal_note}</td>
                  <td><button className="btn sm primary" onClick={() => confirmHeal(s.id)}>确认</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      <Card
        title="步骤"
        sub="坐标由后端从命中控件的 bounds 换算，不写死像素——换机型、换分辨率都能跑"
        right={
          <>
            <button className="btn" disabled={busy} onClick={suggest}>AI 补断言</button>
            <button className="btn primary" onClick={() => setEditing(blankStep())}>添加步骤</button>
          </>
        }
      >
        {!sc.steps.length ? (
          <div className="empty">还没有步骤。建议去「录制」页在真机截图上点几下，步骤会自动生成</div>
        ) : (
          <table>
            <thead>
              <tr>
                <th style={{ width: 40 }}>#</th><th>步骤</th><th>动作</th><th>选择器 / 参数</th>
                <th style={{ width: 90 }}>状态</th><th style={{ width: 180 }}>操作</th>
              </tr>
            </thead>
            <tbody>
              {sc.steps.map((s) => (
                <tr key={s.id} style={s.state === 'pending_confirm' ? { background: 'var(--warn-soft)' } : undefined}>
                  <td>{s.idx}</td>
                  <td>{s.name || <span className="muted">未命名</span>}</td>
                  <td>{ACTION_LABEL[s.action] || s.action}</td>
                  <td className="mono" style={{ fontSize: 12 }}>{stepParamText(s, commonName)}</td>
                  <td>{s.state === 'pending_confirm' ? <StatusTag status="pending_confirm" /> : <span className="muted">正常</span>}</td>
                  <td>
                    <div className="row" style={{ gap: 4 }}>
                      <button className="btn sm" onClick={() => move(s.id, 'up')}>↑</button>
                      <button className="btn sm" onClick={() => move(s.id, 'down')}>↓</button>
                      <button className="btn sm" onClick={() => setEditing({ ...s })}>编辑</button>
                      <button className="btn sm" title="从这一步开始调试" onClick={() => setRunCfg({ ...runCfg, mode: 'debug', fromIdx: s.idx, toIdx: 0 })}>调试起点</button>
                      <button className="btn sm danger" onClick={() => setConfirm(s)}>删</button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      {editing && <StepForm
        step={editing} setStep={setEditing} commons={commons.filter((c) => c.id !== Number(id))}
        onSave={saveStep} onCancel={() => setEditing(null)} busy={busy}
      />}

      {flat.some((f) => f.from || f.broken) && (
        <Card title="展开后的实际执行序列" sub="引用的公共场景会在执行时原地展开">
          <table>
            <thead><tr><th style={{ width: 50 }}>顺序</th><th>步骤</th><th>动作</th><th>来自</th></tr></thead>
            <tbody>
              {flat.map((f) => (
                <tr key={f.order} style={f.broken ? { background: 'var(--fail-soft)' } : undefined}>
                  <td>{f.order}</td>
                  <td>{f.name}{f.broken && <span className="tag fail" style={{ marginLeft: 6 }}>{f.broken}</span>}</td>
                  <td>{ACTION_LABEL[f.action] || f.action}</td>
                  <td className="muted">{f.from || '本场景'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      <Card
        title="执行 / 逐步调试"
        sub="调试模式不重启 App，可以只跑某一段步骤——定位问题时不用每次从头登录"
        right={<button className="btn primary" disabled={busy} onClick={doRun}>{busy ? '执行中…' : '开始执行'}</button>}
      >
        <div className="row">
          <Field label="设备"><DeviceSelect devices={devices} value={runCfg.serial} onChange={(v) => setRunCfg({ ...runCfg, serial: v })} /></Field>
          <Field label="模式">
            <select value={runCfg.mode} onChange={(e) => setRunCfg({ ...runCfg, mode: e.target.value })}>
              <option value="run">正式执行（启动 App 从头跑）</option>
              <option value="debug">调试（不重启，跑指定区间）</option>
            </select>
          </Field>
          <Field label="起始步骤" hint="0 = 从第一步">
            <input type="number" min="0" value={runCfg.fromIdx} onChange={(e) => setRunCfg({ ...runCfg, fromIdx: Number(e.target.value) })} />
          </Field>
          <Field label="结束步骤" hint="0 = 到最后">
            <input type="number" min="0" value={runCfg.toIdx} onChange={(e) => setRunCfg({ ...runCfg, toIdx: Number(e.target.value) })} />
          </Field>
        </div>
        {env && env.kind !== 'test' && (
          <label className="checkline" style={{ marginTop: 10, color: 'var(--fail)' }}>
            <input type="checkbox" checked={runCfg.confirmProd} onChange={(e) => setRunCfg({ ...runCfg, confirmProd: e.target.checked })} />
            我确认在非测试环境执行
          </label>
        )}

        {run && (
          <div style={{ marginTop: 16 }}>
            <div className="row" style={{ marginBottom: 10, alignItems: 'center' }}>
              <StatusTag status={run.status} />
              <span>{run.summary}</span>
              {run.healed ? <span className="tag warn">{run.healed} 步自愈</span> : null}
              <div className="spacer" style={{ flex: 1 }} />
              <Link className="btn sm" to={`/runs/${run.runId}`}>查看完整报告</Link>
            </div>
            <StepList steps={run.steps || []} />
          </div>
        )}
      </Card>

      <Confirm text={confirm ? `删除步骤「${confirm.name || confirm.action}」？` : ''} onOk={() => delStep(confirm.id)} onCancel={() => setConfirm(null)} />
    </>
  );
}

function stepParamText(s, commonName) {
  if (s.action === 'ref') return `→ ${commonName[s.options?.refScenarioId] || `场景#${s.options?.refScenarioId || '?'}`}`;
  if (s.action === 'assert') {
    const a = s.assertion || {};
    return [a.contains?.length ? `包含 ${a.contains.join('、')}` : '', a.notContains?.length ? `不含 ${a.notContains.join('、')}` : ''].filter(Boolean).join(' | ') || '-';
  }
  if (s.action === 'assert_visual') return s.assertion?.prompt || '-';
  if (s.action === 'swipe') return `方向 ${s.options?.direction || 'up'}`;
  if (s.action === 'wait') return `${s.options?.seconds || 2}s`;
  if (s.action === 'key') return s.value || 'back';
  if (s.action === 'loop') return `重复后 ${s.options?.count || 1} 步 × ${s.options?.times || 2} 次`;
  if (s.action === 'if') return `不满足则跳过后 ${s.options?.thenSkip || 1} 步`;
  if (s.options?.byPoint) return `相对坐标 ${s.selector?.primary?.value || '?'}（无控件兜底）`;
  return [selectorText(s.selector), s.value ? `值="${s.value}"` : ''].filter(Boolean).join(' ') || '-';
}
