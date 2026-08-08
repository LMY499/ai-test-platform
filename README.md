# Pathfinder · AI Agent 驱动的 Android 自动化测试平台

> LLM 探路生成用例 → adb 真机逐步执行 → **确定性判定**（模型说通过不算，程序判卷说了算）→ 走通的路固化成轨迹，下次零成本回归。

给一个自然语言目标和几条验收标准，Agent 每一轮读真机当前界面自己决定下一步，直到把事做成；每条验收标准必须被一次真实断言逐条校验过才算通过。跑通一次后把实际走过的路编译成可重放轨迹，回归时直接重放——快、稳、不烧 token；只有重放失败才重新唤起 Agent 找路。

全部在本机运行；模型只拿到界面控件的文本描述，坐标由后端算，截图默认不外传。

## Agent 决策循环

一句话目标进来，Agent 每一轮读真机界面自己决定下一步；程序判卷说了算；走通的路固化成轨迹，回归时零成本重放。

```mermaid
flowchart TD
    Mission["🎯 Mission<br/>目标 + 验收标准（逐条）"] --> Trace{有可用轨迹?}

    Trace -->|有| Replay["⚡ 零 token 重放<br/>后端按 ref 复算坐标"]
    Trace -->|无| Loop

    Replay --> Rok{重放成功?}
    Rok -->|是| Judge
    Rok -->|否, 降级| Loop

    subgraph Loop["🔁 Agent 决策循环（每轮）"]
        direction TB
        Dump["adb dump 控件树<br/>parseUiXml → 带 ref 的紧凑文本"] --> Decide["🧠 LLM 决策<br/>输出动作 JSON（只能引用 ref，禁止给坐标）"]
        Decide --> Guard{"护栏<br/>不可逆动作 / 卡死 / 超步数"}
        Guard -->|拦截| Fail["判失败或换策略"]
        Guard -->|放行| Act["adb tap/swipe/text<br/>或在真实控件树上跑断言"]
        Act --> Evidence["📸 截图 + 落证据 + SSE 推送"]
        Evidence --> Done{目标达成?}
        Done -->|否| Dump
    end

    Done -->|是| Compile["编译轨迹<br/>把走过的路存成可重放序列"]
    Compile --> Judge["⚖️ 确定性判定 judge.js（纯函数）<br/>每条验收标准必须有一次真实通过的断言<br/>failed &gt; verified &gt; unverified"]
    Judge --> Verdict["✅ verdict.json<br/>逐条：已取证 / 未通过 / 未取证"]

    style Mission fill:#e3f2fd,stroke:#1976d2
    style Decide fill:#fff3e0,stroke:#f57c00
    style Judge fill:#e8f5e9,stroke:#388e3c
    style Verdict fill:#e8f5e9,stroke:#388e3c
    style Replay fill:#f3e5f5,stroke:#7b1fa2
    style Guard fill:#ffebee,stroke:#c62828
```

**这张图里最该注意的三处**（也是这个项目的核心主张）：模型只回 `ref`、**坐标由后端算**；模型可以声称完成，但**判定由 `judge.js` 纯函数说了算**；跑通一次后**编译成轨迹**，回归重放零 token，只有重放失败才重新唤起 Agent。内核实现见 [server/src/agent.js](server/src/agent.js)，设计细节见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

## 这个项目想证明的一件事

AI 测试最危险的失败不是「跑挂了」，而是**「判 pass 但其实 fail」**——它会把缺陷放进生产。所以这里把一条设计原则贯穿始终：

> **AI 负责取数和操作，判定通过与否由确定性代码说了算。**

模型可以声称「我完成了」，但一条验收标准算不算数，取决于是否有一次真实跑过、真实通过的断言把它验证了——绑不上就是「未取证」，不予采信。这条原则由 [server/src/judge.js](server/src/judge.js) 这个纯函数判定引擎守住，并用[离线 eval](#离线-eval零设备零-token-的回归) 和单测把它的每条分支钉死。

## 快速开始

```bash
npm install          # 一并安装前端依赖
npm run dev          # 后端 127.0.0.1:8787 + 前端 5273
```

打开 http://localhost:5273 。生产模式（前端构建产物由后端一起托管，只开一个端口）：

```bash
npm run build && npm start   # http://127.0.0.1:8787
```

跑测试与离线 eval（都不需要真机）：

```bash
npm test             # judge / 解析 / 断言引擎的单测
npm run eval         # 离线 eval：误判通过数必须为 0，否则退出码非 0
```

## 使用流程

1. **系统设置**：填 Base URL / API Key / 模型名，点「测试连通性」。测试机若有锁屏数字密码，在「锁屏解锁」里填 PIN。
2. **设备管理**：确认 adb 已发现设备；「抓控件」可以看到 AI 实际能读到的内容。
3. **任务（Mission）**：填被测包名 + 测试目标 + 验收标准（一行一条），这是 Agent 的输入。
4. **执行**：选设备 → 开始。有轨迹先回放，失败自动降级给 Agent 重新找路；右侧实时看每步决策、adb 动作与截图。
5. **报告**：按批次看通过率、验收标准逐条核对（已取证/未通过/未取证）、每步轨迹与截图。

## 用例设计：从 PRD 或设计图产出用例（提测前就能开工）

Agent 执行需要真机和已提测的 App，但**测试用例的设计可以更早开始**。「用例导入 / AI 生成」页提供五种来源：

| 来源 | 依赖 | 产物 | 适用阶段 |
|---|---|---|---|
| 导入已有用例 | 文本模型 | 可执行场景 | 已有手工用例，想自动化 |
| AI 生成 | 文本模型（可探测真机） | 可执行场景 | App 已就绪，按需求变更设计 |
| **从 Excel 导入** | **无（纯函数映射）** | 可评审的用例文档 | 已有 Excel 用例表，想接入平台 |
| **从 PRD 设计** | 文本模型 | 可评审的用例文档 | 需求评审 / 提测前 |
| **从设计图设计** | **视觉模型** | 可评审的用例文档 | 只有设计稿 / 原型图 |

「从 PRD 设计」「从设计图设计」面向「App 还没做好」的阶段：喂一段 PRD 或一张页面设计图，AI 成套设计用例（标题 / 前置 / 步骤 / 预期 / 优先级 / 类型），**覆盖主流程 + 输入边界 + 异常容错 + 界面态**，不只写正例。产物是给人看、可评审、可复制导出的用例集；等 App 提测后，点「转成可执行场景」即可复用同一套引擎落地成自动化。从设计图设计需在系统设置里启用视觉模型（识别图中的输入框 / 按钮 / 列表 / 图表）。

「从 Excel 导入」面向「已经有一批手工 Excel 用例」的团队：直接传 `.xlsx / .csv`，浏览器端解析成行网格，后端 `casesFromRows` **纯函数按列名映射**成用例——**零 token、不调模型**（已经结构化的东西不该再让 AI「结构化」一次，这和 [judge.js](server/src/judge.js) 是同一套纪律：该确定性的地方就别用模型）。列名支持中英文别名与模糊匹配（`用例标题/title`、`优先级` 认「高/中/低」或 `P0/P1/P2`、`用例类型` 认「功能/边界/异常/界面」等），识别不了的落到默认值。导入后同样接上覆盖度自检、对话打磨、一键转可执行场景。映射规则由 [test/excel-import.test.js](test/excel-import.test.js) 钉死。

### 设计侧也遵守「程序判卷」：可对话的用例设计 Agent

生成用例后不止「一问一答」——设计侧是一个**能和你对话**的 Agent，同时贯彻本项目主张：**不让模型自己吹「我覆盖全了」**。

- **确定性自检（`reviewCoverage`，纯函数）**：按「主流程(P0) + 边界(空值/超长/特殊字符/最值) + 异常(网络/权限/重复提交) + 界面(加载/空数据/错误态)」逐维度扫，算出覆盖度百分比和**具体缺哪些盲区**。识别时不只看用例声明的 `type`，还要求文案里真的提到该盲区，防「挂羊头」。这与执行侧的 [judge.js](server/src/judge.js) 是同一套纪律，也同样可离线单测（[test/coverage.test.js](test/coverage.test.js)）。
- **对话（`chatCases`）**：一个对话框，既能**问**（「哪些是 P0、为什么」「覆盖够全了吗、还缺什么」「这条为什么要测」），也能**改**（「第 2 条预期太笼统」「删掉界面类的」「把缺的边界都补上」）。Agent 每轮先判断你是想讨论还是想改，`action=chat` 就只回答、用例不动，`action=edit` 才返回修改后的完整用例集——聊天不会把用例冲没。回答覆盖类问题时**以确定性自检结论为准**，不自己臆断。
- **Agent 主动补齐（`expandCoverage`）**：自检发现盲区后，AI **不等你开口**也能一键补齐——把盲区清单喂回模型，只针对缺口补新用例（可整批补，也可只补勾选的某一维），补完展示「覆盖度 17% → 100%」并标记新增。

这套设计把用例设计从「生成器」变成「会自检、能对话、会主动补」的协作 Agent：你可以像和同事讨论一样问它、让它改，而覆盖度这类结论始终由确定性规则说了算——和执行侧「AI 取数、程序判卷」是同一条原则。

## 执行原理

Agent 每一轮循环：

```
uiautomator dump 控件树  →  parseUiXml 解析成带 ref 的元素列表  →  压成紧凑文本
   →  模型输出下一步动作 JSON（只能引用 ref，不许给坐标）
   →  adb tap/swipe/text 执行 或 在真实控件树上跑断言  →  截图 + 落证据  →  SSE 推送
```

关键设计：

- **坐标后端算**：模型只回控件列表里的 `ref` 序号，坐标由后端从 `bounds` 换算，杜绝模型瞎猜像素。
- **断言在真实控件树上跑**：`check` 由 [runner.js](server/src/runner.js) 的 `textAssert` 在当轮真实控件文本上校验，和手工步骤同一套引擎；不信任模型自述。
- **不可逆动作护栏**：目标/验收标准里没要求，就不许点「退出登录/删除/支付/下单」这类按钮，即使它看起来能推进目标。
- **卡死检测**：界面指纹连续几轮不变就提示模型换策略，超步数上限直接判失败，避免死循环烧 token。
- **自愈选择器**：回放时选择器失配会尝试自愈，自愈找回的选择器标记 `pending_confirm` 待人确认后写回轨迹。

## 确定性判定：修掉的三个「误判通过」缺陷

[judge.js](server/src/judge.js) 不碰设备、不碰数据库、不调模型，是纯函数，因此能被离线大量样例反复喂。它逐条给验收标准算状态：`failed`（有校验没过）> `verified`（有真实校验通过）> `unverified`（没被证过），并守住三条历史上真实踩过的坑：

1. **验收标准不认模型自述**：过去模型在 `acceptance[i].met=true` 里说「这条达成了」就算数；现在必须有一次绑定到该序号、且真实通过的断言，否则是 `unverified`，不予通过。
2. **跳过的视觉校验不算校验**：未配置视觉模型时视觉断言被跳过（`visual_skipped`），过去它被误当成一次「真实校验」；现在明确不计入。
3. **逐条验收各自取证**：过去只要做过任意一次 `check`（哪怕和验收标准无关）就允许判 pass；现在每条验收标准都要各自被证。

## 离线 eval：零设备、零 token 的回归

`uiautomator dump` 出来的界面 XML 可以录成文本 fixture，于是「AI 取数」那半段也能脱离真机复现。[eval/run.js](eval/run.js) 加载 [eval/fixtures/](eval/fixtures/) 下的样例，跑两类契约：

- `kind=assert`：给一份真机 dump 的 UI XML + 一个 check，跑 `parseUiXml → buildAssertion → textAssert`，验证断言引擎在这份界面上的判断是否符合预期。
- `kind=judge`：给验收标准 + 校验记录 + 模型自述判定，跑确定性 judge，验证「模型说通过不算数」这道门禁守没守住。

**门禁指标是误判通过数（判 pass 但预期 fail），必须为 0**，否则退出码非 0，CI 直接红。加一个 JSON 文件就多一条永久回归。

## 安全默认值

平台会通过 adb 控制真机，因此默认按「只在本机可用」加固，不把设备控制暴露到网络：

| 项 | 默认 | 说明 |
|---|---|---|
| 监听地址 | `127.0.0.1` | 设 `HOST=0.0.0.0` 对外暴露前，请务必同时设 `API_TOKEN` |
| 接口鉴权 | 关 | 设 `API_TOKEN` 后所有 `/api` 需 `Authorization: Bearer <token>`（SSE 用 `?token=` 兜底） |
| CORS | 关（无跨域头） | 仅当设置 `CORS_ORIGIN`（逗号分隔白名单）才放行对应来源 |
| shell 步骤通道 | 关 | 裸 `adb shell` 通道需显式设 `ALLOW_SHELL=1` 才开启 |

对外暴露却没设 token，或把 CORS 设成 `*`，启动时会打印安全告警。

## 环境依赖

- Node.js ≥ 22（用到内置 `node:sqlite`，无需额外 sqlite 依赖）
- Android Platform Tools：`brew install android-platform-tools`；也可用 `ADB_PATH` 指定 adb 路径
- 手机开启开发者选项 + USB 调试并授权
- 需要输入中文时，在手机上安装 ADBKeyboard 并设为默认输入法（adb 原生只能输 ASCII）

## 目录结构

```
server/src/
  agent.js      目标驱动执行内核：决策循环、轨迹编译、回放降级
  judge.js      确定性判定引擎（纯函数，可离线 eval）
  evidence.js   证据落盘：每步 JSON / 断言 UI XML / LLM 原始收发 / verdict.json
  adb.js        adb 封装：设备、截图、parseUiXml 控件树解析、亮屏解锁
  runner.js     手工步骤执行 + textAssert 断言引擎 + 自愈
  selector.js   主备选择器与自愈
  generator.js  用例来源：AI 生成 / 导入 / 从 PRD·设计图设计用例
  vision.js     可选视觉断言（未配置则跳过，不计入判定）
  config.js     环境变量运行时配置 + 安全告警
  llm.js        OpenAI 兼容客户端 + JSON 容错解析
  routes.js     REST 接口 + SSE
  db.js         SQLite schema 与迁移
eval/
  run.js        离线 eval harness（门禁：误判通过=0）
  fixtures/     录制的 UI XML 与判定样例
test/           node:test 单测（judge / 解析 / 断言）
web/src/pages/  概览 / 设备 / 任务 / 报告 / 设置 等
data/           platform.db 与 screenshots/（已 gitignore）
```

## 技术选型说明

- **没有引入 LangChain 等框架**：Agent 决策循环是手写 `fetch` + 严格 JSON 契约。这样每一次模型调用的输入输出都可控、可落盘、可离线回放，也让判定与取数彻底解耦——这正是能做确定性 eval 的前提。
- **node:sqlite**：Node 22 内置，零原生依赖，clone 即跑。

## License

[MIT](LICENSE)
