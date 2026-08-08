import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';
import { Card, ErrorBar, StatusTag } from '../components.jsx';

const TRIGGER = { manual: '手动', schedule: '定时', api: 'API' };

export default function Reports() {
  const [batches, setBatches] = useState(null);
  const [error, setError] = useState('');

  const load = () => api.get('/batches').then(setBatches).catch((e) => setError(e.message));
  useEffect(() => {
    load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, []);

  return (
    <>
      <ErrorBar error={error} onClose={() => setError('')} />
      <Card
        title="执行批次"
        sub="每次批量执行是一个批次，点进去看每个场景/任务的步骤截图、验收核对、失败归因和一键修复"
        right={
          <>
            <Link className="btn sm" to="/scenarios">去执行场景</Link>
            <Link className="btn sm" to="/missions">去执行任务</Link>
            <button className="btn sm" onClick={load}>刷新</button>
          </>
        }
      >
        {batches == null ? (
          <div className="empty">加载中…</div>
        ) : !batches.length ? (
          <div className="empty">还没有执行记录，去「场景管理」勾几个场景跑一批</div>
        ) : (
          <table>
            <thead>
              <tr>
                <th style={{ width: 50 }}>#</th>
                <th>批次名称</th>
                <th style={{ width: 110 }}>内容</th>
                <th style={{ width: 150 }}>包名</th>
                <th style={{ width: 140 }}>设备</th>
                <th style={{ width: 60 }}>触发</th>
                <th style={{ width: 90 }}>结果</th>
                <th style={{ width: 130 }}>通过率</th>
                <th style={{ width: 80 }}>自愈</th>
                <th style={{ width: 150 }}>开始时间</th>
              </tr>
            </thead>
            <tbody>
              {batches.map((b) => (
                <tr key={b.id}>
                  <td className="mono">{b.id}</td>
                  <td>
                    <Link to={`/reports/${b.id}`} style={{ color: 'var(--brand)' }}>{b.name}</Link>
                    {b.live && <span className="tag run" style={{ marginLeft: 6 }}>进行中</span>}
                  </td>
                  <td className="muted" style={{ fontSize: 12 }}>
                    {(b.scenario_ids || []).length ? <div>{b.scenario_ids.length} 场景</div> : null}
                    {(b.mission_ids || []).length ? <div>{b.mission_ids.length} 任务</div> : null}
                  </td>
                  <td className="mono">{b.package_name || '-'}</td>
                  <td className="mono">{b.serial || '-'}</td>
                  <td className="muted">{TRIGGER[b.trigger] || b.trigger}</td>
                  <td><StatusTag status={b.status} /></td>
                  <td>
                    {b.total ? `${Math.round((b.passed / b.total) * 100)}%` : '-'}
                    <span className="muted"> ({b.passed}/{b.total})</span>
                  </td>
                  <td>{b.healed ? <span className="tag warn">{b.healed} 步</span> : <span className="muted">-</span>}</td>
                  <td className="muted">{new Date(b.created_at).toLocaleString('zh-CN')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </>
  );
}
