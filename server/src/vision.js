/**
 * 视觉验收：把截图交给视觉模型，判断页面是否「看起来正常」。
 * 控件树断言只能查文字，查不出布局错乱、图片不出、图表画歪这类问题，所以补一层视觉判断。
 * 模型必须给出置信度，低置信度只提示不判失败，避免视觉模型自身的幻觉把用例判死。
 */
import fs from 'node:fs';
import { chat, parseJson, visionConfigured, visionConfig } from './llm.js';

const VISION_SYSTEM = `你是 App UI 视觉验收专家。我给你一张 App 界面截图和一条验收要求。
请只依据截图可见内容判断是否满足要求。

重点关注：
1. 布局是否错乱（元素重叠、文字截断、控件跑出屏幕、大片空白）
2. 内容是否缺失（图片/头像/图表没加载出来、占位符、明显的 null/undefined/--）
3. 是否有报错提示、异常弹窗、加载失败、空数据页
4. 数据是否明显不合理（金额为负、日期错乱、数字与标题不符）

严格输出 JSON，不要 markdown：
{"pass": true, "confidence": 0.9, "summary": "一句话结论", "issues": [{"desc":"问题描述","severity":"high|medium|low","where":"页面上的大致位置"}]}

要求：
- confidence 表示你对这个判断的确定程度，看不清、信息不足就给低分，不要硬猜。
- 截图上没有的东西不要编造。判不了就 pass=true + confidence 低 + summary 说明看不出来。`;

function dataUrl(file) {
  const buf = fs.readFileSync(file);
  return `data:image/png;base64,${buf.toString('base64')}`;
}

/**
 * @param {string} file      本地截图绝对路径
 * @param {string} prompt    验收要求，如「首页图表正常展示，无空数据」
 * @param {number} minConfidence 低于此置信度不判失败
 */
export async function visualAssert({ file, prompt, minConfidence = 0.7, context = '', signal }) {
  if (!visionConfigured()) {
    return {
      ok: true,
      skipped: true,
      confidence: 0,
      summary: '未启用视觉模型，已跳过视觉验收（可在「系统设置 → 视觉模型」开启）',
      issues: [],
    };
  }
  if (!file || !fs.existsSync(file)) {
    return { ok: true, skipped: true, confidence: 0, summary: '没有可用截图，跳过视觉验收', issues: [] };
  }

  const { text } = await chat(
    [
      { role: 'system', content: VISION_SYSTEM },
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text: `【验收要求】${prompt || '页面展示正常，无布局错乱、无报错、无数据缺失'}${
              context ? `\n【上下文】${context}` : ''
            }`,
          },
          { type: 'image_url', image_url: { url: dataUrl(file) } },
        ],
      },
    ],
    { json: true, temperature: 0, maxTokens: 700, signal, profile: 'vision' }
  );

  const d = parseJson(text);
  const confidence = Number(d.confidence) || 0;
  const issues = Array.isArray(d.issues) ? d.issues.slice(0, 6) : [];
  const modelPass = d.pass !== false;

  // 置信度不够时不下失败结论，只把疑点记进报告
  if (!modelPass && confidence < minConfidence) {
    return {
      ok: true,
      lowConfidence: true,
      confidence,
      summary: `视觉模型认为有问题但置信度仅 ${confidence.toFixed(2)}（阈值 ${minConfidence}），不判失败：${d.summary || ''}`,
      issues,
    };
  }
  return {
    ok: modelPass,
    confidence,
    summary: d.summary || (modelPass ? '视觉验收通过' : '视觉验收未通过'),
    issues,
  };
}

export function visionStatus() {
  const v = visionConfig();
  return { enabled: v.enabled, model: v.model, baseUrl: v.baseUrl, inherited: v.inherited, ready: visionConfigured() };
}
