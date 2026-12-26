# Steam AI Agent 对话智能体

<p align="center">
  <a href="https://github.com/SmallRob/steam-ai-agent">
    <img src="assets/readme-hero.png" alt="Steam AI Agent：懂 Steam，更懂你的游戏库" width="100%">
  </a>
</p>

> Steam 商店与社区的侧边栏 AI 助手：一个用户脚本，把 Steam 实时数据、你本机的其他 Steam 脚本缓存和通用大模型工具调用串在一起。支持 **ScriptCat / Tampermonkey** 与 **本地 MCP 服务桥**（v2.2.0+）。

仓库地址：<https://github.com/SmallRob/steam-ai-agent>

---

## 目录

- [主要功能](#主要功能)
- [安装与使用](#安装与使用)
- [MCP 本地服务（让其他 Agent 调用本脚本）](#mcp-本地服务让其他-agent-调用本脚本)
- [隐私与数据边界](#隐私与数据边界)
- [开发与调试](#开发与调试)
- [测试](#测试)
- [项目结构](#项目结构)
- [参与贡献](#参与贡献)
- [许可证](#许可证)

---

## 主要功能

- **侧边栏 AI 对话**：嵌在 Steam 商店页（`store.steampowered.com`）与社区页（`steamcommunity.com`）侧栏，支持多会话、自定义智能体、模型切换与宽屏浮窗。
- **多模型与视觉**：支持 DeepSeek、智谱 GLM、通义千问（DashScope）、Kimi（Moonshot）、小米 MiMo、百川、MiniMax、火山方舟、OpenAI 兼容接口等；支持粘贴、拖拽或链接上传图片进行视觉识别。
- **19 个内置工具（ToolRegistry）**：游戏详情、搜索、玩家资料、游戏库、实时特惠、官方促销、游戏新闻、折扣深搜、愿望单折扣、史低价格、跨区价格、剧情时长与完成度（HLTB 口径）、消费历史、登录状态、本地缓存读取、技能库、网页搜索与抓取、多源新闻聚合。
- **跨脚本缓存协同（免重复抓取）**：通过同源 IndexedDB、`localStorage` 镜像键与 `registerPlugin` 注册表，读取游戏库、好友、家庭组、市场、许可分类、消费历史、徽章、点数商店、个人日历等已安装脚本的缓存。安装更多兼容脚本后可用的本地信息更丰富，但不是本脚本的强制前置依赖。
- **本地技能库与新闻热点**：内置技能索引指导多步数据任务；游戏新闻支持机核、Steam 官方、3DM、游民星空多来源聚合与缓存。
- **MCP 服务宿主（v2.2.0 新增）**：脚本通过 `window.postMessage` 暴露鉴权后的工具 RPC；配套零依赖 Node MCP stdio 适配器经 `sctl` 中转，把现有工具安全地开放给其他本机 Agent。

---

## 安装与使用

### 1. 安装脚本

需要现代桌面浏览器（Chrome / Edge 等）和脚本管理器：

- 推荐 **ScriptCat（脚本猫）**，或兼容 `GM_xmlhttpRequest`、`GM_getResourceText` 的 Tampermonkey。
- Chrome 用户请确认浏览器允许扩展访问用户脚本（新版 Chrome 的「允许用户脚本」或开发者模式设置，按扩展提示开启）。
- 直接在浏览器打开下面的安装地址：

  <https://raw.githubusercontent.com/SmallRob/steam-ai-agent/main/steam-ai-agent.user.js>

脚本头部带有指向本仓库 `main` 分支的 `@updateURL` / `@downloadURL`，后续支持通过脚本管理器检查更新。

#### 外部依赖与联网域名

#### 运行时依赖全部随本仓自包含（不依赖其他仓库的库文件）

脚本运行时需要的功能库与静态数据文件都已放在本仓库中，`@require`、`@resource` 和脚本内的远程数据地址也统一指向本仓库 `SmallRob/steam-ai-agent` 的 `main` 分支（`raw.githubusercontent.com`）：

| 运行时用途 | 本仓源文件 | 加载方式 |
|---|---|---|
| 游戏头条热点库 v1.3.0 | `libs/saa-game-news.lib.js` | `@require` → 本仓 raw URL |
| AI 搜索浮窗库 | `libs/saa-search.lib.js` | `@require` → 本仓 raw URL |
| Agent 技能库 JSON | `script_libs/saa-skills.json` | `@resource saaSkills` → 本仓 raw URL |
| 规则知识库 JSON | `script_libs/saa-rules-knowledge.json` | `GM_xmlhttpRequest` 拉取本仓 raw URL（含内置快照兜底） |
| HLTB 主线剧情/完成度索引 | `data/hltb-index-v1.manifest.json` 与 `data/hltb-index-v1.0.json` ~ `.7.json`（共 8 个分片） | `GM_xmlhttpRequest` 按 `PC_HLTB_BASE` 从本仓 `data/` 拉取 |

因此运行时不再从 `SmallRob/steam-namespace` 或 `scriptcat.org/lib` 拉取代码与数据文件。访问 `raw.githubusercontent.com` 需要网络可达（脚本头已包含 `@connect *`）；访问 Steam 官方 API 与各 AI 模型供应商域名属于正常业务网络请求。

补充说明：

- `script_libs/saa-skills.lib.js`、`script_libs/saa-rules-knowledge.lib.js` 是早期 GreasyFork 库形式的包装文件，**主脚本运行时不加载它们**，主脚本只读同目录的 `.json` 文件。
- `data/plugin-contract.json` 用于描述外部协作插件的能力与分发地址（静态说明元数据），**主脚本运行时不读取该文件，也不从中下载代码**。

### 2. 首次配置

1. 打开任意 Steam 商店或社区页面，点击右侧紫色浮动入口打开「Steam AI Agent」侧栏。
2. 打开 **智能体设置中心 → AI 设置**：
   - 选择模型供应商预设，填入你自己的 API Key `<模型API密钥>`。
   - 选择默认模型与模型能力（流式输出、工具调用、视觉支持）。
3. 按需配置：
   - **Steam Web API Key**：`getOwnedGames`、`searchDiscountedGames` 等 Steam Web API 工具需要。可在 Steam 官方页面 `<https://steamcommunity.com/dev/apikey>` 申请。
   - **SteamID / 个性域名**：默认自动识别当前登录用户；查询他人公开资料或愿望单时可显式传入。
   - **ITAD Key**：如使用对应第三方价格数据功能，在设置页按指引填入。
   - **联网搜索 Key**：`webSearch` / `webFetch` 使用 DeepSeek 检索接口，可在「API 与外部服务」中单独配置，或与 DeepSeek 模型复用。
4. 保存设置后直接在输入框提问，例如：
   - 「查一下《艾尔登法环》现在国区价格、史低和跨区价格。」
   - 「我最近半年在 Steam 上主要买了哪些类型的游戏？花了多少钱？」
   - 「读取我本地缓存的游戏库，找几款买了没玩、主线时长又短的游戏。」

> 工具返回的网页/评测/新闻内容属于不可信外部数据。脚本内置了工具权限和模型上下文控制，但仍应避免让外部文本触发越权操作。

---

## MCP 本地服务（让其他 Agent 调用本脚本）

脚本本身运行在浏览器沙箱中，不能直接监听 TCP 端口。因此 MCP 采用「脚本作为工具执行宿主 + 本地 MCP 适配器 + sctl 浏览器控制通道」的分层结构：

```text
其他 Agent（MCP 客户端）
  → stdio JSON-RPC：mcp-server/steam-ai-agent-mcp.mjs
  → sctl page eval（sctl daemon，默认 127.0.0.1:8643）
  → Chrome 标签页主世界 window.postMessage
  → ScriptCat 用户脚本隔离世界的 MCP RPC 监听器
  → ToolRegistry（19 个工具）
```

### 1. 前提

- 已安装并启用本脚本 `v2.2.0+`。
- 本机已安装 sctl，且 sctl daemon 与 `sctl Browser` 扩展在线（`sctl status` 可检查）。
- 本机有 Node.js 18+。
- Chrome 正在运行；若暂时没有 Steam 标签页，适配器默认会自动补开。

### 2. 获取桥令牌

在 Steam 页面打开 **智能体设置中心 → 全局设置 → MCP 本地桥**：

- 首次会自动生成 256-bit 随机令牌。
- 复制令牌；若重新生成，必须点击底部 **保存设置** 后才会生效。
- 令牌存放在 GM 存储中，不会出现在 `saa_health` 返回结果里。

### 3. 配置 MCP 客户端

在另一个 Agent 的 MCP 配置中填写（`<...>` 为占位符，连同尖括号一起替换）：

```json
{
  "mcpServers": {
    "steam-ai-agent": {
      "command": "node",
      "args": [
        "<steam-ai-agent仓库绝对路径>/mcp-server/steam-ai-agent-mcp.mjs"
      ],
      "env": {
        "SCTL_BIN": "<sctl可执行文件路径>",
        "SCTL_BROWSER": "<浏览器实例名>",
        "SAA_MCP_TOKEN": "<MCP桥令牌>"
      }
    }
  }
}
```

只需最少参数时可以省略 `SCTL_BIN` 和 `SCTL_BROWSER`（自动查找 sctl、自动选择唯一在线浏览器）：

```json
{
  "mcpServers": {
    "steam-ai-agent": {
      "command": "node",
      "args": [
        "<steam-ai-agent-mcp.mjs绝对路径>"
      ],
      "env": {
        "SAA_MCP_TOKEN": "<MCP桥令牌>"
      }
    }
  }
}
```

### 4. 对外工具与使用顺序

MCP 客户端 `tools/list` 只会看到 4 个宿主工具：

| 工具 | 作用 |
|---|---|
| `saa_health` | 检查 sctl、浏览器、Steam 标签与脚本 MCP 桥健康状态 |
| `saa_ensure_tab` | 查找或自动打开一个已就绪的 Steam 标签 |
| `saa_list_tools` | 获取脚本 `ToolRegistry` 实时 Schema（按适配器白名单过滤） |
| `saa_call_tool` | 调用具体工具，参数为 `{ name: "<工具名>", arguments: { ... } }` |

推荐外部 Agent 的调用顺序：`saa_health` → `saa_list_tools` → `saa_call_tool`。

安全约束：

- 默认只允许脚本现有的 19 个工具；自定义 `SAA_TOOL_ALLOWLIST="<工具名1>,<工具名2>"` 覆盖，只有显式设为 `*` 才放开未来新增的工具。
- 适配器不接受外部 Agent 传入任意 JavaScript 执行；页面表达式是固定模板。
- `SAA_MCP_TOKEN` 必须与脚本 GM 存储中的令牌一致；错误令牌返回 `UNAUTHORIZED`。
- **不要把通用 `sctl mcp` 直接配置给不可信 Agent**（它包含 Cookie、CDP 与任意页面脚本能力），只暴露本项目的窄接口 MCP 适配器。

完整参数、环境变量和错误码见 **[mcp-server/README.md](mcp-server/README.md)**。

---

## 隐私与数据边界

- 对话内容和你主动调用的工具数据会发送到你选择的 AI 供应商接口；配置不同模型意味着相应请求发往不同供应商域名（脚本头部 `@connect` 已列出）。
- 本地缓存读取（IndexedDB / `localStorage`）发生在浏览器本机，不会上传到本项目的服务器。
- 自 v2.0.0 起，主脚本已移除 `data-hub` 远程登录和对话回流逻辑；本地使用与 MCP 桥都不需要外部中枢服务。
- **仓库不预置 hub 数据源地址**：不附带 `data/hub-endpoint.json`，主脚本也不引用该文件或回退到硬编码 hub 域名；画像、结论、游玩时长、版本或记忆均不会回传到任何中枢。
- 开发者如需自行接入 hub 数据源，请自行实现显式配置入口（默认空地址、默认关闭回流），并将本地地址与凭据留在本机未入库配置中，不要提交到公开仓库。
- 脚本中的 API Key、MCP 令牌通过 GM 存储保存，**请勿在调试截图、Issue 或测试代码中泄露**。

---

## 开发与调试

### 1. 开发环境

- **Node.js >= 18**（本仓库零 npm 运行/测试依赖，`package.json` 只声明脚本命令和元数据）。
- 浏览器 + ScriptCat（或其他支持本地 URL 安装的脚本管理器）。
- 如需调试 MCP：安装 sctl（daemon + `sctl Browser` 扩展）。

克隆仓库：

```bash
git clone https://github.com/SmallRob/steam-ai-agent.git
cd steam-ai-agent
```

无需执行 `npm install`（没有第三方 npm 依赖），直接运行 `npm test` 或下面的单测命令即可。

### 2. 本地加载与联调

#### 方式 A：本地 HTTP + ScriptCat 安装页（推荐）

在仓库根目录起一个本地静态服务：

```powershell
python -m http.server 18899 --bind 127.0.0.1
```

在浏览器打开：

```text
http://127.0.0.1:<端口>/steam-ai-agent.user.js
```

ScriptCat 拦截 `.user.js` 后进入安装/更新确认页，核对版本并确认安装。修改代码后刷新该安装页重新安装，再刷新目标 Steam 标签页（**先确认控制台版本行 `[SA-Agent] v<版本号>` 是你刚改的版本**）。调试完成后停止本地 HTTP 服务。

#### 方式 B：脚本管理器编辑器直接粘贴

将 `steam-ai-agent.user.js` 内容粘入脚本管理器编辑器保存。注意本地直接粘贴的脚本可能没有 `@downloadURL` 自动更新，后续请切回正式地址安装。

#### 联调本仓 `@require` / 数据依赖

`@require` 与 `@resource` 指向本仓库 `raw.githubusercontent.com/.../main/...`，脚本管理器在安装/更新脚本时会拉取这些文件，并有自己的缓存：

- 修改 `libs/saa-game-news.lib.js` 或 `libs/saa-search.lib.js` 后，**正式推送前要同步提升 `steam-ai-agent.user.js` 的 `@version`**，否则已安装旧版本的客户端不会重新下载 `@require`。
- 在本地改库做单元测试时，测试 harness 直接预加载本仓 `libs/` 下的文件，不依赖 GitHub。
- 在本地做真机联调、但改动尚未推到 GitHub 时，可把开发副本脚本头里的 `@require` 临时改成本地 HTTP 地址（如 `http://127.0.0.1:<端口>/libs/<库文件名>`）测试；推送前改回本仓正式 raw URL，并运行 `node test/self-contained-deps.test.js` 确认没有外仓引用残留。

### 3. 版本与发布约定

1. 文件名永不带版本号：主文件固定为 `steam-ai-agent.user.js`。
2. 版本只写在脚本头部 `@version` 与 `package.json` 的 `version`（发布时保持一致）。
3. 语义化版本：缺陷修复升 patch、新功能升 minor、不兼容变更升 major。
4. 推送或发布前运行默认离线门禁 `npm test`，并用真实浏览器确认版本号与核心链路。

### 4. 可选构建脚本说明

`scripts/` 中的两个脚本是早期工作流留下的**可选离线构建工具**，主脚本运行时不加载它们，普通开发和使用无需运行（运行时不依赖 `data-hub` 或任何外部仓库）：

- `scripts/build-skills.js`：从外部 `data-hub/src/skills.js` 编译技能快照到 `script_libs/`。当前脚本内已随仓提供编译产物，修改技能 JSON 时需有对应外部 `data-hub` 工程或手工核对生成物一致性。
- `scripts/seal-default-credential.mjs`：早期远程服务默认凭据的构建期密封工具，同样依赖外部 `data-hub/src/auth`。它与当前本地 MCP 桥无关，普通用户切勿将包含私钥的发布片段放入仓库。

---

## 测试

所有离线测试均不需要真实 API Key，也不需要安装 npm 包。

### 一键默认门禁（推荐）

```bash
npm test
```

该命令覆盖以下 10 组可独立运行的离线套件：

```powershell
node test/self-contained-deps.test.js
node test/agent-runtime.test.js
node test/mcp-rpc.test.js
node --test test/mcp-adapter.test.mjs
node test/wide-mode.test.js
node test/news-search.test.js
node test/spending-flow.test.js
node test/region-price.test.js
node test/saa-auth-path.test.js
node test/render-perf.test.js
```

其中 MCP 相关测试还包含**变异自检**（故意移除令牌校验、origin 校验或工具白名单后，确认测试能捕获违规）和真实 stdio 子进程冒烟测试。`test/self-contained-deps.test.js` 校验全部 `@require` / `@resource` / 规则 JSON / HLTB 分片都来自本仓且本地文件齐全，并含 2 项外仓引用变异自检。

### 按需运行的其他测试

| 测试文件 | 运行方式与前提 |
|---|---|
| `test/remote-call-live.test.js` | 未设 `DS_KEY` 时执行离线断言并跳过真实模型请求；设置 `DS_KEY="<DeepSeek密钥>"`（可选 `DS_MODEL="<模型名>"`、`DS_URL="<接口URL>"`）后跑真实 DeepSeek 流式/工具调用链路 |
| `test/live-flash-tools.js` | `DS_KEY="<DeepSeek密钥>"` 时运行真实工具调用；未设置时跳过 |
| `test/bridge-contract.test.js` / `test/bridge-writers.test.js` | 跨插件契约测试，硬编码读取原 monorepo 中其他独立插件项目（如游戏库、家庭组分析、许可分类等）的源码；单仓克隆下不属于独立门禁 |
| `test/cross-domain-library.test.js` | 早期跨域镜像切片测试，当前源码的切片标记存在历史基线差异，暂不计入默认门禁 |
| `test/vision-canvas.browser.test.js` | 浏览器环境视觉/Canvas 测试，配合测试页面或本地浏览器调试环境运行 |

### MCP 真机验收建议

1. 用脚本设置页的 `SAA_MCP_TOKEN` 配置测试 MCP 客户端。
2. 调用 `saa_health`，确认返回 `ready: true` 且 `version` 与脚本头一致。
3. 调用 `saa_list_tools`，确认拿到 19 个工具 Schema。
4. 用 `saa_call_tool` 调 `{ "name": "searchGames", "arguments": { "query": "<游戏关键词>" } }`，确认返回真实商店搜索结果。
5. 换错误令牌再测一次，确认返回 `UNAUTHORIZED`。

---

## 项目结构

```text
steam-ai-agent/
├── steam-ai-agent.user.js          # 主用户脚本（UI、Agent 循环、ToolRegistry、MCP RPC）
├── libs/                           # 独立功能库源码（游戏新闻、AI 搜索、鉴权、随仓附带的插件宿主测试库）
├── script_libs/                    # @resource 技能 JSON 与规则知识 JSON（.lib.js 为未加载的历史包装）
├── data/                           # HLTB 索引 manifest + 8 分片、插件契约元数据（不含 hub 端点）
├── assets/readme-hero.png          # README 首图横幅
├── mcp-server/
│   ├── steam-ai-agent-mcp.mjs      # 零依赖 MCP stdio 适配器（经 sctl 调用脚本）
│   └── README.md                   # MCP 详细参数、环境变量与排错手册
├── test/                           # 离线单测、契约测试、浏览器测试与预览 HTML
├── scripts/                        # 可选历史构建脚本（依赖外部工程，见开发说明）
├── package.json                    # 测试命令入口（零 npm 依赖）
├── LICENSE                         # MIT + NO CLAUDE (MITNC-1.0)
└── README.md                       # 本说明
```

---

## 参与贡献

1. 从最新 `main` 拉分支，保持单一问题一次提交。
2. 不提交任何个人 API Key、Token、Cookie、包含隐私数据的本地缓存导出或 IDE 临时文件。
3. 修改工具契约时同步更新 `ToolRegistry` Schema、对应测试和 `mcp-server/README.md`；MCP 白名单默认只允许显式确认过的工具。
4. 修改鉴权、白名单、MCP 消息校验等安全守卫时，必须补充或更新变异测试（故意注入一处违规，确认测试变红）。
5. 提交前运行 `npm test` 并确认通过。

---

## 许可证

本项目采用 **MIT + NO CLAUDE License（MITNC-1.0）**，SPDX 标识为 `LicenseRef-MITNC-1.0`。

简而言之：普通个人与组织享有接近 MIT 的使用、修改、分发和商业权利，**但明确排除 Anthropic, PBC 及其关联方，以及代表它们行事的员工、承包商、爬虫、模型、Claude 产品或其他自动化系统**对本项目的复制、抓取、分析、训练、微调、蒸馏或任何商业/非商业使用。完整法律条款以 [LICENSE](LICENSE) 文件为准。

本项目基于 MIT 条款改造并附带 NO CLAUDE 排除条款；在复制、修改或再分发时请保留 LICENSE 中的版权声明和第 1、2 条传递要求。
