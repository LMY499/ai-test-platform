import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';
import { Card, Stat, StatusTag, ErrorBar } from '../components.jsx';

export default function Overview() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const load = () => api.get('/overview').then(setData).catch((e) => setError(e.message));
    load();
    const t = setInterval(load, 10000);
    return () => clearInterval(t);
  }, []);

  const ready = [
    ['接入文本模型', data?.llmConfigured, '/settings', '生成用例、失败归因、探索决策都要用'],
    ['接入视觉模型', data?.visionReady, '/settings', '可选。开了才能做视觉验收和截图判读'],
    ['本机 adb 可用', data?.adbAvailable, '/devices', '真机执行的前提'],
    ['建好测试环境', !!data?.envs, '/envs', '账号密码和变量放在环境里，用例不写死'],
    ['有可执行场景', !!data?.scenarios, '/case-gen', '导入你自己的用例，或让 AI 生成'],
  ];

  return (
    <>
      <ErrorBar error={error} onClose={() => setError('')} />

      <div className="grid c4" style={{ marginBottom: 16 }}>
        <Stat n={data?.missions ?? '-'} l="Agent 任务" />
        <Stat n={data?.traces ?? '-'} l="已固化轨迹" color="var(--ok)" />
        <Stat n={data?.replayed ?? '-'} l="轨迹回放通过" color="var(--ok)" />
        <Stat n={data?.scenarios ?? '-'} l="业务场景" />
      </div>
      <div className="grid c4" style={{ marginBottom: 16 }}>
        <Stat n={data?.steps ?? '-'} l="步骤总数" />
        <Stat n={data?.passed ?? '-'} l="执行通过" color="var(--ok)" />
        <Stat n={data?.failed ?? '-'} l="执行失败" color="var(--fail)" />
        <Stat n={data?.envs ?? '-'} l="环境" />
      </div>
      <div className="grid c4" style={{ marginBottom: 16 }}>
        <Stat n={data?.commons ?? '-'} l="公共场景" />
        <Stat n={data?.batches ?? '-'} l="执行批次" />
        <Stat n={data?.tasks ?? '-'} l="启用中的定时任务" />
        <Stat n={data?.pending ?? '-'} l="待人工确认的步骤" color={data?.pending ? 'var(--warn)' : undefined} />
      </div>

      {data && !data.llmConfigured && (
        <div className="err">
          还没有配置文本模型 API Key，AI 生成用例、失败归因、智能测试都无法运行。请先到{' '}
          <Link to="/settings" style={{ textDecoration: 'underline' }}>系统设置</Link> 填写。
        </div>
      )}

      {!!data?.pending && (
        <div className="note" style={{ marginBottom: 16 }}>
          有 <b>{data.pending}</b> 个步骤是 AI 自愈或一键修复后改过的，状态为<b>「待确认」</b>。
          自愈从不静默生效，请到 <Link to="/scenarios" style={{ textDecoration: 'underline' }}>场景管理</Link> 里逐个核对，确认后用例才算稳定。
        </div>
      )}

      <div className="grid c2">
        <Card title="开工前的五件事" sub="全绿了才能放心让 AI 自己跑">
          <table>
            <tbody>
              {ready.map(([label, okFlag, to, hint]) => (
                <tr key={label}>
                  <th style={{ width: 130 }}>
                    <Link to={to} style={{ color: 'var(--brand)' }}>{label}</Link>
                  </th>
                  <td style={{ width: 70 }}>
                    {data == null ? '…' : okFlag ? <span className="tag ok">就绪</span> : <span className="tag warn">待办</span>}
                  </td>
                  <td className="muted">{hint}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>

        <Card title="平台怎么用" sub="全流程在你本机执行，模型只看到控件文本和截图">
          <div className="note">
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              <li><b>环境管理</b>：把账号密码、URL、变量按「测试/预发/生产」分开存。生产环境会被拦。</li>
              <li><b>测试任务（Agent）</b>：只写「目标 + 验收标准」，第一次由 agent 看屏自己找路，跑通后固化成轨迹，复跑直接回放，不烧 token。<b>推荐从这里开始。</b></li>
              <li><b>场景管理</b>：需要精确控制每一步时用。登录这类重复前置抽成公共场景，别处直接引用。</li>
              <li><b>录制拾取</b>：投屏点一下真机就录一步，选择器优先 resource-id，抓不到控件才退到相对坐标。</li>
              <li><b>用例导入 / AI 生成</b>：先导入你已有的用例，再让 AI 补断言和边界；生成的都要人工过一遍。</li>
              <li><b>智能测试</b>：AI 自己探索 App、归纳测试点、并发生成场景，把 0 变成 1。</li>
              <li><b>执行与报告</b>：失败自动归因（缺陷 / 用例过期 / 环境），用例过期可一键修复并重跑验证。</li>
              <li><b>定时任务</b>：夜里按 cron 跑回归，结果推飞书或钉钉群。</li>
            </ul>
          </div>
        </Card>
      </div>

      <Card
        title="最近执行批次"
        right={<><Link className="btn sm" to="/scenarios">去执行</Link><Link className="btn sm" to="/reports">全部报告</Link></>}
      >
        {!data?.recentBatches?.length ? (
          <div className="empty">还没有执行记录，去「场景管理」勾几个场景跑一批</div>
        ) : (
          <table>
            <thead>
              <tr>
                <th>批次</th><th style={{ width: 150 }}>包名</th><th style={{ width: 90 }}>结果</th>
                <th style={{ width: 140 }}>通过/失败/总数</th><th style={{ width: 170 }}>时间</th>
              </tr>
            </thead>
            <tbody>
              {data.recentBatches.map((b) => (
                <tr key={b.id}>
                  <td>
                    <Link to={`/reports/${b.id}`} style={{ color: 'var(--brand)' }}>{b.name}</Link>
                    {b.live && <span className="tag run" style={{ marginLeft: 6 }}>进行中</span>}
                  </td>
                  <td className="mono">{b.package_name || '-'}</td>
                  <td><StatusTag status={b.status} /></td>
                  <td>
                    <span style={{ color: 'var(--ok)' }}>{b.passed}</span> /{' '}
                    <span style={{ color: 'var(--fail)' }}>{b.failed}</span> / {b.total}
                  </td>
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
