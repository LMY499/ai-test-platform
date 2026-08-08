import React, { useEffect, useState } from 'react';
import { api } from '../api.js';
import { Card, ErrorBar, Toast, Field, Confirm, DeviceSelect, EnvSelect } from '../components.jsx';

const PRESETS = [
  ['0 2 * * *', '每天凌晨 2 点'],
  ['0 2 * * 1-5', '工作日凌晨 2 点'],
  ['0 9,18 * * *', '每天 9 点和 18 点'],
  ['*/30 * * * *', '每 30 分钟'],
  ['0 3 1 * *', '每月 1 号凌晨 3 点'],
];

const blank = () => ({
  name: '', scenarioIds: [], missionIds: [], envId: null, serial: '', cron: '0 2 * * *',
  strategy: 'serial', webhook: '', webhookKind: 'feishu', enabled: true,
});

export default function Tasks() {
  const [list, setList] = useState([]);
  const [scenarios, setScenarios] = useState([]);
  const [missions, setMissions] = useState([]);
  const [devices, setDevices] = useState([]);
  const [envs, setEnvs] = useState([]);
  const [editing, setEditing] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const [cronText, setCronText] = useState('');
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState('');

  const load = () => api.get('/tasks').then(setList).catch((e) => setError(e.message));
  useEffect(() => {
    load();
    api.get('/scenarios?kind=normal').then(setScenarios).catch(() => {});
    api.get('/missions').then(setMissions).catch(() => {});
    api.get('/devices').then((d) => setDevices(d.devices || [])).catch(() => {});
    api.get('/envs').then(setEnvs).catch(() => {});
  }, []);

  // cron 改一次就问后端要一次人话描述，避免自己在前端再实现一套解析
  useEffect(() => {
    if (!editing?.cron) return setCronText('');
    let alive = true;
    api.get(`/tasks/cron/describe?cron=${encodeURIComponent(editing.cron)}`)
      .then((r) => alive && setCronText(r.text))
      .catch(() => alive && setCronText(''));
    return () => { alive = false; };
  }, [editing?.cron]);

  const set = (patch) => setEditing((t) => ({ ...t, ...patch }));

  const openEdit = (t) => setEditing(t
    ? { ...t, scenarioIds: t.scenario_ids, missionIds: t.mission_ids || [], envId: t.env_id, webhookKind: t.webhook_kind }
    : blank());

  const save = async () => {
    setBusy('save');
    try {
      if (editing.id) await api.put(`/tasks/${editing.id}`, editing);
      else await api.post('/tasks', editing);
      setEditing(null); setMsg('已保存'); load();
    } catch (e) { setError(e.message); } finally { setBusy(''); }
  };

  const toggle = async (t) => {
    try { await api.put(`/tasks/${t.id}`, { enabled: !t.enabled }); load(); }
    catch (e) { setError(e.message); }
  };

  const del = async (id) => {
    setConfirm(null);
    try { await api.del(`/tasks/${id}`); setMsg('已删除'); load(); }
    catch (e) { setError(e.message); }
  };

  const runNow = async (t) => {
    setBusy(`run${t.id}`);
    try { const r = await api.post(`/tasks/${t.id}/run`); setMsg(`已触发，批次 #${r.batchId}`); load(); }
    catch (e) { setError(e.message); } finally { setBusy(''); }
  };

  const testHook = async () => {
    setBusy('hook');
    try {
      await api.post('/settings/webhook/test', { url: editing.webhook, kind: editing.webhookKind });
      setMsg('Webhook 已发送，去群里看看');
    } catch (e) { setError(e.message); } finally { setBusy(''); }
  };

  const toggleScenario = (id) => set({
    scenarioIds: editing.scenarioIds.includes(id)
      ? editing.scenarioIds.filter((x) => x !== id)
      : [...editing.scenarioIds, id],
  });

  const toggleMission = (id) => set({
    missionIds: editing.missionIds.includes(id)
      ? editing.missionIds.filter((x) => x !== id)
      : [...editing.missionIds, id],
  });

  return (
    <>
      <ErrorBar error={error} onClose={() => setError('')} />
      <Toast text={msg} onClose={() => setMsg('')} />

      <div className="note" style={{ marginBottom: 16 }}>
        <b>夜间跑回归，早上看结论</b>：定时任务按 cron 触发一批场景和任务，跑完把通过率和失败项推到飞书/钉钉群。
        目标驱动的任务优先走已固化的轨迹，回放失败才现场唤起 agent 重新找路，所以夜间批次既稳又不烧 token。
        手机需要保持连着 adb、亮屏可解锁。多设备选并行会按设备分组同时跑。
      </div>

      <Card
        title="定时任务"
        sub={`${list.length} 个任务 · ${list.filter((t) => t.enabled).length} 个已启用`}
        right={<button className="btn primary" onClick={() => openEdit(null)}>新建任务</button>}
      >
        {!list.length ? (
          <div className="empty">还没有定时任务</div>
        ) : (
          <table>
            <thead>
              <tr>
                <th>任务</th><th style={{ width: 150 }}>调度</th><th style={{ width: 110 }}>执行内容</th>
                <th style={{ width: 70 }}>策略</th><th style={{ width: 170 }}>上次执行</th>
                <th style={{ width: 70 }}>通知</th><th style={{ width: 210 }}>操作</th>
              </tr>
            </thead>
            <tbody>
              {list.map((t) => (
                <tr key={t.id}>
                  <td>
                    {t.name}
                    {!t.enabled && <span className="tag" style={{ marginLeft: 6 }}>已停用</span>}
                  </td>
                  <td>
                    {t.cronText}
                    <div className="muted mono" style={{ fontSize: 11 }}>{t.cron}</div>
                  </td>
                  <td className="muted" style={{ fontSize: 12 }}>
                    {t.scenario_ids.length ? <div>{t.scenario_ids.length} 个场景</div> : null}
                    {(t.mission_ids || []).length ? <div>{t.mission_ids.length} 个任务</div> : null}
                    {!t.scenario_ids.length && !(t.mission_ids || []).length ? '-' : null}
                  </td>
                  <td>{t.strategy === 'parallel' ? '并行' : '串行'}</td>
                  <td className="muted">
                    {t.last_run_at ? new Date(t.last_run_at).toLocaleString('zh-CN') : '未执行'}
                    {t.last_status && <div style={{ fontSize: 12 }}>{t.last_status}</div>}
                  </td>
                  <td className="muted">{t.webhook ? (t.webhook_kind === 'dingtalk' ? '钉钉' : t.webhook_kind === 'feishu' ? '飞书' : '自定义') : '-'}</td>
                  <td>
                    <div className="row" style={{ gap: 4 }}>
                      <button className="btn sm" disabled={busy === `run${t.id}`} onClick={() => runNow(t)}>
                        {busy === `run${t.id}` ? '触发中…' : '立即执行'}
                      </button>
                      <button className="btn sm" onClick={() => toggle(t)}>{t.enabled ? '停用' : '启用'}</button>
                      <button className="btn sm" onClick={() => openEdit(t)}>编辑</button>
                      <button className="btn sm danger" onClick={() => setConfirm(t)}>删</button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      {editing && (
        <Card title={editing.id ? `编辑任务 #${editing.id}` : '新建定时任务'}>
          <div className="row">
            <Field label="任务名称">
              <input value={editing.name} onChange={(e) => set({ name: e.target.value })} placeholder="如：核心链路夜间回归" />
            </Field>
            <Field label="cron 表达式" hint={cronText || '分 时 日 月 周'}>
              <input className="mono" value={editing.cron} onChange={(e) => set({ cron: e.target.value })} />
            </Field>
            <Field label="执行策略">
              <select value={editing.strategy} onChange={(e) => set({ strategy: e.target.value })}>
                <option value="serial">串行（一台设备依次跑）</option>
                <option value="parallel">并行（多设备分组同时跑）</option>
              </select>
            </Field>
          </div>

          <div className="row" style={{ marginTop: 8 }}>
            {PRESETS.map(([c, l]) => (
              <button key={c} className="btn sm" onClick={() => set({ cron: c })}>{l}</button>
            ))}
          </div>

          <div className="row" style={{ marginTop: 12 }}>
            <Field label="指定设备" hint="留空用当前在线设备">
              <DeviceSelect devices={devices} value={editing.serial} onChange={(v) => set({ serial: v })} />
            </Field>
            <Field label="覆盖环境" hint="留空用场景自己绑定的环境">
              <EnvSelect envs={envs} value={editing.envId} onChange={(v) => set({ envId: v })} />
            </Field>
            <Field label="通知渠道">
              <select value={editing.webhookKind} onChange={(e) => set({ webhookKind: e.target.value })}>
                <option value="feishu">飞书</option>
                <option value="dingtalk">钉钉</option>
                <option value="custom">自定义 JSON</option>
              </select>
            </Field>
          </div>

          <div className="row" style={{ marginTop: 12, alignItems: 'flex-end' }}>
            <Field label="Webhook 地址" hint="留空则不通知">
              <input className="mono" value={editing.webhook} onChange={(e) => set({ webhook: e.target.value })}
                placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/xxxx" />
            </Field>
            <button className="btn" disabled={busy === 'hook' || !editing.webhook} onClick={testHook}>
              {busy === 'hook' ? '发送中…' : '发条测试消息'}
            </button>
          </div>

          <div className="sub" style={{ margin: '16px 0 8px' }}>
            选择要执行的场景 · 已选 {editing.scenarioIds.length} 个
          </div>
          {!scenarios.length ? (
            <div className="empty">还没有场景，先去录制或导入</div>
          ) : (
            <div style={{ maxHeight: 260, overflow: 'auto', border: '1px solid var(--border)', borderRadius: 8, padding: 10 }}>
              {scenarios.map((s) => (
                <label key={s.id} className="checkline" style={{ padding: '4px 0' }}>
                  <input type="checkbox" checked={editing.scenarioIds.includes(s.id)} onChange={() => toggleScenario(s.id)} />
                  {s.name}
                  <span className="muted" style={{ fontSize: 12 }}>
                    {s.module ? ` · ${s.module}` : ''} · {s.step_count} 步
                  </span>
                  {s.pending_count ? <span className="tag warn">{s.pending_count} 待确认</span> : null}
                </label>
              ))}
            </div>
          )}

          <div className="sub" style={{ margin: '16px 0 8px' }}>
            选择要执行的任务（目标驱动）· 已选 {editing.missionIds.length} 个
            <span className="muted" style={{ fontWeight: 400 }}>
              　有轨迹的任务会走回放，没轨迹或回放失败才唤起 agent 重新找路
            </span>
          </div>
          {!missions.length ? (
            <div className="empty">还没有任务，去「测试任务」写一句目标就能建</div>
          ) : (
            <div style={{ maxHeight: 220, overflow: 'auto', border: '1px solid var(--border)', borderRadius: 8, padding: 10 }}>
              {missions.map((m) => (
                <label key={m.id} className="checkline" style={{ padding: '4px 0' }}>
                  <input type="checkbox" checked={editing.missionIds.includes(m.id)} onChange={() => toggleMission(m.id)} />
                  {m.name}
                  <span className="muted" style={{ fontSize: 12 }}>
                    {m.module ? ` · ${m.module}` : ''} · {m.acceptance?.length || 0} 条验收
                  </span>
                  {m.trace_version
                    ? <span className="tag ok">轨迹 v{m.trace_version}</span>
                    : <span className="tag warn">未探明，首次会调用大模型</span>}
                </label>
              ))}
            </div>
          )}

          <label className="checkline" style={{ marginTop: 12 }}>
            <input type="checkbox" checked={editing.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
            启用（关掉后不会被定时触发，但可以手动「立即执行」）
          </label>

          <div className="row" style={{ marginTop: 16, justifyContent: 'flex-end' }}>
            <button className="btn" onClick={() => setEditing(null)}>取消</button>
            <button className="btn primary" disabled={busy === 'save'} onClick={save}>
              {busy === 'save' ? '保存中…' : '保存任务'}
            </button>
          </div>
        </Card>
      )}

      <Confirm text={confirm ? `删除定时任务「${confirm.name}」？` : ''} onOk={() => del(confirm.id)} onCancel={() => setConfirm(null)} />
    </>
  );
}
