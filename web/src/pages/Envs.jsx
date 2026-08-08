import React, { useEffect, useState } from 'react';
import { api } from '../api.js';
import { Card, ErrorBar, Toast, StatusTag, Field, Confirm } from '../components.jsx';

const EMPTY = { name: '', packageName: '', username: '', password: '', kind: 'test', note: '', variables: {} };

/** 变量 KV 编辑：内部用数组，保存时转对象 */
function kvToRows(obj = {}) {
  const rows = Object.entries(obj).map(([k, v]) => ({ k, v: String(v) }));
  return rows.length ? rows : [{ k: '', v: '' }];
}
const rowsToKv = (rows) =>
  Object.fromEntries(rows.filter((r) => r.k.trim()).map((r) => [r.k.trim(), r.v]));

export default function Envs() {
  const [envs, setEnvs] = useState([]);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [editing, setEditing] = useState(null); // null | {id?, ...}
  const [rows, setRows] = useState(kvToRows());
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(null);

  const load = () => api.get('/envs').then(setEnvs).catch((e) => setError(e.message));
  useEffect(() => { load(); }, []);

  const openNew = () => { setEditing({ ...EMPTY }); setRows(kvToRows()); };
  const openEdit = (e) => {
    setEditing({
      id: e.id, name: e.name, packageName: e.package_name, username: e.username,
      password: '', kind: e.kind, note: e.note || '',
    });
    setRows(kvToRows(e.variables));
  };

  const save = async () => {
    if (!editing.name.trim()) return setError('请填写环境名称');
    setBusy(true);
    try {
      const body = { ...editing, variables: rowsToKv(rows) };
      // 密码留空表示不改动，避免编辑时把已存的密码清掉
      if (editing.id && !body.password) delete body.password;
      if (editing.id) await api.put(`/envs/${editing.id}`, body);
      else await api.post('/envs', body);
      setEditing(null);
      setMsg('已保存');
      load();
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  };

  const del = async (id) => {
    setConfirm(null);
    try { await api.del(`/envs/${id}`); setMsg('已删除'); load(); }
    catch (e) { setError(e.message); }
  };

  return (
    <>
      <ErrorBar error={error} onClose={() => setError('')} />
      <Toast text={msg} onClose={() => setMsg('')} />

      <div className="note" style={{ marginBottom: 16 }}>
        环境把<b>账号密码</b>和<b>变量</b>从用例里抽出来：场景步骤写 <code className="mono">{'${username}'}</code>、<code className="mono">{'${password}'}</code>，
        换环境不用改用例。变量优先级 <b>运行时 &gt; 场景 &gt; 环境</b>。
        标记为<b>生产环境</b>的会被默认拦截执行——AI 会真实点击下单、删除等按钮，只有显式确认才能跑。
      </div>

      <Card
        title="环境列表"
        sub="密码保存后只回显 ****，不会明文返回前端"
        right={<button className="btn primary" onClick={openNew}>新建环境</button>}
      >
        {!envs.length ? (
          <div className="empty">还没有环境，先建一个测试环境</div>
        ) : (
          <table>
            <thead>
              <tr>
                <th>名称</th><th>类型</th><th>包名</th><th>账号</th><th>变量</th><th style={{ width: 130 }}>操作</th>
              </tr>
            </thead>
            <tbody>
              {envs.map((e) => (
                <tr key={e.id}>
                  <td>
                    <b>{e.name}</b>
                    {e.note && <div className="muted" style={{ fontSize: 12 }}>{e.note}</div>}
                  </td>
                  <td><StatusTag status={e.kind} /></td>
                  <td className="mono">{e.package_name || '-'}</td>
                  <td className="mono">{e.username || '-'}{e.password ? ' / ******' : ''}</td>
                  <td className="mono" style={{ fontSize: 12 }}>
                    {Object.keys(e.variables || {}).length
                      ? Object.entries(e.variables).map(([k, v]) => `${k}=${v}`).join('  ')
                      : '-'}
                  </td>
                  <td>
                    <div className="row" style={{ gap: 6 }}>
                      <button className="btn sm" onClick={() => openEdit(e)}>编辑</button>
                      <button className="btn sm danger" onClick={() => setConfirm(e)}>删除</button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      {editing && (
        <Card title={editing.id ? `编辑环境 #${editing.id}` : '新建环境'}>
          <div className="row" style={{ marginBottom: 12 }}>
            <Field label="环境名称">
              <input value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} placeholder="如 测试环境-日常" />
            </Field>
            <Field label="环境类型" hint="生产环境默认禁止执行">
              <select value={editing.kind} onChange={(e) => setEditing({ ...editing, kind: e.target.value })}>
                <option value="test">测试环境</option>
                <option value="staging">预发环境</option>
                <option value="prod">生产环境</option>
              </select>
            </Field>
            <Field label="被测包名" hint="可留空，由场景指定">
              <input className="mono" value={editing.packageName} onChange={(e) => setEditing({ ...editing, packageName: e.target.value })} placeholder="com.example.app" />
            </Field>
          </div>

          <div className="row" style={{ marginBottom: 12 }}>
            <Field label="登录账号" hint="对应 ${username}">
              <input value={editing.username} onChange={(e) => setEditing({ ...editing, username: e.target.value })} />
            </Field>
            <Field label="登录密码" hint={editing.id ? '留空表示不修改' : '对应 ${password}'}>
              <input type="password" value={editing.password} onChange={(e) => setEditing({ ...editing, password: e.target.value })} />
            </Field>
            <Field label="备注">
              <input value={editing.note} onChange={(e) => setEditing({ ...editing, note: e.target.value })} />
            </Field>
          </div>

          <div className="sub" style={{ marginBottom: 8 }}>环境变量</div>
          {rows.map((r, i) => (
            <div className="row" key={i} style={{ marginBottom: 8, alignItems: 'center' }}>
              <input
                className="mono" placeholder="变量名，如 city" value={r.k}
                onChange={(ev) => setRows(rows.map((x, k) => (k === i ? { ...x, k: ev.target.value } : x)))}
              />
              <input
                className="mono" placeholder="变量值" value={r.v}
                onChange={(ev) => setRows(rows.map((x, k) => (k === i ? { ...x, v: ev.target.value } : x)))}
              />
              <button className="btn sm" onClick={() => setRows(rows.length > 1 ? rows.filter((_, k) => k !== i) : kvToRows())}>删除</button>
            </div>
          ))}
          <button className="btn sm" onClick={() => setRows([...rows, { k: '', v: '' }])}>+ 添加变量</button>

          <div className="row" style={{ marginTop: 16, justifyContent: 'flex-end' }}>
            <button className="btn" onClick={() => setEditing(null)}>取消</button>
            <button className="btn primary" disabled={busy} onClick={save}>{busy ? '保存中…' : '保存'}</button>
          </div>
        </Card>
      )}

      <Confirm
        text={confirm ? `删除环境「${confirm.name}」？绑定它的场景会变成未绑定环境。` : ''}
        onOk={() => del(confirm.id)}
        onCancel={() => setConfirm(null)}
      />
    </>
  );
}
