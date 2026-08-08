import React, { useEffect, useState } from 'react';

export function Card({ title, sub, right, children }) {
  return (
    <div className="card">
      {(title || right) && (
        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: sub ? 0 : 14 }}>
          <div>
            {title && <h2>{title}</h2>}
            {sub && <div className="sub">{sub}</div>}
          </div>
          <div className="row" style={{ gap: 8 }}>{right}</div>
        </div>
      )}
      {children}
    </div>
  );
}

const STATUS = {
  passed: ['ok', '通过'],
  failed: ['fail', '失败'],
  error: ['fail', '异常'],
  running: ['run', '执行中'],
  cancelled: ['warn', '已取消'],
  pending: ['', '待执行'],
  ok: ['ok', '正常'],
  fail: ['fail', '失败'],
  healed: ['warn', '已自愈'],
  skip: ['', '已跳过'],
  pending_confirm: ['warn', '待确认'],
  planned: ['', '已规划'],
  selected: ['run', '已选中'],
  generating: ['run', '生成中'],
  done: ['ok', '完成'],
  test: ['ok', '测试环境'],
  staging: ['warn', '预发环境'],
  prod: ['fail', '生产环境'],
  defect: ['fail', '产品缺陷'],
  script: ['warn', '用例过期'],
  env: ['run', '环境问题'],
  manual: ['', '手动'],
  record: ['', '录制'],
  ai: ['run', 'AI 生成'],
  import: ['run', '导入'],
  smart: ['run', '智能测试'],
  schedule: ['', '定时'],
  blocked: ['warn', '被阻塞'],
  active: ['ok', '生效中'],
  superseded: ['', '已停用'],
  replay: ['ok', '轨迹回放'],
  agent: ['run', 'agent 找路'],
};

export function StatusTag({ status }) {
  const [cls, label] = STATUS[status] || ['', status || '-'];
  return <span className={`tag ${cls}`}>{label}</span>;
}

export function Stat({ n, l, color }) {
  return (
    <div className="stat">
      <div className="n" style={color ? { color } : undefined}>{n}</div>
      <div className="l">{l}</div>
    </div>
  );
}

export function ErrorBar({ error, onClose }) {
  if (!error) return null;
  return (
    <div className="err" onClick={onClose} style={{ cursor: onClose ? 'pointer' : undefined }}>
      {String(error)}
    </div>
  );
}

/** 成功/提示条，3 秒自动消失 */
export function Toast({ text, onClose }) {
  useEffect(() => {
    if (!text) return undefined;
    const t = setTimeout(() => onClose?.(), 3000);
    return () => clearTimeout(t);
  }, [text, onClose]);
  if (!text) return null;
  return <div className="okbar" onClick={onClose}>{text}</div>;
}

export function Shot({ url, alt }) {
  const [open, setOpen] = useState(false);
  if (!url) return null;
  return (
    <>
      <img src={url} alt={alt || 'screenshot'} onClick={() => setOpen(true)} loading="lazy" />
      {open && (
        <div className="shot-modal" onClick={() => setOpen(false)}>
          <img src={url} alt={alt || 'screenshot'} />
        </div>
      )}
    </>
  );
}

export const ACTION_LABEL = {
  launch: '启动应用',
  tap: '点击',
  long_press: '长按',
  input: '输入',
  swipe: '滑动',
  key: '按键',
  wait: '等待',
  assert: '文本断言',
  assert_visual: '视觉验收',
  ref: '引用公共场景',
  if: '条件判断',
  loop: '循环',
  shell: 'Shell 命令',
  finish: '结束判定',
  dump: '读取界面',
  decide: 'agent 决策',
  fallback: '降级重规划',
};

const DIR_LABEL = { up: '向上', down: '向下', left: '向左', right: '向右' };

export function actionText(a = {}) {
  const name = ACTION_LABEL[a.action] || a.action || '操作';
  const extra = [
    a.value || '',
    DIR_LABEL[a.direction] || a.direction || '',
    a.contains?.length ? `包含「${a.contains.join('、')}」` : '',
    a.notContains?.length ? `不含「${a.notContains.join('、')}」` : '',
    a.prompt || '',
    a.confidence !== undefined ? `置信度 ${a.confidence}` : '',
    a.verdict || '',
  ]
    .filter(Boolean)
    .join(' ');
  return extra ? `${name} ${extra}` : name;
}

/** 选择器摘要：text=登录 / resId=btn_ok，末尾标注备选个数 */
export function selectorText(sel = {}) {
  const one = (r) => (r?.by ? `${r.by}=${r.value}${r.index ? `[${r.index}]` : ''}` : '');
  const p = one(sel.primary);
  if (!p) return '';
  const n = (sel.fallbacks || []).filter((r) => r?.by).length;
  return n ? `${p}（+${n} 个备选）` : p;
}

export function StepList({ steps = [] }) {
  if (!steps.length) return <div className="empty">暂无执行步骤</div>;
  return (
    <div className="steps">
      {steps.map((s) => (
        <div key={s.id ?? s.idx} className={`step ${s.result === 'fail' ? 'fail' : ''} ${s.result === 'healed' ? 'healed' : ''}`}>
          <div className="idx">{s.idx}</div>
          <div className="body">
            <div className="act">
              {s.name ? <span>{s.name}</span> : null}
              <span className="muted" style={{ fontWeight: 400 }}>
                {s.name ? ' · ' : ''}{actionText(s.action)}
              </span>
              {s.result && s.result !== 'ok' ? <> <StatusTag status={s.result} /></> : null}
            </div>
            {s.target && <div className="th mono">{s.target}</div>}
            {s.thought && <div className="th">{s.thought}</div>}
            {s.message && (
              <div className="th" style={{ color: s.result === 'fail' ? 'var(--fail)' : 'var(--muted)' }}>
                {s.message}
              </div>
            )}
            {s.duration ? <div className="th mono">{(s.duration / 1000).toFixed(1)}s</div> : null}
          </div>
          <Shot url={s.screenshot} alt={`step-${s.idx}`} />
        </div>
      ))}
    </div>
  );
}

/** 设备选择下拉，多处复用 */
export function DeviceSelect({ devices = [], value, onChange, allowEmpty = true }) {
  return (
    <select value={value || ''} onChange={(e) => onChange(e.target.value)}>
      {allowEmpty && <option value="">默认设备（唯一在线设备）</option>}
      {devices.map((d) => (
        <option key={d.serial} value={d.serial}>
          {d.serial} {d.model ? `· ${d.model}` : ''} {d.state !== 'device' ? `(${d.state})` : ''}
        </option>
      ))}
    </select>
  );
}

export function EnvSelect({ envs = [], value, onChange, allowEmpty = true }) {
  return (
    <select value={value ?? ''} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}>
      {allowEmpty && <option value="">不绑定环境</option>}
      {envs.map((e) => (
        <option key={e.id} value={e.id}>
          {e.name}（{e.kind === 'test' ? '测试' : e.kind === 'staging' ? '预发' : '生产'}）
        </option>
      ))}
    </select>
  );
}

export function Field({ label, hint, children }) {
  return (
    <label className="field">
      <span>{label}{hint ? <span className="muted"> · {hint}</span> : null}</span>
      {children}
    </label>
  );
}

export function Confirm({ text, onOk, onCancel }) {
  if (!text) return null;
  return (
    <div className="shot-modal" style={{ cursor: 'default' }} onClick={onCancel}>
      <div className="card" style={{ maxWidth: 420, margin: 0 }} onClick={(e) => e.stopPropagation()}>
        <div style={{ marginBottom: 16 }}>{text}</div>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="btn" onClick={onCancel}>取消</button>
          <button className="btn danger" onClick={onOk}>确定</button>
        </div>
      </div>
    </div>
  );
}
