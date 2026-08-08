/**
 * 确定性判定引擎（Pathfinder 的核心设计）。
 *
 * 一句话原则：**模型负责取数和操作，判定通过与否由这里的确定性代码说了算。**
 * 模型可以声称「我完成了」，但一条验收标准算不算数，取决于是否有一次
 * 真实跑过、真实通过的确定性断言把它验证了——绑不上就是「未取证」，不予采信。
 *
 * 这个模块是纯函数，不碰设备、不碰数据库、不调模型，因此可以在离线 eval 和
 * 单元测试里被大量样例反复喂。这是它单独成文件的全部理由。
 *
 * 修掉的三个历史缺陷：
 *   1. 验收标准原来是模型自述 met[i]，和真实断言没有绑定 → 现在必须有 verified 的证据。
 *   2. 视觉断言在未配置视觉模型时被跳过却算作一次「真实校验」 → 现在 kind='visual_skipped' 不计。
 *   3. 只要做过任意一次 check（哪怕和验收标准无关）就允许判 pass → 现在逐条验收都要各自被证。
 */

/** 判定为「真实证据」的校验类型：确定性文本断言、真正跑过的视觉断言 */
const REAL_KINDS = new Set(['text', 'visual']);

/**
 * @typedef {Object} Verification 执行过程中产生的一条校验记录
 * @property {number|null} index   它验证的验收标准序号（0 起）；null 表示未绑定到具体标准
 * @property {boolean} ok          这次校验是否通过
 * @property {'text'|'visual'|'visual_skipped'} kind 校验类型
 * @property {string} [detail]     人类可读的说明（进报告）
 * @property {string} [evidence]   证据文件相对路径或截图 URL
 */

/**
 * @param {Object} p
 * @param {string[]} p.acceptance          验收标准文本数组
 * @param {Verification[]} p.verifications  执行过程中收集到的所有校验记录
 * @param {'pass'|'fail'|'blocked'} [p.modelVerdict] 模型自己给的判定（仅作参考/兜底）
 * @param {string} [p.hardFailure]          执行期出现的硬失败原因（有值即直接判 fail）
 * @param {string} [p.modelMessage]         模型的一句话说明，进报告用
 * @returns {{verdict:'pass'|'fail'|'blocked', criteria:Array, realChecks:number, message:string}}
 */
export function judge({ acceptance = [], verifications = [], modelVerdict, hardFailure = '', modelMessage = '' } = {}) {
  const list = Array.isArray(verifications) ? verifications : [];
  const realChecks = list.filter((v) => v && v.ok && REAL_KINDS.has(v.kind)).length;

  // 逐条验收标准算状态：failed（有校验没过）> verified（有真实校验通过）> unverified（没被证过）
  const criteria = acceptance.map((text, i) => {
    const mine = list.filter((v) => v && Number(v.index) === i);
    const failed = mine.find((v) => v.ok === false);
    const passed = mine.find((v) => v.ok === true && REAL_KINDS.has(v.kind));
    const skippedOnly = !passed && mine.some((v) => v.kind === 'visual_skipped');

    let status = 'unverified';
    let evidence = '';
    if (failed) {
      status = 'failed';
      evidence = failed.detail || failed.evidence || '';
    } else if (passed) {
      status = 'verified';
      evidence = passed.detail || passed.evidence || '';
    } else if (skippedOnly) {
      status = 'unverified';
      evidence = '视觉校验被跳过（未配置视觉模型），不作为通过证据';
    }
    return { index: i, text, status, evidence };
  });

  // 1) 执行期硬失败：真实断言没过，直接失败，模型说什么都不算
  if (hardFailure) {
    return {
      verdict: 'fail',
      criteria,
      realChecks,
      message: `执行期出现硬失败：${hardFailure}`,
    };
  }

  // 2) 模型诚实上报被环境阻塞（未登录/包没装等）：尊重，判 blocked
  if (modelVerdict === 'blocked') {
    return {
      verdict: 'blocked',
      criteria,
      realChecks,
      message: modelMessage || '被环境阻塞，无法继续',
    };
  }

  // 3) 模型自己认为没达成：尊重其 fail（它可能看到了控件树查不出的缺陷）
  if (modelVerdict === 'fail') {
    return {
      verdict: 'fail',
      criteria,
      realChecks,
      message: modelMessage || '模型判定未达成目标',
    };
  }

  // 4) 模型声称通过——这里才是确定性门禁真正把关的地方
  const failedOnes = criteria.filter((c) => c.status === 'failed');
  if (failedOnes.length) {
    return {
      verdict: 'fail',
      criteria,
      realChecks,
      message: `${failedOnes.length} 条验收标准的校验未通过：${failedOnes.map((c) => `#${c.index + 1} ${c.text}`).join('；')}`,
    };
  }

  if (!acceptance.length) {
    // 没有任何验收标准 → 无法确定性地证明「做成了」。要么至少做过一次真实校验，
    // 要么只能判 fail，不允许「什么都没验就算通过」。
    if (realChecks >= 1) {
      return { verdict: 'pass', criteria, realChecks, message: modelMessage || '无显式验收标准，但已通过真实校验' };
    }
    return {
      verdict: 'fail',
      criteria,
      realChecks,
      message: '没有设置验收标准，且整个执行过程没有做过任何一次真实校验，无法判定通过',
    };
  }

  const unverified = criteria.filter((c) => c.status !== 'verified');
  if (unverified.length) {
    return {
      verdict: 'fail',
      criteria,
      realChecks,
      message: `还有 ${unverified.length} 条验收标准没有被真实校验证实：${unverified
        .map((c) => `#${c.index + 1} ${c.text}`)
        .join('；')}${modelMessage ? `（模型说法：${modelMessage}）` : ''}`,
    };
  }

  return {
    verdict: 'pass',
    criteria,
    realChecks,
    message: modelMessage || '目标达成，全部验收标准均通过真实校验',
  };
}

/**
 * 把一个决策里模型声称「已满足」的验收标准序号提取成数组。
 * 兼容两种写法：d.check.acceptance:[0,1] 显式指定，或 d.acceptance:[{index,met}] 里 met=true 的。
 */
export function claimedIndices(d = {}, acceptanceLen = Infinity) {
  const out = new Set();
  const explicit = d?.check?.acceptance;
  if (Array.isArray(explicit)) {
    for (const x of explicit) {
      const i = Number(x);
      if (Number.isInteger(i) && i >= 0 && i < acceptanceLen) out.add(i);
    }
  }
  for (const a of d?.acceptance || []) {
    const i = Number(a?.index);
    if (Number.isInteger(i) && i >= 0 && i < acceptanceLen && a?.met) out.add(i);
  }
  return [...out];
}

/**
 * 把一次校验结果 + 模型声称验证的验收标准，展开成若干条 Verification。
 * 没绑定到任何标准时，仍产出一条 index=null 的记录（用于统计「做过几次真实校验」）。
 */
export function toVerifications({ indices = [], ok, kind, detail = '', evidence = '' }) {
  if (!indices.length) return [{ index: null, ok, kind, detail, evidence }];
  return indices.map((index) => ({ index, ok, kind, detail, evidence }));
}
