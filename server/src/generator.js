/**
 * 用例来源：
 *  1) AI 生成——探测真机界面后生成「可直接执行」的场景（步骤 + 主备选择器）
 *  2) 导入已有用例——把手工写的用例文本/表格解析成场景步骤
 * 两种来源产出的都是同一种场景结构，后续走同一套执行引擎。
 */
import { chat, parseJson } from './llm.js';
import { getSetting } from './db.js';
import * as adb from './adb.js';
import { selectorForLabel, BY } from './selector.js';
import { createScenario } from './store.js';

const STEP_SPEC = `步骤动作只能是：
- launch: 启动被测 App（用例里的「打开/启动 App」一律用这个，value 留空，平台会自动用场景的包名）
- tap: 点击控件，targetText 写控件上的文字或描述
- input: 输入文本，targetText 写输入框的提示文字，value 写要输入的内容
- swipe: 滑动，direction 取 up|down|left|right
- key: 系统按键，value 取 back|home|enter
- wait: 等待，seconds 取 1-10
- assert: 文本断言，assertContains 数组写页面上应出现的文字，assertNotContains 写不应出现的；
  想精确校验某个控件的值时，用 assertScope 指定控件（如 {"by":"resId","value":"result"}）+ assertEquals 写期望值
- assert_visual: 视觉验收，assertPrompt 写验收要求（如「首页图表正常渲染，无空数据」）

约束：
1. targetText 必须是界面上真实存在的文字/描述，不要编造，也不要写像素坐标。
2. 每个场景 3-10 步，最后至少有一个 assert 或 assert_visual。
3. 需要账号密码时用变量 \${username} 和 \${password}，不要写死。
4. 不要生成退出登录、支付下单、删除数据等不可逆操作。
5. 「打开 App / 启动应用」这类步骤用 launch，不要写成 tap 一个叫「启动 App」的控件——界面上没有这个控件。`;

const GEN_SYSTEM = `你是资深移动端测试专家，为 Android App 设计可被自动化直接执行的测试场景。

${STEP_SPEC}

严格输出 JSON，不要 markdown：
{"scenarios":[{"name":"场景名","module":"所属模块","priority":"P0|P1|P2","description":"测试点说明","steps":[{"name":"步骤说明","action":"tap","targetText":"我的","value":"","direction":"","seconds":0,"assertContains":[],"assertNotContains":[],"assertPrompt":""}]}]}`;

const IMPORT_SYSTEM = `你是测试用例结构化助手。用户会给你他已经写好的测试用例（可能是 Excel 粘贴、Markdown 表格、编号列表或一段描述），
请把每条用例转成可自动执行的场景步骤。

${STEP_SPEC}

额外要求：
1. 保留用户原本的用例标题和预期结果——预期结果转成最后一步的 assert（assertContains 填预期里可校验的关键文字）或 assert_visual。
2. 用户写得模糊的步骤（如「检查页面是否正常」）转成 assert_visual，assertPrompt 写清验收要求。
3. 不要凭空增加用户没写的业务步骤；确实缺少入口步骤时，可以补一步 tap 并在 name 里注明「(补充)」。
4. 一条用例对应一个场景，顺序保持不变。

严格输出 JSON：
{"scenarios":[{"name":"","module":"","priority":"P1","description":"原始预期结果","steps":[...]}]}`;

/* ---------------- 用例设计：从 PRD / 设计图产出「用例文档」 ----------------
 * 和上面的 generateScenarios 不同：那个要连真机、产出「可直接执行」的步骤+选择器；
 * 这里面向「需求评审 / 提测前」阶段——手里只有 PRD 或设计稿，App 可能还没做好，
 * 产出的是给人看、可评审、可导出的「测试用例设计」（标题/前置/步骤/预期/优先级/类型），
 * 覆盖正常流、边界、异常、界面等维度。设计稿定稿后可一键转成可执行场景草稿。 */

const CASE_SPEC = `每条测试用例包含这些字段：
- title: 用例标题，一句话说清测什么
- module: 所属功能模块
- priority: P0|P1|P2（核心主流程 P0；重要分支/校验 P1；次要与边界 P2）
- type: functional|boundary|exception|ui（功能正例 / 边界值 / 异常容错 / 界面与交互）
- preconditions: 前置条件（如「已登录」「账户余额为 0」），没有就写「无」
- steps: 操作步骤，字符串数组，每步一句，从用户视角写
- expected: 预期结果，要具体可校验（写清界面应出现/隐藏什么、给什么提示、跳到哪）

设计要求：
1. 成套覆盖，不要只写正例：主流程(P0) + 输入边界(空/超长/特殊字符/最大最小值) + 异常(网络失败/无权限/重复提交/并发) + 界面(布局/文案/加载态/空数据态/错误态)。
2. 每条用例聚焦一个测试点，预期结果必须可判定，不要写「功能正常」这种没法验证的话。
3. 只依据给定的需求/图设计，不要编造其中不存在的功能。`;

const DESIGN_PRD_SYSTEM = `你是资深测试专家，根据产品需求文档(PRD)设计一套完整的测试用例。

${CASE_SPEC}

严格输出 JSON，不要 markdown：
{"cases":[{"title":"","module":"","priority":"P0","type":"functional","preconditions":"","steps":["",""],"expected":""}]}`;

const DESIGN_IMAGE_SYSTEM = `你是资深测试专家。我给你一张 App 的页面设计图 / 原型图 / 界面截图，
请先识别图中所有可见元素与交互（输入框、按钮、开关、列表、标签页、图表、图片、提示文案等），再据此设计测试用例。

${CASE_SPEC}

针对界面额外覆盖：每个输入框的必填与格式校验、每个按钮的点击与禁用态、列表的空数据/加载/加载失败态、图片与图表未加载的兜底、文案是否有截断或错别字占位。

严格输出 JSON，不要 markdown：
{"cases":[{"title":"","module":"","priority":"P0","type":"functional","preconditions":"","steps":["",""],"expected":""}]}`;

const CASE_PRIORITIES = ['P0', 'P1', 'P2'];
const CASE_TYPES = ['functional', 'boundary', 'exception', 'ui'];

const EXPAND_SYSTEM = `你是资深测试专家，正在给一份已有的测试用例集补齐覆盖盲区。
系统已用确定性规则算出当前缺失的覆盖维度，你只需针对这些盲区补充【新】用例——
不要重复已有用例，不要改动已有用例，也不要补系统没点名的维度。

${CASE_SPEC}

只输出补充的新用例，严格 JSON，不要 markdown：
{"cases":[{"title":"","module":"","priority":"P1","type":"boundary","preconditions":"","steps":["",""],"expected":""}]}`;

function normalizeCase(raw) {
  const steps = (Array.isArray(raw.steps) ? raw.steps : String(raw.steps || '').split(/\n|;|；/))
    .map((s) => String(s).replace(/^\s*\d+[.)、]\s*/, '').trim())
    .filter(Boolean)
    .slice(0, 15);
  const priority = String(raw.priority || '').toUpperCase();
  const type = String(raw.type || '').toLowerCase();
  return {
    title: String(raw.title || raw.name || '未命名用例').slice(0, 200),
    module: String(raw.module || '').slice(0, 100),
    priority: CASE_PRIORITIES.includes(priority) ? priority : 'P1',
    type: CASE_TYPES.includes(type) ? type : 'functional',
    preconditions: String(raw.preconditions || raw.precondition || raw.pre || '').slice(0, 500) || '无',
    steps,
    expected: String(raw.expected || raw.expectedResult || raw.expect || raw.result || '').slice(0, 800),
  };
}

/**
 * 从 PRD 文本或页面图设计测试用例。
 * @param {'prd'|'image'} source
 * @param {string} prd            source=prd 时的需求文档文本
 * @param {string} imageDataUrl   source=image 时的图片 data URL（data:image/...;base64,xxx）
 * @param {string} note           补充关注点
 * @param {number} count          期望条数（不设硬上限；输出 token 预算随条数放大）
 */
export async function designCases({ source = 'prd', prd = '', imageDataUrl = '', note = '', count = 8, signal }) {
  // 不设人为上限：想要几条就几条，只保证是个 ≥1 的整数。
  const n = Math.max(Math.floor(Number(count) || 8), 1);
  // 真正的约束不是「20」，而是模型单次输出的 token 预算——条数多就得给更大的输出空间，
  // 否则 JSON 会被截断。这里让预算随条数线性放大，上限给到多数供应商能接受的 16k。
  const maxTokens = Math.min(2000 + n * 400, 16000);
  let messages;
  let profile = 'text';

  if (source === 'image') {
    if (!imageDataUrl || !/^data:image\//.test(imageDataUrl)) throw new Error('请上传有效的页面设计图 / 截图');
    profile = 'vision';
    messages = [
      { role: 'system', content: DESIGN_IMAGE_SYSTEM },
      {
        role: 'user',
        content: [
          { type: 'text', text: `请识别这张页面并设计约 ${n} 条测试用例。${note ? `\n【补充关注点】${note}` : ''}` },
          { type: 'image_url', image_url: { url: imageDataUrl } },
        ],
      },
    ];
  } else {
    if (!String(prd).trim()) throw new Error('请粘贴需求文档(PRD)内容');
    messages = [
      { role: 'system', content: DESIGN_PRD_SYSTEM },
      {
        role: 'user',
        content: `【产品需求文档】\n${String(prd).slice(0, 30000)}\n\n请设计约 ${n} 条测试用例，成套覆盖主流程、边界、异常与界面。${
          note ? `\n【补充关注点】${note}` : ''
        }`,
      },
    ];
  }

  const { text, usage, model } = await chat(messages, { json: true, temperature: 0.4, maxTokens, signal, profile });
  const parsed = parseJson(text);
  const list = Array.isArray(parsed) ? parsed : parsed.cases || parsed.scenarios || parsed.testcases || parsed.testCases || [];
  if (!list.length) throw new Error('模型没有产出用例，请把需求写得更具体，或换一张更清晰的图');
  const cases = list.map(normalizeCase).filter((c) => c.title && c.steps.length);
  return { source, model, usage, count: cases.length, cases, review: reviewCoverage(cases) };
}

/**
 * 确定性覆盖度自检（纯函数）——这是「用例设计」这半段的 judge.js：
 * 不让模型自己吹「我覆盖全了」，而是用规则逐维度扫，算出到底缺哪些盲区。
 * 维度直接对应 CASE_SPEC 里要求的成套覆盖：四类用例 + P0 主流程 + 边界/异常/界面各自的子维度。
 * 纯函数、可离线 eval，和执行内核「AI 取数、程序判卷」是同一套纪律。
 */
const COVERAGE_DIMENSIONS = [
  { key: 'p0', label: '核心主流程(P0)', hint: '至少一条 P0 正例覆盖最关键的成功路径', test: (cs) => cs.some((c) => c.priority === 'P0') },
  { key: 'functional', label: '功能正例', hint: '正常流程能走通', test: (cs) => cs.some((c) => c.type === 'functional') },
  // 边界：空值 / 超长 / 特殊字符 / 最大最小值
  { key: 'boundary-empty', label: '边界·空值/必填', hint: '输入为空或必填项缺失', type: 'boundary', kw: ['空', '必填', '未填', '不填', '留空'] },
  { key: 'boundary-long', label: '边界·超长输入', hint: '超出长度上限的输入', type: 'boundary', kw: ['超长', '过长', '最大长度', '长度上限', '超过', '位数'] },
  { key: 'boundary-special', label: '边界·特殊字符/格式', hint: '特殊字符、非法格式、表情等', type: 'boundary', kw: ['特殊字符', '非法', '格式', 'emoji', '表情', '符号', '空格'] },
  { key: 'boundary-minmax', label: '边界·最大/最小值', hint: '数值/金额的上下限与临界值', type: 'boundary', kw: ['最大', '最小', '上限', '下限', '临界', '为0', '为 0', '零', '负'] },
  // 异常：网络失败 / 无权限 / 重复提交 / 并发
  { key: 'exc-network', label: '异常·网络失败', hint: '断网、超时、请求失败', type: 'exception', kw: ['网络', '断网', '超时', '失败', '离线', '弱网'] },
  { key: 'exc-auth', label: '异常·无权限/未登录', hint: '未登录、无权限、token 失效', type: 'exception', kw: ['未登录', '无权限', '权限', '登录失效', 'token', '越权'] },
  { key: 'exc-repeat', label: '异常·重复提交/并发', hint: '连点、重复提交、并发操作', type: 'exception', kw: ['重复', '连点', '并发', '多次', '重复提交', '幂等'] },
  // 界面：布局 / 加载态 / 空数据 / 错误态
  { key: 'ui-loading', label: '界面·加载态', hint: '加载中、骨架屏、loading', type: 'ui', kw: ['加载', 'loading', '骨架', '菊花', '转圈'] },
  { key: 'ui-empty', label: '界面·空数据态', hint: '列表为空时的占位与文案', type: 'ui', kw: ['空数据', '暂无', '无数据', '空列表', '空态', '缺省'] },
  { key: 'ui-error', label: '界面·错误/异常态', hint: '加载失败、报错兜底、重试', type: 'ui', kw: ['错误态', '加载失败', '报错', '异常态', '重试', '兜底'] },
];

function caseText(c) {
  return `${c.title} ${c.expected} ${(c.steps || []).join(' ')} ${c.preconditions || ''}`.toLowerCase();
}

export function reviewCoverage(cases = []) {
  const list = (Array.isArray(cases) ? cases : []).map(normalizeCase);
  const gaps = [];
  const covered = [];
  for (const d of COVERAGE_DIMENSIONS) {
    let hit;
    if (d.test) {
      hit = d.test(list);
    } else {
      // 子维度：既要类型对上，也要文案里确实提到这个盲区，才算真覆盖
      const kws = d.kw.map((k) => k.toLowerCase());
      hit = list.some((c) => c.type === d.type && kws.some((k) => caseText(c).includes(k)));
    }
    (hit ? covered : gaps).push({ key: d.key, label: d.label, hint: d.hint });
  }
  const score = Math.round((covered.length / COVERAGE_DIMENSIONS.length) * 100);
  return {
    total: COVERAGE_DIMENSIONS.length,
    coveredCount: covered.length,
    score,
    covered,
    gaps,
    // 给人看的一句话小结
    summary: gaps.length
      ? `已覆盖 ${covered.length}/${COVERAGE_DIMENSIONS.length} 个维度，还缺：${gaps.map((g) => g.label).join('、')}`
      : `覆盖较全，${COVERAGE_DIMENSIONS.length} 个关键维度都有用例。`,
  };
}

/**
 * Agent 式自检 + 主动补齐：先用确定性规则扫盲区，再让模型只针对盲区补新用例。
 * 这是「用例设计」侧真正的 agent 动作——它不等用户开口，自己发现缺口、自己补上。
 * @param {Array}  cases   当前用例集
 * @param {Array}  onlyGapKeys  只补这些盲区（用户勾选时用）；空则补全部盲区
 */
export async function expandCoverage({ cases = [], onlyGapKeys = [], note = '', signal }) {
  if (!Array.isArray(cases) || !cases.length) throw new Error('还没有可自检的用例，请先设计一批');
  const review = reviewCoverage(cases);
  let gaps = review.gaps;
  if (Array.isArray(onlyGapKeys) && onlyGapKeys.length) {
    const want = new Set(onlyGapKeys);
    gaps = gaps.filter((g) => want.has(g.key));
  }
  if (!gaps.length) {
    // 已经全覆盖：诚实返回，不硬凑用例
    return { review, added: [], count: cases.length, cases: cases.map(normalizeCase), note: '当前覆盖已较全，无需补充。' };
  }

  const gapText = gaps.map((g, i) => `${i + 1}. ${g.label}——${g.hint}`).join('\n');
  const messages = [
    { role: 'system', content: EXPAND_SYSTEM },
    {
      role: 'user',
      content: `【已有用例】共 ${cases.length} 条（只列标题+类型，供你避免重复）：
${cases.map((c, i) => `${i + 1}. [${normalizeCase(c).type}] ${c.title}`).join('\n')}

【经确定性自检，缺失以下覆盖维度，请逐条补新用例】
${gapText}
${note ? `\n【补充关注点】${note}` : ''}
每个盲区补 1-2 条，聚焦、可判定，不要和已有用例重复。`,
    },
  ];

  const { text, usage, model } = await chat(messages, { json: true, temperature: 0.4, maxTokens: 5000, signal });
  const parsed = parseJson(text);
  const raw = Array.isArray(parsed) ? parsed : parsed.cases || parsed.testcases || parsed.testCases || [];
  const added = raw.map(normalizeCase).filter((c) => c.title && c.steps.length);
  const merged = [...cases.map(normalizeCase), ...added];
  return {
    model,
    usage,
    review,                       // 补之前的自检结果（含盲区清单）
    after: reviewCoverage(merged), // 补之后的覆盖度，让用户看到提升
    added,
    count: merged.length,
    cases: merged,
  };
}

/** 把设计好的用例序列化成 Markdown，既能直接导出，也能喂给 importScenarios 转成可执行场景 */
export function casesToMarkdown(cases = []) {
  return cases
    .map((c, i) => {
      const steps = c.steps.map((s, k) => `   ${k + 1}. ${s}`).join('\n');
      return `${i + 1}. ${c.title}【${c.priority}·${c.module || '通用'}】\n   前置：${c.preconditions}\n   步骤：\n${steps}\n   预期：${c.expected}`;
    })
    .join('\n\n');
}

/* ── Excel / CSV 导入 ───────────────────────────────────────────────────────
 * 前端把表格解析成行（array of arrays），这里按表头列名把每行映射成一条用例。
 * 纯函数、零 token、不调模型——已经结构化的用例不需要 AI 再「结构化」一次，
 * 程序直接映射即可。这和 judge.js 是同一套纪律：该确定性的地方就别用模型。
 * 列名做中英文别名 + 模糊（去符号后 includes）匹配，兼容常见的手工用例模板。 */
const HEADER_ALIASES = {
  title: ['用例标题', '用例名称', '标题', '用例', '名称', 'title', 'name', 'case', 'casename', 'testcase'],
  module: ['所属模块', '功能模块', '模块', 'module', 'feature'],
  priority: ['优先级', '用例等级', '级别', 'priority', 'level'],
  type: ['用例类型', '类型', 'type', 'category'],
  preconditions: ['前置条件', '预置条件', '前置', 'precondition', 'preconditions', 'pre'],
  steps: ['操作步骤', '测试步骤', '步骤', 'steps', 'step', 'procedure'],
  expected: ['预期结果', '期望结果', '预期', 'expected', 'expectedresult', 'result'],
};
// 优先级/类型的中文与英文写法归一（映射不中的交给 normalizeCase 兜底）
const PRIORITY_MAP = { 高: 'P0', 中: 'P1', 低: 'P2', 紧急: 'P0', p0: 'P0', p1: 'P1', p2: 'P2', high: 'P0', medium: 'P1', low: 'P2' };
const TYPE_MAP = { 功能: 'functional', 正例: 'functional', 边界: 'boundary', 异常: 'exception', 容错: 'exception', 界面: 'ui', ui: 'ui', functional: 'functional', boundary: 'boundary', exception: 'exception' };

const normHeader = (h) => String(h == null ? '' : h).toLowerCase().replace(/[\s_\-/:：()（）]/g, '');

function mapHeader(headerRow) {
  const m = {};
  headerRow.forEach((cell, idx) => {
    const key = normHeader(cell);
    if (!key) return;
    for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
      if (m[field] != null) continue;
      if (aliases.some((a) => key === normHeader(a) || key.includes(normHeader(a)))) { m[field] = idx; break; }
    }
  });
  return m;
}

const coercePriority = (v) => PRIORITY_MAP[String(v == null ? '' : v).toLowerCase().replace(/\s/g, '')] || v || '';
function coerceType(v) {
  const k = String(v == null ? '' : v).toLowerCase().replace(/\s/g, '');
  for (const [label, key] of Object.entries(TYPE_MAP)) if (k === label || k.includes(label)) return key;
  return v || '';
}

/**
 * 把表格行（array of arrays）映射成用例集。第一行/前几行里能识别到最多列名的那行当表头。
 * @param {Array<Array<any>>} rows 前端解析 .xlsx/.csv 得到的原始网格
 * @returns {{ source:'excel', count:number, cases:Array, review:object }}
 */
export function casesFromRows(rows = []) {
  const grid = (Array.isArray(rows) ? rows : [])
    .map((r) => (Array.isArray(r) ? r.map((c) => (c == null ? '' : String(c).trim())) : []))
    .filter((r) => r.some((c) => c !== '')); // 丢掉全空行
  if (!grid.length) throw new Error('表格是空的，没有读到任何内容');

  // 在前几行里找表头：映射到已知字段最多、且至少能定位到「标题」或「步骤」列的那一行
  let headerIdx = -1;
  let mapping = null;
  let best = 0;
  for (let i = 0; i < Math.min(grid.length, 8); i++) {
    const m = mapHeader(grid[i]);
    const score = Object.keys(m).length;
    if (score > best && (m.title != null || m.steps != null) && score >= 2) { best = score; headerIdx = i; mapping = m; }
  }
  if (headerIdx < 0) {
    throw new Error('没找到可识别的表头行。请让第一行是列名，至少包含「用例标题」和「操作步骤」（支持中英文列名，可下载模板参考）');
  }

  const cases = [];
  for (let i = headerIdx + 1; i < grid.length; i++) {
    const row = grid[i];
    const get = (field) => (mapping[field] != null ? row[mapping[field]] || '' : '');
    const raw = {
      title: get('title'),
      module: get('module'),
      priority: coercePriority(get('priority')),
      type: coerceType(get('type')),
      preconditions: get('preconditions'),
      steps: get('steps'), // 传字符串，normalizeCase 会按换行/分号拆条并去掉行首编号
      expected: get('expected'),
    };
    if (!String(raw.title).trim() && !String(raw.steps).trim()) continue; // 跳过空行
    const c = normalizeCase(raw);
    if (c.title && c.steps.length) cases.push(c);
  }
  if (!cases.length) throw new Error('识别到表头，但没有读到有效用例行（每条至少要有标题和步骤）');
  return { source: 'excel', count: cases.length, cases, review: reviewCoverage(cases) };
}

const CHAT_SYSTEM = `你是测试用例设计 Agent，正在和用户一起打磨一份测试用例集。请像同事一样和他对话。
用户这句话可能是【提问/讨论】（如「哪些是P0」「为什么要测这条」「覆盖够了吗」「帮我讲讲这批用例的思路」），
也可能是要你【改用例】（改某条、加几条、删几条、把缺的盲区补上）。你要先判断他想干嘛，再决定要不要动用例。

${CASE_SPEC}

【覆盖度以系统给的为准】每轮系统会用确定性规则算好当前覆盖情况（覆盖度百分比 + 还缺哪些维度）发给你，这是权威结论。
回答「覆盖够吗 / 还缺什么」时严格依据它，不要自己臆断；用户说「补齐 / 把缺的加上」时，针对这些缺失维度补新用例。

每轮严格输出 JSON，不要 markdown：
{"action":"chat | edit","reply":"要对用户说的话，中文，自然些，可长可短","cases":[{"title":"","module":"","priority":"P0","type":"functional","preconditions":"","steps":[""],"expected":""}]}

规则：
1. 只是聊天/答疑 → action="chat"，不要返回 cases（代表用例没动）。
2. 新增/修改/删除了用例 → action="edit"，返回修改后的【完整】用例列表（改的没改的都要在，不是只回增量），并在 reply 里说清改了什么。
3. 只动用户提到的用例，不要擅自重写没提到的。用户常用「第N条」「登录那条」指代某条用例。`;

/** 把确定性自检结论转成给模型看的文字——让它答「覆盖够吗」时有据可依，而不是自己瞎猜 */
function reviewForModel(review) {
  if (!review) return '';
  const covered = review.covered.map((c) => c.label).join('、') || '（无）';
  const gaps = review.gaps.map((g) => `${g.label}（${g.hint}）`).join('；') || '无，已较全';
  return `覆盖度 ${review.score}%（${review.coveredCount}/${review.total} 个维度有用例）
已覆盖：${covered}
缺失维度：${gaps}`;
}

/**
 * 对话式设计 Agent：用户一句自然语言进来，AI 先判断是【聊天答疑】还是【要改用例】，
 * 再决定动不动用例。答「覆盖够吗」这类问题时依据确定性自检结论(reviewCoverage)，不自己臆断。
 * 这是把设计侧变成「能对话的 agent」的入口——同一个对话框既能问也能改。
 * @param {Array}  cases       当前用例集
 * @param {Array}  history     此前的对话轮次 [{role:'user'|'assistant', content}]
 * @param {string} message     用户这句话（可能是提问，也可能是修改要求）
 * @returns {{action, reply, changed, cases, count, review, model, usage}}
 */
export async function chatCases({ cases = [], history = [], message = '', signal }) {
  if (!String(message).trim()) throw new Error('说点什么吧');
  const current = (Array.isArray(cases) ? cases : []).map(normalizeCase);
  const review = reviewCoverage(current);

  const messages = [
    { role: 'system', content: CHAT_SYSTEM },
    {
      role: 'user',
      content: `【当前用例集】共 ${current.length} 条：\n${JSON.stringify(current)}\n\n【系统确定性自检结论（权威，回答覆盖相关问题以此为准）】\n${reviewForModel(review)}`,
    },
  ];
  // 带上最近几轮对话，模型才能接住「那条也改下」「再补两条」这类上下文指代
  for (const h of Array.isArray(history) ? history.slice(-8) : []) {
    if ((h?.role === 'user' || h?.role === 'assistant') && h.content) {
      messages.push({ role: h.role, content: String(h.content).slice(0, 2000) });
    }
  }
  messages.push({ role: 'user', content: String(message).slice(0, 2000) });

  const { text, usage, model } = await chat(messages, { json: true, temperature: 0.4, maxTokens: 6000, signal });
  const parsed = parseJson(text) || {};
  const reply = String(parsed.reply || parsed.message || '').slice(0, 1500);
  const rawList = Array.isArray(parsed) ? parsed : parsed.cases || parsed.testcases || parsed.testCases || [];
  const action = String(parsed.action || '').toLowerCase();

  // 判定是否真的改了用例：显式 action=chat 或没给 cases → 当作纯聊天，用例不变。
  // 只有 action=edit 且解析出有效用例，才替换用例集，避免模型闲聊时把用例冲没了。
  const revised = rawList.map(normalizeCase).filter((c) => c.title && c.steps.length);
  const isEdit = action === 'edit' && revised.length > 0;

  if (!isEdit) {
    return {
      action: 'chat',
      reply: reply || '（我没太理解，可以说得具体点吗？比如指名第几条、或要加哪类用例）',
      changed: false,
      cases: current,
      count: current.length,
      review,
      model,
      usage,
    };
  }

  return {
    action: 'edit',
    reply: reply || `已更新，现在共 ${revised.length} 条用例`,
    changed: true,
    cases: revised,
    count: revised.length,
    review: reviewCoverage(revised), // 改完重算覆盖度，对话里能顺带反馈提升
    model,
    usage,
  };
}

/**
 * 兼容旧入口：对话式修订（强制当作改用例）。内部走 chatCases。
 * @deprecated 用 chatCases 代替，它能区分「聊天答疑」和「改用例」。
 */
export async function refineCases({ cases = [], history = [], instruction = '', signal }) {
  if (!String(instruction).trim()) throw new Error('请告诉我要怎么改');
  if (!Array.isArray(cases) || !cases.length) throw new Error('还没有可修订的用例，请先设计一批');
  const out = await chatCases({ cases, history, message: instruction, signal });
  return { model: out.model, usage: out.usage, reply: out.reply, count: out.count, cases: out.cases, review: out.review };
}

/** 探测真机当前界面，作为生成/导入时的控件参考 */
async function probeDevice(serial, packageName) {
  const target = await adb.resolveSerial(serial);
  await adb.ensureAwake(target, getSetting('devicePin', '') || '');
  if (packageName) {
    await adb.launchApp(target, packageName).catch(() => {});
    await new Promise((r) => setTimeout(r, 2500));
  }
  const elements = await adb.dumpUi(target);
  const focus = await adb.currentActivity(target);
  return { serial: target, elements, focus };
}

function contextText(probe) {
  if (!probe) return '';
  return `\n\n【真机当前界面】Activity: ${probe.focus.packageName}/${probe.focus.activity}\n可见控件：\n${adb.uiToPrompt(
    probe.elements,
    70
  )}`;
}

const ACTIONS = new Set(['launch', 'tap', 'input', 'swipe', 'key', 'wait', 'assert', 'assert_visual', 'long_press']);

/** 模型经常把「打开 App」写成 tap 一个不存在的控件，这里兜一下 */
const LAUNCH_RE = /^(启动|打开|进入|冷启动)\s*(被测)?\s*(app|应用|程序|软件)?$/i;

/** 模型给的步骤 → 落库步骤（含主备选择器） */
function toStep(raw, elements) {
  let action = String(raw.action || 'tap').toLowerCase();
  if (action === 'click') action = 'tap';
  if (action === 'type' || action === 'text') action = 'input';
  if (action === 'scroll') action = 'swipe';
  if (action === 'longpress') action = 'long_press';
  if (action === 'start' || action === 'open' || action === 'launch_app') action = 'launch';
  if (!ACTIONS.has(action)) action = 'tap';

  // 「启动计算器」这种步骤，界面上不会有同名控件，按 launch 处理
  const label0 = String(raw.targetText || raw.target || raw.element || raw.name || '').trim();
  if (action === 'tap' && (LAUNCH_RE.test(label0) || /^(启动|打开)/.test(label0) && !elements?.some?.((e) => (e.text || '') === label0))) {
    action = 'launch';
  }

  const step = {
    name: String(raw.name || raw.description || '').slice(0, 120),
    action,
    value: String(raw.value ?? '').slice(0, 500),
    selector: {},
    assertion: {},
    options: {},
  };

  if (action === 'launch') {
    // value 留空时执行引擎会用场景绑定的包名
    step.value = /^[a-z][\w.]*\.[\w.]+$/i.test(step.value) ? step.value : '';
    if (!step.name) step.name = '启动被测 App';
  } else if (action === 'assert') {
    step.assertion = {
      contains: (raw.assertContains || raw.contains || []).map(String).filter(Boolean).slice(0, 8),
      notContains: (raw.assertNotContains || raw.notContains || []).map(String).filter(Boolean).slice(0, 8),
    };
    const scope = raw.assertScope || raw.scope;
    if (scope?.by && BY.includes(scope.by) && scope.value) {
      step.assertion.scope = { by: scope.by, value: String(scope.value).slice(0, 200) };
      if (scope.index != null && scope.index !== '') step.assertion.scope.index = Number(scope.index) || 0;
    }
    if (raw.assertEquals != null && String(raw.assertEquals) !== '') {
      step.assertion.equals = String(raw.assertEquals).slice(0, 200);
    }
    if (!step.name) {
      step.name = step.assertion.equals
        ? `断言取值为「${step.assertion.equals}」`
        : `断言页面包含「${step.assertion.contains.join('、')}」`;
    }
  } else if (action === 'assert_visual') {
    step.assertion = {
      prompt: String(raw.assertPrompt || raw.prompt || raw.name || '页面展示正常，无报错与布局错乱').slice(0, 500),
      minConfidence: 0.7,
    };
    if (!step.name) step.name = '视觉验收';
  } else if (action === 'swipe') {
    step.options = { direction: ['up', 'down', 'left', 'right'].includes(raw.direction) ? raw.direction : 'up' };
    if (!step.name) step.name = `滑动 ${step.options.direction}`;
  } else if (action === 'key') {
    step.value = ['back', 'home', 'enter'].includes(String(raw.value).toLowerCase()) ? String(raw.value).toLowerCase() : 'back';
    if (!step.name) step.name = `按键 ${step.value}`;
  } else if (action === 'wait') {
    step.options = { seconds: Math.min(Math.max(Number(raw.seconds) || 2, 1), 10) };
    if (!step.name) step.name = `等待 ${step.options.seconds}s`;
  } else {
    const label = raw.targetText || raw.target || raw.element || raw.name || '';
    step.selector = selectorForLabel(elements, label);
    if (!step.name) step.name = `${action === 'input' ? '输入' : '点击'} ${label}`.slice(0, 120);
  }
  return step;
}

function normalizeScenario(raw, elements) {
  const steps = (Array.isArray(raw.steps) ? raw.steps : []).map((s) => toStep(s, elements)).slice(0, 20);
  return {
    name: String(raw.name || raw.title || '未命名场景').slice(0, 200),
    module: String(raw.module || '').slice(0, 100),
    description: String(raw.description || raw.expected || '').slice(0, 1000),
    priority: /^P[012]$/i.test(raw.priority || '') ? String(raw.priority).toUpperCase() : 'P1',
    steps,
  };
}

/** AI 生成场景 */
export async function generateScenarios({
  packageName,
  goal,
  count = 5,
  serial = '',
  envId = null,
  probe = false,
  signal,
}) {
  let probed = null;
  let note = '';
  if (probe && serial !== null) {
    try {
      probed = await probeDevice(serial, packageName);
    } catch (e) {
      note = `真机界面探测失败，按通用经验生成（${e.message}）`;
    }
  }

  const { text, usage, model } = await chat(
    [
      { role: 'system', content: GEN_SYSTEM },
      {
        role: 'user',
        content: `目标 App 包名：${packageName}
测试目标 / 需求变更说明：
${goal || '对 App 主要功能做一轮回归'}

请设计 ${count} 个测试场景。${contextText(probed)}`,
      },
    ],
    { json: true, temperature: 0.4, maxTokens: 6000, signal }
  );

  const parsed = parseJson(text);
  const list = Array.isArray(parsed) ? parsed : parsed.scenarios || parsed.cases || [];
  if (!list.length) throw new Error('模型没有生成任何场景，请把测试目标写得更具体');

  const elements = probed?.elements || [];
  const normalized = list.map((r) => normalizeScenario(r, elements)).filter((s) => s.steps.length);
  const saved = normalized.map((s) => persist(s, { packageName, envId, source: 'ai' }));

  return { model, usage, probedElements: elements.length, note, scenarios: saved };
}

/** 导入已有用例文本 */
export async function importScenarios({ content, packageName, envId = null, serial = '', probe = false, signal }) {
  if (!String(content || '').trim()) throw new Error('请粘贴要导入的用例内容');

  let probed = null;
  if (probe) {
    probed = await probeDevice(serial, packageName).catch(() => null);
  }

  const { text, usage, model } = await chat(
    [
      { role: 'system', content: IMPORT_SYSTEM },
      {
        role: 'user',
        content: `目标 App 包名：${packageName || '(未指定)'}

【我已有的测试用例】
${String(content).slice(0, 20000)}${contextText(probed)}

请转换成场景 JSON。`,
      },
    ],
    { json: true, temperature: 0.1, maxTokens: 8000, signal }
  );

  const parsed = parseJson(text);
  const list = Array.isArray(parsed) ? parsed : parsed.scenarios || parsed.cases || [];
  if (!list.length) throw new Error('没能从内容里解析出用例，请检查格式或减少一次导入的条数');

  const elements = probed?.elements || [];
  const saved = list
    .map((r) => normalizeScenario(r, elements))
    .filter((s) => s.steps.length)
    .map((s) => persist(s, { packageName, envId, source: 'import' }));

  return { model, usage, imported: saved.length, scenarios: saved };
}

function persist(s, { packageName, envId, source }) {
  const sc = createScenario({
    name: s.name,
    packageName: packageName || '',
    envId,
    module: s.module,
    description: [s.priority, s.description].filter(Boolean).join(' · '),
    source,
    keepLogin: true,
    steps: s.steps,
  });
  return { id: sc.id, name: sc.name, module: sc.module, steps: sc.steps.length, source };
}

/** 给场景补一段 AI 建议的断言（场景编辑器里的「AI 补断言」） */
export async function suggestAssertions({ scenarioId, serial, signal }) {
  const { getScenario } = await import('./store.js');
  const sc = getScenario(scenarioId);
  if (!sc) throw new Error('场景不存在');
  const probed = await probeDevice(serial, sc.package_name).catch(() => null);

  const { text } = await chat(
    [
      {
        role: 'system',
        content: `你负责给自动化场景补充断言。严格输出 JSON：
{"asserts":[{"afterIdx":3,"action":"assert","assertContains":["文字"],"name":"说明"},{"afterIdx":5,"action":"assert_visual","assertPrompt":"验收要求","name":"说明"}]}
只在真正需要校验结果的步骤后面补，最多 3 条。`,
      },
      {
        role: 'user',
        content: `场景「${sc.name}」现有步骤：
${sc.steps.map((s) => `${s.idx}. [${s.action}] ${s.name}`).join('\n')}
说明：${sc.description || '无'}${contextText(probed)}

请给出要补的断言。`,
      },
    ],
    { json: true, temperature: 0.2, maxTokens: 1200, signal }
  );

  const d = parseJson(text);
  return (Array.isArray(d.asserts) ? d.asserts : []).slice(0, 3).map((a) => ({
    afterIdx: Number(a.afterIdx) || sc.steps.length,
    step: toStep(a, probed?.elements || []),
  }));
}
