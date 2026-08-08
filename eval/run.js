/**
 * 离线 eval：用录制好的界面 XML 和判定输入，零设备、零 token 地回归「程序判卷」这一半。
 *
 * 为什么值得单独做一层 eval：
 *   平台最危险的错误不是「跑挂了」，而是「判 pass 但其实 fail」——它会把缺陷放进生产。
 *   所以这里把 false-positive（误判通过）单列为门禁指标：只要 >0，退出码非 0，CI 直接红。
 *
 * 两类 fixture，对应「取数→断言」契约的两段确定性代码：
 *   kind=assert：给一份真机 dump 的 UI XML + 一个 check，跑 parseUiXml + buildAssertion + textAssert，
 *                验证断言引擎在这份界面上的判断是否符合预期（覆盖 scope 钉控件、equals 归一化等）。
 *   kind=judge ：给验收标准 + 若干校验记录 + 模型自述判定，跑确定性 judge，
 *                验证「模型说通过不算数」这道门禁是否守得住（覆盖历史三个缺陷）。
 *
 * fixture 放在 eval/fixtures/*.json，加一个文件就多一条永久回归，不用改这里。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { judge } from '../server/src/judge.js';
import { parseUiXml } from '../server/src/adb.js';
import { textAssert } from '../server/src/runner.js';
import { buildAssertion } from '../server/src/agent.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIX_DIR = path.join(HERE, 'fixtures');

/** 一条 assert fixture：在录制的界面上跑真实断言引擎 */
function runAssert(fx) {
  const xml = fx.xml ?? fs.readFileSync(path.join(FIX_DIR, fx.uiFile), 'utf8');
  const elements = parseUiXml(xml);
  const scopeEl = fx.check?.ref != null ? elements.find((e) => Number(e.ref) === Number(fx.check.ref)) : null;
  const assertion = buildAssertion(fx.check || {}, scopeEl);
  const res = textAssert(elements, assertion, fx.vars || {});
  return { pass: res.ok, detail: res.message };
}

/** 一条 judge fixture：把判定输入喂给确定性门禁 */
function runJudge(fx) {
  const v = judge({
    acceptance: fx.acceptance || [],
    verifications: fx.verifications || [],
    modelVerdict: fx.modelVerdict,
    hardFailure: fx.hardFailure || '',
    modelMessage: fx.modelMessage || '',
  });
  return { pass: v.verdict === 'pass', verdict: v.verdict, detail: v.message };
}

/** 一条 fixture 的「实际结果」和「是否算通过」 */
function evaluate(fx) {
  if (fx.kind === 'assert') {
    const r = runAssert(fx);
    return { predictedPass: r.pass, expectedPass: !!fx.expect.ok, ok: r.pass === !!fx.expect.ok, got: r.pass ? 'ok' : 'fail', want: fx.expect.ok ? 'ok' : 'fail', detail: r.detail };
  }
  if (fx.kind === 'judge') {
    const r = runJudge(fx);
    return { predictedPass: r.pass, expectedPass: fx.expect.verdict === 'pass', ok: r.verdict === fx.expect.verdict, got: r.verdict, want: fx.expect.verdict, detail: r.detail };
  }
  throw new Error(`未知 fixture 类型：${fx.kind}`);
}

function loadFixtures() {
  if (!fs.existsSync(FIX_DIR)) return [];
  return fs
    .readdirSync(FIX_DIR)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => ({ file: f, ...JSON.parse(fs.readFileSync(path.join(FIX_DIR, f), 'utf8')) }));
}

function main() {
  const fixtures = loadFixtures();
  if (!fixtures.length) {
    console.error('没有找到任何 fixture（eval/fixtures/*.json）');
    process.exit(1);
  }

  console.log(`\nPathfinder 离线 eval —— ${fixtures.length} 条 fixture\n`);
  let passed = 0;
  let falsePos = 0; // 判 pass 但预期 fail —— 最危险，单列门禁
  let falseNeg = 0; // 判 fail 但预期 pass
  const failures = [];

  for (const fx of fixtures) {
    let r;
    try {
      r = evaluate(fx);
    } catch (e) {
      r = { ok: false, got: `ERROR:${e.message}`, want: '(未抛错)', predictedPass: false, expectedPass: true, detail: e.message };
    }
    const fp = r.predictedPass && !r.expectedPass;
    const fn = !r.predictedPass && r.expectedPass;
    if (r.ok) passed++;
    if (fp) falsePos++;
    if (fn) falseNeg++;
    const mark = r.ok ? '✓' : '✗';
    const tag = fp ? ' ⚠️ 误判通过' : fn ? ' ⚠️ 漏判' : '';
    console.log(`  ${mark} [${fx.kind}] ${fx.name}  期望=${r.want} 实际=${r.got}${tag}`);
    if (!r.ok) failures.push(`${fx.name}（${fx.file}）：期望 ${r.want}，实际 ${r.got}｜${r.detail}`);
  }

  const total = fixtures.length;
  console.log(`\n结果：通过 ${passed}/${total}`);
  console.log(`误判通过(判 pass 实际 fail)：${falsePos}   ← 门禁指标，必须为 0`);
  console.log(`漏判(判 fail 实际 pass)：${falseNeg}`);

  if (failures.length) {
    console.log('\n未通过的用例：');
    for (const f of failures) console.log(`  - ${f}`);
  }

  // 门禁：有任何不匹配，或出现哪怕一次误判通过，都判失败
  if (passed !== total || falsePos > 0) {
    console.log('\n❌ eval 未通过\n');
    process.exit(1);
  }
  console.log('\n✅ eval 全部通过，无误判通过\n');
}

main();
