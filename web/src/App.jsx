import React from 'react';
import { NavLink, Route, Routes, Navigate, useLocation } from 'react-router-dom';
import Overview from './pages/Overview.jsx';
import Devices from './pages/Devices.jsx';
import Envs from './pages/Envs.jsx';
import Scenarios from './pages/Scenarios.jsx';
import ScenarioEditor from './pages/ScenarioEditor.jsx';
import Missions from './pages/Missions.jsx';
import MissionDetail from './pages/MissionDetail.jsx';
import Recorder from './pages/Recorder.jsx';
import CaseGen from './pages/CaseGen.jsx';
import Smart from './pages/Smart.jsx';
import Tasks from './pages/Tasks.jsx';
import Reports from './pages/Reports.jsx';
import ReportDetail from './pages/ReportDetail.jsx';
import Settings from './pages/Settings.jsx';

const NAV = [
  { to: '/overview', label: '概览', icon: '◎' },
  { to: '/envs', label: '环境管理', icon: '◈' },
  { to: '/missions', label: '测试任务（Agent）', icon: '◆' },
  { to: '/scenarios', label: '场景管理', icon: '☰' },
  { to: '/case-gen', label: '用例设计 / 导入', icon: '✎' },
  { to: '/smart', label: '智能测试', icon: '⚡' },
  { to: '/reports', label: '测试报告', icon: '▦' },
  { to: '/tasks', label: '定时任务', icon: '⏱' },
  { to: '/devices', label: '设备管理', icon: '▤' },
  { to: '/settings', label: '系统设置', icon: '⚙' },
];

// 侧边栏没有入口但需要标题的页面
const EXTRA_TITLES = { '/record': '投屏录制' };

const TITLES = { ...Object.fromEntries(NAV.map((n) => [n.to, n.label])), ...EXTRA_TITLES };

export default function App() {
  return (
    <div className="app">
      <aside className="sidebar">
        <div className="logo">
          <span>⚡</span> Pathfinder
        </div>
        <nav className="nav">
          {NAV.map((n) => (
            <NavLink key={n.to} to={n.to} className={({ isActive }) => (isActive ? 'active' : '')}>
              <span style={{ width: 16, textAlign: 'center' }}>{n.icon}</span>
              {n.label}
            </NavLink>
          ))}
        </nav>
        <div className="sidebar-foot">
          大模型驱动 · adb 真机执行
          <br />
          本地部署，数据不外传
        </div>
      </aside>

      <main className="main">
        <Header titles={TITLES} />
        <div className="content">
          <Routes>
            <Route path="/" element={<Navigate to="/overview" replace />} />
            <Route path="/overview" element={<Overview />} />
            <Route path="/envs" element={<Envs />} />
            <Route path="/missions" element={<Missions />} />
            <Route path="/missions/:id" element={<MissionDetail />} />
            <Route path="/scenarios" element={<Scenarios />} />
            <Route path="/scenarios/:id" element={<ScenarioEditor />} />
            <Route path="/record/:scenarioId" element={<Recorder />} />
            <Route path="/case-gen" element={<CaseGen />} />
            <Route path="/smart" element={<Smart />} />
            <Route path="/tasks" element={<Tasks />} />
            <Route path="/reports" element={<Reports />} />
            <Route path="/reports/:batchId" element={<ReportDetail />} />
            <Route path="/devices" element={<Devices />} />
            <Route path="/settings" element={<Settings />} />
            <Route path="*" element={<div className="empty">页面不存在</div>} />
          </Routes>
        </div>
      </main>
    </div>
  );
}

function Header({ titles }) {
  const { pathname } = useLocation();
  const path = `/${pathname.split('/')[1] || 'overview'}`;
  return (
    <div className="topbar">
      <h1>{titles[path] || '测试报告'}</h1>
      <div className="spacer" />
      <span className="muted mono">localhost:8787</span>
    </div>
  );
}
