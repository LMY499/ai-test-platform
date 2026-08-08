import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import readXlsxFile from 'read-excel-file/browser';
import { api } from '../api.js';
import { Card, ErrorBar, Toast, Field, DeviceSelect, EnvSelect } from '../components.jsx';

const SAMPLE = `1. 登录成功
   步骤：打开 App → 输入手机号 → 输入密码 → 点击登录
   预期：进入首页，顶部显示用户昵称
2. 搜索商品
   步骤：首页点击搜索框 → 输入「耳机」→ 点击搜索
   预期：结果列表出现「耳机」相关商品，无「暂无数据」`;

const SAMPLE_PRD = `【需求】账户余额提现
用户在「我的钱包」点击「提现」，输入提现金额，选择到账银行卡，点击「确认提现」。
规则：
- 单笔提现最低 10 元、最高 50000 元；余额不足时不可提交。
- 金额只允许两位小数；输入非法字符时禁用「确认提现」按钮。
- 未绑定银行卡时，点击提现先引导去绑卡。
- 提现成功后余额实时扣减，并生成一条「提现中」的流水记录。`;

// 四种用例来源：前两种产出「可直接执行的场景」，后三种产出「可评审的用例文档」
const TABS = [
  { key: 'import', label: '导入我已有的用例', kind: 'scenario' },
  { key: 'ai', label: '让 AI 生成用例', kind: 'scenario' },
  { key: 'excel', label: '从 Excel 导入用例', kind: 'design' },
  { key: 'prd', label: '从 PRD 设计用例', kind: 'design' },
  { key: 'image', label: '从设计图设计用例', kind: 'design' },
];

const TYPE_LABEL = { functional: '功能', boundary: '边界', exception: '异常', ui: '界面' };
const PRIO_TAG = { P0: 'fail', P1: '', P2: 'ok' };

// Excel 导入的列名模板：第一行是表头，后面两行是示例，用户可下载后照着填
const EXCEL_TEMPLATE = [
  ['用例标题', '所属模块', '优先级', '用例类型', '前置条件', '操作步骤', '预期结果'],
  ['登录成功', '登录', 'P0', '功能', '已注册账号', '打开App\n输入手机号\n输入密码\n点击登录', '进入首页，顶部显示用户昵称'],
  ['密码为空拦截', '登录', 'P1', '边界', '无', '打开App\n只输入手机号\n点击登录', '提示「请输入密码」，登录按钮不可点'],
];

// 极简 CSV 解析：支持双引号包裹、引号内逗号/换行、"" 转义。返回行网格（array of arrays）。
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const s = String(text || '').replace(/^﻿/, ''); // 去掉 BOM
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"') {
        if (s[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else field += ch;
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ',') {
      row.push(field); field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += ch;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}

// 下载 Excel 导入模板（CSV，Excel/WPS 都能直接打开、另存为 xlsx）
function downloadExcelTemplate() {
  const csv = EXCEL_TEMPLATE.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\r\n');
  const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = '用例导入模板.csv';
  a.click();
  URL.revokeObjectURL(url);
}

export default function CaseGen() {
  const nav = useNavigate();
  const [tab, setTab] = useState('import');
  const [devices, setDevices] = useState([]);
  const [envs, setEnvs] = useState([]);
  const [form, setForm] = useState({ packageName: '', envId: null, serial: '', probeDevice: false, goal: '', count: 6, content: '' });
  const [design, setDesign] = useState({ prd: '', note: '', count: 8, imageDataUrl: '', imageName: '', excelName: '' });
  const [result, setResult] = useState(null);
  const [cases, setCases] = useState(null);
  const [chat, setChat] = useState([]);      // 对话式修订的历史 [{role, content}]
  const [feedback, setFeedback] = useState(''); // 当前这条修改反馈
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  const kind = TABS.find((t) => t.key === tab)?.kind || 'scenario';

  useEffect(() => {
    api.get('/devices').then((d) => {
      const online = (d.devices || []).filter((x) => x.state === 'device');
      setDevices(online);
      if (online.length) setForm((f) => ({ ...f, serial: f.serial || online[0].serial }));
    }).catch(() => {});
    api.get('/envs').then(setEnvs).catch(() => {});
  }, []);

  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const setD = (patch) => setDesign((d) => ({ ...d, ...patch }));

  // 环境里已经填了包名，选环境时自动带出来，少填一次
  const pickEnv = (envId) => {
    const env = envs.find((e) => e.id === envId);
    set({ envId, packageName: form.packageName || env?.package_name || '' });
  };

  const switchTab = (key) => { setTab(key); setResult(null); setCases(null); setChat([]); setFeedback(''); setError(''); setD({ excelName: '' }); };

  const onImage = (file) => {
    if (!file) return;
    if (!/^image\//.test(file.type)) { setError('请上传图片文件（png / jpg）'); return; }
    if (file.size > 12 * 1024 * 1024) { setError('图片太大（>12MB），请压缩后再传'); return; }
    const reader = new FileReader();
    reader.onload = () => setD({ imageDataUrl: reader.result, imageName: file.name });
    reader.onerror = () => setError('读取图片失败，请换一张');
    reader.readAsDataURL(file);
  };

  // 从 Excel / CSV 导入用例：在浏览器里把表格解析成行网格，交后端按列名纯函数映射成用例集。
  // 已经结构化的用例不该再喂给模型「结构化」一次——零 token，产物和 PRD/设计图设计一致，
  // 同样接上覆盖度自检 + 对话打磨。
  const onExcel = async (file) => {
    if (!file) return;
    const isCsv = /\.csv$/i.test(file.name);
    if (!/\.(xlsx|xls|csv)$/i.test(file.name)) { setError('请上传 .xlsx / .xls / .csv 文件'); return; }
    if (file.size > 8 * 1024 * 1024) { setError('文件太大（>8MB），请精简后再传'); return; }
    setBusy(true); setError(''); setCases(null); setChat([]); setFeedback('');
    try {
      let rows;
      if (isCsv) {
        const text = await file.text();
        rows = parseCsv(text);
      } else {
        rows = await readXlsxFile(file); // array of arrays（每格已按类型解析）
      }
      setD({ excelName: file.name });
      const r = await api.post('/ai/design/excel', { rows });
      setCases(r);
      setMsg(`已从 ${file.name} 导入 ${r.count} 条用例`);
    } catch (e) {
      setError(e.message || '解析表格失败，请检查文件格式');
    } finally { setBusy(false); }
  };

  const submit = async () => {
    setBusy(true); setError(''); setResult(null);
    try {
      const body = {
        packageName: form.packageName.trim(),
        envId: form.envId || undefined,
        serial: form.serial,
        probeDevice: form.probeDevice,
      };
      const r = tab === 'ai'
        ? await api.post('/ai/generate', { ...body, goal: form.goal, count: Number(form.count) })
        : await api.post('/ai/import', { ...body, content: form.content });
      setResult(r);
      setMsg(tab === 'ai' ? `已生成 ${r.scenarios.length} 个场景` : `已导入 ${r.imported} 条用例`);
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  };

  // 从 PRD / 设计图设计用例：产出的是「用例文档」，不落库、不需要真机
  const designSubmit = async () => {
    setBusy(true); setError(''); setCases(null); setChat([]); setFeedback('');
    try {
      const body = { source: tab === 'image' ? 'image' : 'prd', note: design.note, count: Number(design.count) };
      if (tab === 'image') {
        if (!design.imageDataUrl) throw new Error('请先上传页面设计图 / 截图');
        body.imageDataUrl = design.imageDataUrl;
      } else {
        if (!design.prd.trim()) throw new Error('请粘贴需求文档(PRD)内容');
        body.prd = design.prd;
      }
      const r = await api.post('/ai/design', body);
      setCases(r);
      setMsg(`已设计 ${r.count} 条用例`);
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  };

  // 对话式设计 Agent：用户一句话既可能是提问（哪些P0/覆盖够吗），也可能是改用例。
  // 后端判断 action=chat/edit，只有 edit 才替换用例集；聊天答疑不动用例。
  const chatSubmit = async () => {
    const message = feedback.trim();
    if (!message || !cases?.cases?.length) return;
    setBusy(true); setError('');
    // 先把用户这句上屏，交互更跟手
    const history = [...chat, { role: 'user', content: message }];
    setChat(history);
    setFeedback('');
    try {
      const r = await api.post('/ai/design/chat', { cases: cases.cases, history, message });
      // 只有真的改了用例(changed)才更新用例集与覆盖度；纯聊天只把回复上屏，用例原样保留
      if (r.changed) {
        setCases((prev) => ({ ...prev, ...r, after: undefined, added: undefined }));
        setMsg(`已更新，现在共 ${r.count} 条用例`);
      }
      setChat([...history, { role: 'assistant', content: r.reply }]);
    } catch (e) {
      setError(e.message);
      // 失败时把刚上屏的用户消息回收，避免历史里留一句没被响应的话
      setChat(chat);
      setFeedback(message);
    } finally { setBusy(false); }
  };

  // Agent 式自检：让 AI 针对确定性自检扫出的盲区，主动补齐用例（可只补勾选的维度）
  const expandSubmit = async (onlyGapKeys = []) => {
    if (!cases?.cases?.length) return;
    setBusy(true); setError('');
    try {
      const r = await api.post('/ai/design/expand', { cases: cases.cases, onlyGapKeys, note: design.note });
      setCases((prev) => ({ ...prev, ...r }));
      const added = r.added?.length || 0;
      const summary = added
        ? `已自检并补充 ${added} 条用例，覆盖度 ${r.review?.score ?? '?'}% → ${r.after?.score ?? '?'}%`
        : (r.note || '当前覆盖已较全，无需补充');
      setChat((c) => [...c, { role: 'assistant', content: summary }]);
      setMsg(added ? `已补充 ${added} 条，现在共 ${r.count} 条` : '覆盖已较全，无需补充');
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  };

  // 把设计好的用例文档一键转成可执行场景草稿（复用导入通道）
  const toScenarios = async () => {
    if (!cases?.markdown) return;
    setBusy(true); setError('');
    try {
      const r = await api.post('/ai/import', {
        content: cases.markdown,
        packageName: form.packageName.trim(),
        envId: form.envId || undefined,
      });
      setMsg(`已把 ${r.imported} 条用例转成可执行场景`);
      nav('/scenarios');
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  };

  const copyMarkdown = async () => {
    try { await navigator.clipboard.writeText(cases.markdown); setMsg('用例已复制到剪贴板'); }
    catch { setError('复制失败，请手动选择文本复制'); }
  };

  return (
    <>
      <ErrorBar error={error} onClose={() => setError('')} />
      <Toast text={msg} onClose={() => setMsg('')} />

      <div className="row" style={{ marginBottom: 16 }}>
        {TABS.map((t) => (
          <button key={t.key} className={`btn ${tab === t.key ? 'primary' : ''}`} onClick={() => switchTab(t.key)}>{t.label}</button>
        ))}
        <div style={{ flex: 1 }} />
        <Link className="btn" to="/scenarios">去场景列表 →</Link>
      </div>

      <div className="note" style={{ marginBottom: 16 }}>
        {tab === 'import' && (
          <>
            <b>用例来源优先用你自己的</b>：把手工用例（Excel 粘贴、Markdown 表格、编号列表都行）贴进来，
            AI 只做结构化——把「步骤」转成可执行动作、把「预期结果」转成断言，不会凭空加业务步骤。
            转换完还是会进场景列表，可以再去录制页把定位改成 resource-id，这样最稳。
          </>
        )}
        {tab === 'ai' && (
          <>
            <b>没有现成用例时用这个</b>：AI 按你的需求变更说明设计场景。勾上「探测真机」会先读一次当前界面的控件，
            生成的定位就是界面上真实存在的文字，不是编的。生成后仍建议人工过一遍。
          </>
        )}
        {tab === 'excel' && (
          <>
            <b>已经有 Excel 用例就用这个</b>：直接传 .xlsx / .csv，程序<b>按列名映射</b>成用例，
            <b>零 token、不调模型</b>——已经结构化的东西不该再让 AI「结构化」一次。导入后照样有覆盖度自检、
            能对话打磨、可一键转成可执行场景。列名支持中英文，拿不准就下载模板照着填。
          </>
        )}
        {(tab === 'prd' || tab === 'image') && (
          <>
            <b>提测前 / 需求评审阶段用这个</b>：App 还没做好也能先设计用例。产出的是<b>给人看、可评审的用例文档</b>
            （标题 / 前置 / 步骤 / 预期 / 优先级 / 类型），成套覆盖主流程、输入边界、异常容错、界面态。
            设计稿定稿、App 提测后，点「转成可执行场景」就能落地成自动化。
          </>
        )}
      </div>

      {kind === 'scenario' ? (
        <>
          <Card title="基础信息" sub="包名决定执行时启动哪个 App；绑定环境后步骤里可以直接用 ${username} / ${password}">
            <div className="row">
              <Field label="被测 App 包名">
                <input className="mono" value={form.packageName} onChange={(e) => set({ packageName: e.target.value })} placeholder="com.example.app" />
              </Field>
              <Field label="绑定环境">
                <EnvSelect envs={envs} value={form.envId} onChange={pickEnv} />
              </Field>
              <Field label="探测设备">
                <DeviceSelect devices={devices} value={form.serial} onChange={(v) => set({ serial: v })} />
              </Field>
            </div>
            <label className="checkline" style={{ marginTop: 12 }}>
              <input type="checkbox" checked={form.probeDevice} onChange={(e) => set({ probeDevice: e.target.checked })} />
              先在真机上拉起 App 读取当前界面控件（更准，会多花几秒）
            </label>
          </Card>

          {tab === 'ai' ? (
            <Card title="测试目标" sub="写清这次改了什么、要覆盖哪些路径，比写「测一下 App」有用得多">
              <Field label="需求 / 变更说明">
                <textarea
                  value={form.goal} onChange={(e) => set({ goal: e.target.value })} style={{ minHeight: 140 }}
                  placeholder={'例如：\n本次改动了「我的」页面的会员中心入口和积分兑换流程。\n需要覆盖：进入会员中心、查看积分明细、兑换页返回、未登录态提示。'}
                />
              </Field>
              <div className="row" style={{ marginTop: 12, alignItems: 'flex-end' }}>
                <Field label="生成场景数" hint="1-15">
                  <input type="number" min="1" max="15" value={form.count} onChange={(e) => set({ count: e.target.value })} style={{ maxWidth: 120 }} />
                </Field>
                <div style={{ flex: 1 }} />
                <button className="btn primary" disabled={busy} onClick={submit}>{busy ? 'AI 生成中，约 10~40 秒…' : '生成场景'}</button>
              </div>
            </Card>
          ) : (
            <Card title="粘贴已有用例" sub="一条用例转成一个场景，标题和预期结果都会保留">
              <Field label="用例内容" hint="支持编号列表 / Markdown 表格 / Excel 直接粘贴">
                <textarea value={form.content} onChange={(e) => set({ content: e.target.value })} style={{ minHeight: 220 }} placeholder={SAMPLE} />
              </Field>
              <div className="row" style={{ marginTop: 12, justifyContent: 'flex-end' }}>
                <button className="btn" onClick={() => set({ content: SAMPLE })}>填个示例看看格式</button>
                <button className="btn primary" disabled={busy} onClick={submit}>{busy ? '解析中…' : '导入并转成场景'}</button>
              </div>
            </Card>
          )}

          {result && (
            <Card
              title="转换结果"
              sub={[
                result.model ? `模型 ${result.model}` : '',
                result.probedElements ? `参考真机 ${result.probedElements} 个控件` : '',
                result.usage?.total_tokens ? `tokens ${result.usage.total_tokens}` : '',
              ].filter(Boolean).join(' · ')}
              right={<button className="btn sm" onClick={() => nav('/scenarios')}>去批量执行</button>}
            >
              {result.note && <div className="note" style={{ marginBottom: 12 }}>{result.note}</div>}
              <table>
                <thead><tr><th>场景</th><th style={{ width: 140 }}>模块</th><th style={{ width: 70 }}>步骤</th><th style={{ width: 120 }}>操作</th></tr></thead>
                <tbody>
                  {(result.scenarios || []).map((s) => (
                    <tr key={s.id}>
                      <td>{s.name}</td>
                      <td className="muted">{s.module || '-'}</td>
                      <td>{s.steps}</td>
                      <td>
                        <div className="row" style={{ gap: 4 }}>
                          <Link className="btn sm" to={`/scenarios/${s.id}`}>编辑</Link>
                          <Link className="btn sm" to={`/record/${s.id}`}>录制校准</Link>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="note" style={{ marginTop: 12 }}>
                AI 转出来的定位大多是文本匹配，换个文案就会失效。<b>建议挑关键步骤去「录制校准」</b>，
                在真机截图上重点一下，选择器会换成 resource-id，稳定性完全不一样。
              </div>
            </Card>
          )}
        </>
      ) : (
        <>
          {tab === 'excel' ? (
            <Card title="上传 Excel / CSV 用例表" sub="程序按列名映射，不调模型、零 token。列名支持中英文；至少要有「用例标题」和「操作步骤」两列">
              <div
                className="dropzone"
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => { e.preventDefault(); onExcel(e.dataTransfer.files?.[0]); }}
                style={{ border: '1px dashed var(--border,#ccc)', borderRadius: 8, padding: 24, textAlign: 'center' }}
              >
                <div style={{ fontSize: 28, marginBottom: 6 }}>▦</div>
                <div className="muted">
                  {design.excelName ? `已选择：${design.excelName}` : '把表格拖到这里，或点下方按钮选择文件（.xlsx / .xls / .csv，≤8MB）'}
                </div>
                <div className="row" style={{ marginTop: 12, justifyContent: 'center' }}>
                  <label className="btn primary">
                    {busy ? '解析中…' : '选择表格文件'}
                    <input type="file" accept=".xlsx,.xls,.csv" style={{ display: 'none' }} disabled={busy} onChange={(e) => { onExcel(e.target.files?.[0]); e.target.value = ''; }} />
                  </label>
                  <button className="btn sm" onClick={downloadExcelTemplate}>下载列名模板</button>
                </div>
              </div>
              <div className="note" style={{ marginTop: 12 }}>
                识别的列：<b>用例标题</b>（必需）、所属模块、优先级（高/中/低 或 P0/P1/P2）、
                用例类型（功能/边界/异常/界面）、前置条件、<b>操作步骤</b>（必需，多步用换行或分号分隔）、预期结果。
                多出来的列会被忽略；优先级 / 类型识别不了会落到默认值（P1 / 功能）。
              </div>
            </Card>
          ) : (
            <>
              {tab === 'prd' ? (
                <Card title="产品需求文档(PRD)" sub="把需求描述 / PRD 段落贴进来，AI 会成套设计正常流 + 边界 + 异常 + 界面用例">
                  <Field label="需求内容">
                    <textarea value={design.prd} onChange={(e) => setD({ prd: e.target.value })} style={{ minHeight: 220 }} placeholder={SAMPLE_PRD} />
                  </Field>
                  <div className="row" style={{ marginTop: 8, justifyContent: 'flex-end' }}>
                    <button className="btn sm" onClick={() => setD({ prd: SAMPLE_PRD })}>填个示例</button>
                  </div>
                </Card>
              ) : (
                <Card title="页面设计图 / 原型图 / 截图" sub="需要在「系统设置」启用视觉模型。AI 先识别图里的输入框 / 按钮 / 列表 / 图表，再据此设计用例">
                  <div
                    className="dropzone"
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => { e.preventDefault(); onImage(e.dataTransfer.files?.[0]); }}
                    style={{ border: '1px dashed var(--border,#ccc)', borderRadius: 8, padding: 16, textAlign: 'center' }}
                  >
                    {design.imageDataUrl ? (
                      <div>
                        <img src={design.imageDataUrl} alt="设计图预览" style={{ maxHeight: 320, maxWidth: '100%', borderRadius: 6 }} />
                        <div className="muted" style={{ marginTop: 8 }}>{design.imageName}</div>
                      </div>
                    ) : (
                      <div className="muted">把设计图拖到这里，或点下方按钮选择图片（png / jpg，≤12MB）</div>
                    )}
                    <div className="row" style={{ marginTop: 12, justifyContent: 'center' }}>
                      <label className="btn">
                        选择图片
                        <input type="file" accept="image/*" style={{ display: 'none' }} onChange={(e) => onImage(e.target.files?.[0])} />
                      </label>
                      {design.imageDataUrl && <button className="btn sm" onClick={() => setD({ imageDataUrl: '', imageName: '' })}>清除</button>}
                    </div>
                  </div>
                </Card>
              )}

              <Card title="设计参数">
                <Field label="补充关注点" hint="选填，写你特别想覆盖的点">
                  <input value={design.note} onChange={(e) => setD({ note: e.target.value })} placeholder="例如：重点覆盖金额边界与网络异常" />
                </Field>
                <div className="row" style={{ marginTop: 12, alignItems: 'flex-end' }}>
                  <Field label="用例条数" hint="想要多少写多少；条数越多耗时越长">
                    <input type="number" min="1" value={design.count} onChange={(e) => setD({ count: e.target.value })} style={{ maxWidth: 120 }} />
                  </Field>
                  <div style={{ flex: 1 }} />
                  <button className="btn primary" disabled={busy} onClick={designSubmit}>{busy ? 'AI 设计中，约 10~40 秒…' : '设计用例'}</button>
                </div>
              </Card>
            </>
          )}

          {cases && (
            <Card
              title={`设计结果 · 共 ${cases.count} 条`}
              sub={[
                cases.model ? `模型 ${cases.model}` : '',
                cases.source === 'image' ? '来源 设计图' : cases.source === 'excel' ? '来源 Excel 导入' : '来源 PRD',
                cases.usage?.total_tokens ? `tokens ${cases.usage.total_tokens}` : '',
              ].filter(Boolean).join(' · ')}
              right={<button className="btn sm" onClick={copyMarkdown}>复制用例</button>}
            >
              {cases.review && <CoveragePanel review={cases.review} busy={busy} onExpand={expandSubmit} added={cases.added} after={cases.after} />}

              <div className="caselist">
                {(cases.cases || []).map((c, i) => {
                  // 自检补齐的用例排在末尾，给个「新增」标记，让用户一眼看到 agent 补了什么
                  const isNew = cases.added?.length && i >= cases.cases.length - cases.added.length;
                  return (
                  <div key={i} className="caseitem" style={{ padding: '14px 0', borderTop: i ? '1px solid var(--border,#eee)' : 'none' }}>
                    <div className="row" style={{ alignItems: 'baseline', gap: 8 }}>
                      <span className="muted mono" style={{ minWidth: 22 }}>{i + 1}</span>
                      <b style={{ flex: 1 }}>{c.title}</b>
                      {isNew ? <span className="tag ok">新增</span> : null}
                      <span className={`tag ${PRIO_TAG[c.priority] || ''}`}>{c.priority}</span>
                      <span className="tag">{TYPE_LABEL[c.type] || c.type}</span>
                      {c.module && <span className="muted" style={{ fontSize: 12 }}>{c.module}</span>}
                    </div>
                    <div style={{ paddingLeft: 30, marginTop: 8 }}>
                      <div style={{ marginBottom: 6 }}>
                        <span className="muted" style={{ fontSize: 13 }}>前置条件：</span>
                        <span style={{ fontSize: 13 }}>{c.preconditions || '无'}</span>
                      </div>
                      <div style={{ marginBottom: 6 }}>
                        <div className="muted" style={{ fontSize: 13, marginBottom: 2 }}>操作步骤：</div>
                        <ol style={{ margin: 0, paddingLeft: 20, fontSize: 13, lineHeight: 1.7 }}>
                          {(c.steps || []).map((s, k) => <li key={k}>{s}</li>)}
                        </ol>
                      </div>
                      <div>
                        <span className="muted" style={{ fontSize: 13 }}>预期结果：</span>
                        <span style={{ fontSize: 13 }}>{c.expected}</span>
                      </div>
                    </div>
                  </div>
                  );
                })}
              </div>

              {/* 对话式设计：既能问也能改，同一个对话框 */}
              <div className="refine" style={{ marginTop: 16, borderTop: '1px solid var(--border,#eee)', paddingTop: 14 }}>
                <div className="row" style={{ alignItems: 'baseline', gap: 8, marginBottom: 8 }}>
                  <b style={{ fontSize: 14 }}>有什么想问的吗？</b>
                </div>
                {chat.length > 0 && (
                  <div className="chatlog" style={{ marginBottom: 10, maxHeight: 320, overflowY: 'auto' }}>
                    {chat.map((m, i) => (
                      <div key={i} className="row" style={{ margin: '6px 0', justifyContent: m.role === 'user' ? 'flex-end' : 'flex-start' }}>
                        <div
                          style={{
                            maxWidth: '80%', padding: '8px 12px', borderRadius: 10, fontSize: 13, lineHeight: 1.6, whiteSpace: 'pre-wrap',
                            background: m.role === 'user' ? 'var(--primary,#2563eb)' : 'var(--bg2,#f3f4f6)',
                            color: m.role === 'user' ? '#fff' : 'inherit',
                          }}
                        >
                          {m.content}
                        </div>
                      </div>
                    ))}
                    {busy && <div className="muted" style={{ fontSize: 12, padding: '4px 2px' }}>正在思考…</div>}
                  </div>
                )}
                {chat.length === 0 && (
                  // 冷启动给几个例子，让用户知道「可以直接聊」
                  <div className="row" style={{ flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
                    {['这批用例哪些是P0？', '覆盖够全了吗？还缺什么？', '把缺的盲区都补上', '第1条预期太笼统，写具体点'].map((q) => (
                      <button key={q} className="btn sm" disabled={busy} onClick={() => setFeedback(q)} style={{ fontSize: 12 }}>{q}</button>
                    ))}
                  </div>
                )}
                <div className="row" style={{ alignItems: 'flex-end', gap: 8 }}>
                  <textarea
                    value={feedback}
                    onChange={(e) => setFeedback(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) chatSubmit(); }}
                    placeholder="问点什么，或说说要怎么改，⌘/Ctrl + Enter 发送"
                    style={{ flex: 1, minHeight: 56 }}
                    disabled={busy}
                  />
                  <button className="btn primary" disabled={busy || !feedback.trim()} onClick={chatSubmit} style={{ alignSelf: 'flex-end' }}>
                    {busy ? '思考中…' : '发送'}
                  </button>
                </div>
              </div>

              <div className="row" style={{ marginTop: 14, alignItems: 'center' }}>
                <div className="note" style={{ flex: 1, marginBottom: 0 }}>
                  转成可执行场景会走「导入」通道，用<b>上面基础信息里的包名</b>落库；
                  没填包名也能转，之后在场景里补。定位仍是文本匹配，建议关键步骤再去录制校准。
                </div>
              </div>
              <div className="row" style={{ marginTop: 12 }}>
                <Field label="落库用的包名" hint="选填">
                  <input className="mono" value={form.packageName} onChange={(e) => set({ packageName: e.target.value })} placeholder="com.example.app" />
                </Field>
                <div style={{ flex: 1 }} />
                <button className="btn primary" disabled={busy} onClick={toScenarios} style={{ alignSelf: 'flex-end' }}>
                  {busy ? '转换中…' : '转成可执行场景 →'}
                </button>
              </div>
            </Card>
          )}
        </>
      )}
    </>
  );
}

/**
 * 覆盖度自检面板：这是「用例设计」侧真正的 agent 动作——
 * 用确定性规则(后端 reviewCoverage)扫出缺的维度，AI 再针对盲区主动补齐，而不是等用户开口。
 * 和执行内核的 judge.js 同一套纪律：程序判卷，不让模型自己吹「我覆盖全了」。
 */
function CoveragePanel({ review, busy, onExpand, added, after }) {
  const gaps = review.gaps || [];
  const score = after?.score ?? review.score;
  const bar = after?.score != null && after.score !== review.score;
  return (
    <div className="coverage" style={{ background: 'var(--bg2,#f7f8fa)', borderRadius: 8, padding: 14, marginBottom: 16 }}>
      <div className="row" style={{ alignItems: 'center', gap: 10 }}>
        <b style={{ fontSize: 14 }}>覆盖度自检</b>
        <span className={`tag ${score >= 80 ? 'ok' : score >= 50 ? '' : 'fail'}`}>{score}%</span>
        {bar && <span className="muted" style={{ fontSize: 12 }}>补齐后 {review.score}% → {after.score}%</span>}
        <div style={{ flex: 1 }} />
        {gaps.length > 0 && (
          <button className="btn sm primary" disabled={busy} onClick={() => onExpand([])}>
            {busy ? 'AI 补齐中…' : `让 AI 补齐这 ${gaps.length} 个盲区`}
          </button>
        )}
      </div>
      <div className="muted" style={{ fontSize: 13, marginTop: 8 }}>
        程序按「主流程 + 边界 + 异常 + 界面」逐维度扫，{review.coveredCount}/{review.total} 个维度有用例。
        {added?.length ? ` 本轮 AI 主动补了 ${added.length} 条。` : ''}
      </div>
      {gaps.length > 0 ? (
        <div style={{ marginTop: 10 }}>
          <div className="muted" style={{ fontSize: 12, marginBottom: 6 }}>缺失维度（点单个可只补这一项）：</div>
          <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
            {gaps.map((g) => (
              <button
                key={g.key}
                className="btn sm"
                disabled={busy}
                title={g.hint}
                onClick={() => onExpand([g.key])}
                style={{ fontSize: 12 }}
              >
                + {g.label}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div className="muted" style={{ fontSize: 13, marginTop: 8, color: 'var(--ok,#16a34a)' }}>
          ✓ 关键维度都已覆盖，这批用例成套性不错。
        </div>
      )}
    </div>
  );
}
