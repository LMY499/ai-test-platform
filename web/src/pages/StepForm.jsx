import React from 'react';
import { Card, Field } from '../components.jsx';

const BY = ['resId', 'text', 'textContains', 'desc', 'cls', 'xpath'];
const BY_LABEL = {
  resId: 'resource-id（最稳）',
  text: '文本完全相等',
  textContains: '文本包含',
  desc: 'content-desc 描述',
  cls: '控件类型 + 序号',
  xpath: '简化 XPath',
};
const ACTIONS = [
  ['tap', '点击控件'],
  ['long_press', '长按控件'],
  ['input', '输入文本'],
  ['swipe', '滑动屏幕'],
  ['key', '系统按键'],
  ['wait', '等待'],
  ['launch', '启动/重启 App'],
  ['assert', '文本断言'],
  ['assert_visual', '视觉验收'],
  ['ref', '引用公共场景'],
  ['if', '条件判断'],
  ['loop', '循环'],
];
const NEED_SELECTOR = ['tap', 'long_press', 'input'];

const listStr = (arr) => (arr || []).join('、');
const strList = (s) => String(s || '').split(/[、,，\n]/).map((x) => x.trim()).filter(Boolean);

/** 步骤编辑表单：主选择器 + 备选选择器 + 动作参数 */
export default function StepForm({ step, setStep, commons = [], onSave, onCancel, busy }) {
  const set = (patch) => setStep({ ...step, ...patch });
  const setSel = (patch) => set({ selector: { ...(step.selector || {}), ...patch } });
  const setOpt = (patch) => set({ options: { ...(step.options || {}), ...patch } });
  const setAssert = (patch) => set({ assertion: { ...(step.assertion || {}), ...patch } });

  const primary = step.selector?.primary || { by: 'text', value: '' };
  const fallbacks = step.selector?.fallbacks || [];
  const needSel = NEED_SELECTOR.includes(step.action);

  const setFb = (i, patch) =>
    setSel({ fallbacks: fallbacks.map((f, k) => (k === i ? { ...f, ...patch } : f)) });

  return (
    <Card title={step.id ? `编辑步骤 #${step.idx}` : '添加步骤'}>
      <div className="row">
        <Field label="步骤说明" hint="报告里展示，写清这一步在做什么">
          <input value={step.name || ''} onChange={(e) => set({ name: e.target.value })} placeholder="如 点击首页搜索框" />
        </Field>
        <Field label="动作">
          <select value={step.action} onChange={(e) => set({ action: e.target.value })}>
            {ACTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </Field>
        <Field label="失败处理">
          <select
            value={step.options?.optional ? 'skip' : 'fail'}
            onChange={(e) => setOpt({ optional: e.target.value === 'skip' })}
          >
            <option value="fail">失败则中断（默认）</option>
            <option value="skip">可选步骤，找不到就跳过</option>
          </select>
        </Field>
        <Field label="超时(ms)" hint="留空用默认 8000">
          <input type="number" value={step.options?.timeout || ''} onChange={(e) => setOpt({ timeout: e.target.value ? Number(e.target.value) : undefined })} />
        </Field>
      </div>

      {needSel && (
        <>
          <div className="sub" style={{ margin: '14px 0 8px' }}>
            主选择器 <span className="muted">· 定位不到时会自动按备选顺序重试，全都失败才交给 AI 自愈</span>
          </div>
          <div className="row">
            <Field label="定位方式">
              <select value={primary.by} onChange={(e) => setSel({ primary: { ...primary, by: e.target.value } })}>
                {BY.map((b) => <option key={b} value={b}>{BY_LABEL[b]}</option>)}
              </select>
            </Field>
            <Field label="定位值">
              <input className="mono" value={primary.value || ''} onChange={(e) => setSel({ primary: { ...primary, value: e.target.value } })}
                placeholder={primary.by === 'resId' ? 'com.app:id/btn_login' : '登录'} />
            </Field>
            {primary.by === 'cls' && (
              <Field label="第几个" hint="从 0 开始">
                <input type="number" min="0" value={primary.index || 0} onChange={(e) => setSel({ primary: { ...primary, index: Number(e.target.value) } })} />
              </Field>
            )}
          </div>

          {fallbacks.map((f, i) => (
            <div className="row" key={i} style={{ marginTop: 8 }}>
              <Field label={`备选 ${i + 1}`}>
                <select value={f.by} onChange={(e) => setFb(i, { by: e.target.value })}>
                  {BY.map((b) => <option key={b} value={b}>{BY_LABEL[b]}</option>)}
                </select>
              </Field>
              <Field label="定位值">
                <input className="mono" value={f.value || ''} onChange={(e) => setFb(i, { value: e.target.value })} />
              </Field>
              <Field label=" ">
                <button className="btn" onClick={() => setSel({ fallbacks: fallbacks.filter((_, k) => k !== i) })}>删除备选</button>
              </Field>
            </div>
          ))}
          {fallbacks.length < 4 && (
            <button className="btn sm" style={{ marginTop: 8 }} onClick={() => setSel({ fallbacks: [...fallbacks, { by: 'textContains', value: '' }] })}>
              + 添加备选选择器
            </button>
          )}
        </>
      )}

      {step.action === 'input' && (
        <div className="row" style={{ marginTop: 14 }}>
          <Field label="输入内容" hint="可用 ${username} ${password} 等变量">
            <input value={step.value || ''} onChange={(e) => set({ value: e.target.value })} placeholder="${username}" />
          </Field>
        </div>
      )}

      {step.action === 'launch' && (
        <div className="row" style={{ marginTop: 14 }}>
          <Field label="包名" hint="留空用场景包名">
            <input className="mono" value={step.value || ''} onChange={(e) => set({ value: e.target.value })} />
          </Field>
          <Field label="启动方式">
            <select value={step.options?.restart ? '1' : '0'} onChange={(e) => setOpt({ restart: e.target.value === '1' })}>
              <option value="0">直接拉起（保留登录态）</option>
              <option value="1">先强杀再启动</option>
            </select>
          </Field>
        </div>
      )}

      {step.action === 'swipe' && (
        <div className="row" style={{ marginTop: 14 }}>
          <Field label="滑动方向">
            <select value={step.options?.direction || 'up'} onChange={(e) => setOpt({ direction: e.target.value })}>
              <option value="up">向上（看下面的内容）</option>
              <option value="down">向下</option>
              <option value="left">向左</option>
              <option value="right">向右</option>
            </select>
          </Field>
        </div>
      )}

      {step.action === 'key' && (
        <div className="row" style={{ marginTop: 14 }}>
          <Field label="按键">
            <select value={step.value || 'back'} onChange={(e) => set({ value: e.target.value })}>
              <option value="back">返回</option>
              <option value="home">Home</option>
              <option value="enter">回车 / 确认</option>
            </select>
          </Field>
        </div>
      )}

      {step.action === 'wait' && (
        <div className="row" style={{ marginTop: 14 }}>
          <Field label="等待秒数" hint="1-10">
            <input type="number" min="1" max="10" value={step.options?.seconds || 2} onChange={(e) => setOpt({ seconds: Number(e.target.value) })} />
          </Field>
        </div>
      )}

      {(step.action === 'assert' || step.action === 'if') && (
        <>
          <div className="row" style={{ marginTop: 14 }}>
            <Field label="页面应包含" hint="多个用、分隔">
              <input value={listStr(step.assertion?.contains)} onChange={(e) => setAssert({ contains: strList(e.target.value) })} placeholder="订单提交成功、我的订单" />
            </Field>
            <Field label="页面不应包含">
              <input value={listStr(step.assertion?.notContains)} onChange={(e) => setAssert({ notContains: strList(e.target.value) })} placeholder="网络错误、加载失败" />
            </Field>
            {step.action === 'if' && (
              <Field label="不满足时跳过几步">
                <input type="number" min="1" value={step.options?.thenSkip || 1} onChange={(e) => setOpt({ thenSkip: Number(e.target.value) })} />
              </Field>
            )}
          </div>
          <div className="row" style={{ marginTop: 12 }}>
            <Field label="限定控件（可选）" hint="只在这个控件里校验，避免整页误判">
              <select value={step.assertion?.scope?.by || ''}
                onChange={(e) => setAssert({ scope: e.target.value ? { by: e.target.value, value: step.assertion?.scope?.value || '' } : undefined })}>
                <option value="">整页校验</option>
                <option value="resId">resource-id</option>
                <option value="text">文本精确</option>
                <option value="textContains">文本包含</option>
                <option value="desc">描述</option>
                <option value="cls">类名</option>
              </select>
            </Field>
            {!!step.assertion?.scope?.by && (
              <Field label="控件特征值">
                <input className="mono" value={step.assertion?.scope?.value || ''}
                  onChange={(e) => setAssert({ scope: { ...step.assertion.scope, value: e.target.value } })}
                  placeholder="result" />
              </Field>
            )}
            {!!step.assertion?.scope?.by && (
              <Field label="第几个" hint="同名控件多个时（如历史列表）从 0 开始，留空=任意一个满足即通过">
                <input type="number" min="0" value={step.assertion?.scope?.index ?? ''}
                  onChange={(e) => setAssert({ scope: { ...step.assertion.scope, index: e.target.value === '' ? undefined : Number(e.target.value) } })} />
              </Field>
            )}
            <Field label="取值精确等于（可选）" hint="配合限定控件使用，忽略空格和千分位">
              <input value={step.assertion?.equals || ''} onChange={(e) => setAssert({ equals: e.target.value })} placeholder="7" />
            </Field>
          </div>
          <div className="muted" style={{ marginTop: 6, fontSize: 12 }}>
            整页校验只看「页面上有没有这段文字」，键盘、历史记录里的同样文字也会算命中。
            要断言某个结果的准确值，请限定控件再填精确等于；同名控件被列表复用时（历史记录常见）还要填「第几个」。
          </div>
        </>
      )}

      {step.action === 'assert_visual' && (
        <>
          <div className="row" style={{ marginTop: 14 }}>
            <Field label="验收要求" hint="交给视觉模型判断，需在系统设置里配置视觉模型">
              <textarea value={step.assertion?.prompt || ''} onChange={(e) => setAssert({ prompt: e.target.value })}
                placeholder="首页图表正常渲染，无空数据、无报错弹窗、无布局错乱" style={{ minHeight: 60 }} />
            </Field>
            <Field label="最低置信度" hint="低于该值不判失败，只记疑点">
              <input type="number" step="0.05" min="0.3" max="0.95" value={step.assertion?.minConfidence ?? 0.7}
                onChange={(e) => setAssert({ minConfidence: Number(e.target.value) })} />
            </Field>
          </div>
          <div className="note" style={{ marginTop: 10 }}>
            视觉验收只在<b>模型足够确定</b>时才判失败——置信度不够时会把疑点写进报告，避免模型幻觉把好用例判成 bug。
          </div>
        </>
      )}

      {step.action === 'ref' && (
        <div className="row" style={{ marginTop: 14 }}>
          <Field label="引用哪个公共场景" hint="执行时原地展开，改公共场景全部生效">
            <select value={step.options?.refScenarioId || ''} onChange={(e) => setOpt({ refScenarioId: Number(e.target.value) })}>
              <option value="">请选择</option>
              {commons.map((c) => <option key={c.id} value={c.id}>{c.name}（{c.step_count} 步）</option>)}
            </select>
          </Field>
        </div>
      )}

      {step.action === 'loop' && (
        <div className="row" style={{ marginTop: 14 }}>
          <Field label="循环后面几步">
            <input type="number" min="1" value={step.options?.count || 1} onChange={(e) => setOpt({ count: Number(e.target.value) })} />
          </Field>
          <Field label="重复次数" hint="最多 20">
            <input type="number" min="1" max="20" value={step.options?.times || 2} onChange={(e) => setOpt({ times: Number(e.target.value) })} />
          </Field>
        </div>
      )}

      <div className="row" style={{ marginTop: 16, justifyContent: 'flex-end' }}>
        <button className="btn" onClick={onCancel}>取消</button>
        <button className="btn primary" disabled={busy} onClick={onSave}>{busy ? '保存中…' : '保存步骤'}</button>
      </div>
    </Card>
  );
}
