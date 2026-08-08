/**
 * 证据落盘（借鉴 bug-finder 的「证据落盘 + 结论门禁」）。
 *
 * 每次运行在 data/evidence/run-<id>/ 下留一份可回溯的证据包：
 *   step-<idx>-<slug>.json   每一步的决策 / 动作 / 断言输入输出 / 截图指针
 *   step-<idx>-ui.xml        断言/关键步骤当时读到的原始控件树（判定的第一手依据）
 *   llm-<seq>.json           每次模型调用的原始请求与响应（可复盘模型为什么这么决策）
 *   verdict.json             最终判定 + 逐条验收标准的证据链
 *
 * 原则：每条验收结论都要能指回这里的一个文件；指不回就在报告里标「未取证」，不许编。
 * 落盘失败绝不能影响测试主流程，因此所有写操作都吞异常。
 */
import fs from 'node:fs';
import path from 'node:path';
import { EVIDENCE_DIR } from './paths.js';

const slug = (s) => String(s || '').replace(/[^\w一-龥.-]/g, '_').slice(0, 40);

export function runDir(runId) {
  return path.join(EVIDENCE_DIR, `run-${runId}`);
}

function ensure(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    return true;
  } catch {
    return false;
  }
}

function writeJson(file, obj) {
  try {
    fs.writeFileSync(file, JSON.stringify(obj, null, 2));
    return true;
  } catch {
    return false;
  }
}

/** 开一个运行的证据目录 */
export function openEvidence(runId) {
  const dir = runDir(runId);
  ensure(dir);
  let llmSeq = 0;

  return {
    dir,
    /** 落一步的结构化证据，返回相对路径供 run_steps.message 引用 */
    step(idx, data) {
      const name = `step-${String(idx).padStart(2, '0')}-${slug(data.name || data.action?.action || 'step')}.json`;
      writeJson(path.join(dir, name), { idx, ...data, at: new Date().toISOString() });
      return path.relative(EVIDENCE_DIR, path.join(dir, name));
    },
    /** 落断言当时读到的原始 UI XML —— 判定的第一手依据 */
    ui(idx, xml) {
      if (!xml) return '';
      const name = `step-${String(idx).padStart(2, '0')}-ui.xml`;
      try {
        fs.writeFileSync(path.join(dir, name), String(xml));
        return path.relative(EVIDENCE_DIR, path.join(dir, name));
      } catch {
        return '';
      }
    },
    /** 落一次模型调用的原始输入输出 */
    llm(payload) {
      llmSeq += 1;
      const name = `llm-${String(llmSeq).padStart(2, '0')}.json`;
      writeJson(path.join(dir, name), { seq: llmSeq, ...payload, at: new Date().toISOString() });
      return path.relative(EVIDENCE_DIR, path.join(dir, name));
    },
    /** 落最终判定 */
    verdict(v) {
      writeJson(path.join(dir, 'verdict.json'), { ...v, at: new Date().toISOString() });
    },
  };
}
