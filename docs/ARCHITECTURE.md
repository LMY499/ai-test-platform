# 架构深潜：Pathfinder 的 Agent 内核

> 这份文档面向想看清「AI 测试 Agent 到底怎么保证不误判」的读者。它从内核出发，讲清四件事：**决策循环**怎么转、**确定性判定**为什么单独成一个纯函数、**轨迹编译与重放**怎么让回归零成本、以及一路上的**护栏**。所有说法都对应到具体代码，可点开对照。

配套阅读：[README](../README.md) 顶部有这套流程的 Mermaid 全景图。

---

## 0. 一句话主张

> **AI 负责取数和操作，判定通过与否由确定性代码说了算。**

AI 测试最危险的失败不是「跑挂了」，而是「判 pass 但其实 fail」——它会把缺陷放进生产。Pathfinder 的每一处设计都在防这一件事：模型可以决定下一步点哪、可以声称「我做完了」，但**一条验收标准算不算达成，只取决于是否有一次真实跑过、真实通过的确定性断言把它绑定证实了**。这条边界由 [judge.js](../server/src/judge.js) 这个纯函数守住，并被离线 eval 和单测钉死。

---

## 1. 四个角色，各司其职

| 角色 | 文件 | 能做什么 | **不能**做什么 |
|---|---|---|---|
| 决策者（LLM） | `agent.js` `decide()` | 读界面、决定下一步动作、声称验收达成 | 给坐标、自己判 pass、点不可逆按钮 |
| 执行者 | `agent.js` `act()` / `runner.js` | 把动作翻译成 adb 指令、在真实控件树上跑断言 | 解释「算不算通过」 |
| 判定者 | `judge.js`（纯函数） | 逐条给验收标准算 verified/failed/unverified、给最终 verdict | 碰设备、碰模型、碰数据库 |
| 记账者 | `evidence.js` | 把每步 JSON / 断言 UI XML / LLM 原始收发 / verdict 落盘 | 影响判定结果 |

关键在于**判定者和决策者彻底解耦**：judge 只吃「验收标准 + 校验记录 + 模型自述」三样纯数据，不知道设备存在。这既是安全边界，也是「能离线 eval」的前提（见 §5）。

---

## 2. 决策循环（agent.js `agentLoop`）

Agent 每一轮做同一件事：读界面 → 问模型 → 执行 → 取证。核心循环在 [agent.js:217](../server/src/agent.js) `agentLoop`。

```
for round in 1..maxRounds:
  1. adb.dumpUiRaw(serial)         → 控件树 elements + 原始 XML
  2. screenSignature(elements)     → 界面指纹，和上轮比，判「卡死」
  3. decide({elements,history,met}) → LLM 输出下一步动作 JSON（只含 ref，不含坐标）
  4. runAgentStep(d)               → 执行动作 / 跑断言 / 落证据
     ├─ 校验失败(hardFail) → 立即判 failed，退出
     └─ 动作成功 → 编译成可重放步骤，push 进 actions[]
  5. d.action === 'finish' → 交给 judge 出最终 verdict
```

### 2.1 模型只回 ref，坐标后端算

这是整套设计里最小但最关键的一刀。每轮 `adb.uiToPrompt(elements, 70)` 把控件树压成带 `ref` 序号的紧凑文本喂给模型，[system prompt（agent.js:50）](../server/src/agent.js) 的铁律第 1 条写死：

> 只能点 ref 在当前控件列表里的控件，不许编 ref，不许给坐标。

模型返回 `{"action":"tap","ref":12}`，后端在 `act()`（[agent.js:165](../server/src/agent.js)）里用 `elements.find(e => e.ref === 12).bounds` 换算中心点坐标再 tap。**模型永远碰不到像素**——它想瞎猜坐标都没有出口。ref 编错了（指向不存在的控件）也不会误点：`runAgentStep` 里 `pick(d.ref)` 返回 null 时，这一步记 fail 并回灌给模型「ref 不存在，请重选」，不算任务失败。

### 2.2 断言在真实控件树上跑

模型的 `check` 动作不是「模型看一眼说通过」，而是走确定性断言引擎。`runAgentStep` 里 `d.action === 'check'` 分支（[agent.js:378](../server/src/agent.js)）调用 `buildAssertion(d.check, scopeEl)` 生成断言结构，再用 `runner.js` 的 `textAssert` 在**当轮真实控件文本**上校验——和手工步骤、和轨迹重放用的是同一个断言引擎。视觉断言（`check_visual`）同理走 `vision.js`。

### 2.3 卡死检测与步数上限

- **卡死**：`screenSignature(elements)` 连续 `STUCK_LIMIT=3`（[agent.js:33](../server/src/agent.js)）轮不变，就往 history 里塞一句「界面连续 N 轮没变化，之前的点击没生效，必须换一条路」，逼模型换策略而不是继续点同一个控件。
- **步数上限**：`rounds = clamp(mission.max_steps, 3, ROUND_CAP=60)`。跑满仍没 finish，直接判 fail（`已执行 N 轮仍未完成目标`），避免死循环烧 token。

---

## 3. 确定性判定（judge.js）——本项目的核心

[judge.js](../server/src/judge.js) 不碰设备、不碰数据库、不调模型，是**纯函数**，因此能被离线大量样例反复喂。`judge({acceptance, verifications, modelVerdict, hardFailure, modelMessage})` 逐条给验收标准算状态，优先级：

```
failed（有校验没过） > verified（有真实校验通过） > unverified（没被证过）
```

其中「真实校验」的定义卡在一个集合上（[judge.js:18](../server/src/judge.js)）：

```js
const REAL_KINDS = new Set(['text', 'visual']);   // 注意：不含 'visual_skipped'
```

### 3.1 判定顺序（judge.js 的 4 道闸）

1. **执行期硬失败**（`hardFailure` 有值）→ 直接 `fail`。真实断言没过，模型说什么都不算。
2. **模型诚实上报 `blocked`**（未登录 / 包没装）→ 尊重，判 `blocked`（不是 fail）。
3. **模型自己认为 `fail`** → 尊重（它可能看到了控件树查不出的缺陷）。
4. **模型声称 `pass`** → 这里才是门禁真正把关处：任一条验收 `failed` 即 fail；有 `unverified` 即 fail；全部 `verified` 才 pass。无验收标准时，至少要有一次真实校验才允许 pass，否则 fail。

### 3.2 修掉的三个「误判通过」缺陷

judge.js 的存在，是为了系统性地堵住三个真实踩过的坑（也是离线 eval 里的三条 judge fixture）：

| # | 缺陷 | 过去 | 现在 |
|---|---|---|---|
| ① | 验收标准认模型自述 | `acceptance[i].met=true` 就算达成 | 必须有一次**绑定到该序号**且真实通过的断言，否则 `unverified` |
| ② | 跳过的视觉校验算数 | 未配置视觉模型时 `visual_skipped` 被当成一次真实校验 | `kind='visual_skipped'` 不在 `REAL_KINDS`，不计入 |
| ③ | 一次 check 顶全部 | 做过任意一次 check（哪怕无关）就允许判 pass | 逐条验收各自取证，`criteria` 数组逐条算 |

### 3.3 校验记录怎么绑到验收标准

模型每轮可以在 `d.acceptance:[{index,met,evidence}]` 里声称「第 index 条达成了」。`claimedIndices(d, len)`（[judge.js:143](../server/src/judge.js)）把这些序号提取出来，`toVerifications({indices, ok, kind, detail})`（[judge.js:163](../server/src/judge.js)）把「一次校验结果」展开成绑定到各序号的 `Verification` 记录。**注意**：模型声称的 `met` 只用来取「它想验证哪几条」这个序号；这一条最终算不算 verified，仍要看这次 `textAssert`/`visualAssert` 的真实 `ok`。声称与证实彻底分离。

---

## 4. 轨迹编译与重放——回归零成本

Agent 找路要烧 token、要几分钟。但**同一个用例第二次跑，路径通常没变**。所以 Pathfinder 在 agent 首次跑通时，把走过的每一步「编译」成一条可重放轨迹，之后回归直接重放，零模型调用。

### 4.1 编译：ref → 选择器

难点在于 agent 的动作是「点 ref=12」，而 `ref` 只在当轮控件列表里有意义，换一次运行就失效。`compileAction({d, el, name})`（[agent.js:122](../server/src/agent.js)）在编译时就地把当轮命中的控件对象 `el` 转成**主备选择器**（`buildAssertion` 里：有 `resId` 用 resId，没有就退化成类名+下标）。这样轨迹和手工录制的步骤是**同一种结构**，能直接喂给 `runner.js` 的 `execStep` 重放，也能被人打开看、手动改。

### 4.2 重放：同一套执行引擎

`replayTrace`（[agent.js:530](../server/src/agent.js)）逐步调 `runner.js` 的 `runOne`——**和手工步骤完全同一个引擎**，所以选择器自愈、断言范围、变量替换这些能力在重放里全是现成的。任何一步 fail 就整体返回，交由 `runMission` 决定是否降级。

### 4.3 三种模式与降级

`runMission`（[agent.js:562](../server/src/agent.js)）的 `mode`：

- `auto`（默认）：有轨迹先重放；重放挂了**自动降级**回 agent 重新找路，找到就把新路径存为新版本轨迹（旧版停用）。
- `agent`：强制重新找路（改了需求、想重新探路时用）。
- `replay`：只重放不降级（**CI 里要确定性时用**）。

自愈找回的选择器会写回轨迹（`replayTrace` 里 `actions[i].selector = r.selector`），标记待人确认，否则每次回放都要再花一次自愈的钱。

---

## 5. 离线 eval：让「AI 取数」那半段也能脱离真机回归

因为 judge 是纯函数、断言引擎吃的是控件树文本，`uiautomator dump` 出来的界面 XML 可以录成 fixture，于是**整条「取数 → 断言 → 判定」链路都能离线复现**。[eval/run.js](../eval/run.js) 跑两类契约：

- `kind=assert`：给一份真机 dump 的 UI XML + 一个 check，跑 `parseUiXml → buildAssertion → textAssert`，验证断言引擎在这份界面上判得对不对。
- `kind=judge`：给验收标准 + 校验记录 + 模型自述，跑 judge，验证「模型说通过不算数」这道门禁守没守住。

**门禁指标是「误判通过数」（判 pass 但预期 fail），必须为 0**，否则退出码非 0，CI 直接红（见 [.github/workflows/ci.yml](../.github/workflows/ci.yml)）。加一个 JSON fixture 就多一条永久回归——这是把「AI 靠谱」这件事变成可回归资产的关键。

---

## 6. 护栏总览

| 护栏 | 位置 | 作用 |
|---|---|---|
| 坐标后端算 | `act()` | 模型碰不到像素，杜绝瞎猜坐标 |
| ref 校验 | `runAgentStep` `pick()` | 编造的 ref 不会误点，回灌重选 |
| 不可逆动作拦截 | `runAgentStep` `DESTRUCTIVE` 正则 | 目标没要求就禁点退出登录/删除/支付/下单等 |
| 卡死检测 | `screenSignature` + `STUCK_LIMIT` | 原地打转就逼模型换路 |
| 步数上限 | `ROUND_CAP` | 防死循环烧 token |
| 硬失败即停 | `agentLoop` `out.hardFail` | 断言真没过就当场判 fail，不给模型找借口 |
| 确定性判定 | `judge.js` | 模型自述不采信，逐条验收各自取证 |
| 生产环境保护 | `assertTestEnv` | 预发/生产环境批量执行需显式勾选确认 |

不可逆动作正则（[agent.js:36](../server/src/agent.js)）：

```js
const DESTRUCTIVE = /退出登录|注销|删除|清空|解绑|支付|立即购买|提交订单|确认付款|立即付款|格式化|恢复出厂|卸载|注销账号/;
```

命中且目标/验收标准里没提到这件事，就拦截并回灌「这属于不可逆操作，禁止点击，请换别的路」。

---

## 7. 为什么不用 LangChain

Agent 决策循环是手写 `fetch` + 严格 JSON 契约（`llm.js`），没有引入任何 Agent 框架。理由直接指向本项目的核心主张：

- **每一次模型调用的输入输出都可控、可落盘、可离线回放**（`evidence.js` 把 LLM 原始收发按轮次存盘）。
- **判定与取数彻底解耦**——judge 不在调用链里，而是拿纯数据独立裁决。这正是能做确定性 eval 的前提。
- 框架的「自动重试 / 自动记忆 / 自动工具选择」会把这些边界模糊掉，而这个项目要证明的恰恰是「边界清晰才安全」。

---

## 延伸

- 判定引擎源码与三缺陷注释：[server/src/judge.js](../server/src/judge.js)
- Agent 内核（决策/编译/重放/护栏）：[server/src/agent.js](../server/src/agent.js)
- 断言引擎与自愈：[server/src/runner.js](../server/src/runner.js)、[server/src/selector.js](../server/src/selector.js)
- 离线 eval 与 fixtures：[eval/run.js](../eval/run.js)、[eval/fixtures/](../eval/fixtures/)
