# Steam AI Agent MCP 服务使用说明

`steam-ai-agent-mcp.mjs` 是一个零第三方依赖的本地 MCP stdio 服务适配器，让其他本机 Agent 调用 ScriptCat 中 **Steam AI Agent 对话智能体** 的内置工具。

调用链路：

```text
外部 Agent
  → MCP stdio（JSON-RPC）
  → steam-ai-agent-mcp.mjs（工具白名单 / 参数校验）
  → sctl page eval（127.0.0.1:8643 + CDP）
  → window.postMessage（跨用户脚本世界通信）
  → Steam AI Agent ToolRegistry
```

> 所有 `<xxx>` 均为参数占位符。替换时请连同尖括号一起替换：字符串占位符在 JSON 中保留双引号，整数占位符（如 `<Steam标签页ID>`）替换为纯数字、不要保留引号。

---

## 1. 运行前提

| 依赖 | 要求 |
|---|---|
| 用户脚本管理器 | ScriptCat（或其他兼容用户脚本管理器），已安装并启用 **Steam AI Agent 对话智能体 `v2.2.0` 或更高版本** |
| sctl | daemon 可运行，sctl Browser 扩展已连接 |
| 浏览器 | Chrome 正在运行，已登录 Steam（查询个人资料、库、愿望单、消费等私有数据时必需） |
| Node.js | `Node.js >= 18`，可通过 `node` 命令启动 |
| Steam 标签页 | 可预先打开 `store.steampowered.com` 或 `steamcommunity.com`；未打开时适配器默认会自动补开 |

检查 sctl 状态：

```powershell
sctl status -o json
sctl browsers -o json
```

如果存在多个在线浏览器，建议在 MCP 配置中显式填写 `SCTL_BROWSER`，避免适配器报 `BROWSER_AMBIGUOUS`。

---

## 2. 获取 MCP 桥令牌

1. 在 Steam 商店或社区页面打开 **智能体设置中心**。
2. 进入 **全局设置**，向下找到 **MCP 本地桥**。
3. 复制自动生成的 **MCP 桥令牌**，或点击 **重新生成** 后点击底部 **保存设置**。

令牌规则：

- 长度为 24–128 位。
- 字符集为字母、数字、`-`、`_`。
- 保存在用户脚本的 `sa_mcp_token` 存储项中。
- 外部 Agent 的 `SAA_MCP_TOKEN` 必须与脚本设置中的令牌一致，否则返回 `UNAUTHORIZED`。
- 令牌用于本地桥鉴权，请勿公开提交到仓库或写进日志。

---

## 3. 配置到 MCP 客户端

在目标 Agent 的 MCP 配置文件中加入：

```json
{
  "mcpServers": {
    "steam-ai-agent": {
      "command": "node",
      "args": [
        "<steam-ai-agent-mcp.mjs绝对路径>"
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

常见环境配置示例（仅示意占位符，不含真实令牌）：

- `<steam-ai-agent-mcp.mjs绝对路径>`：`<仓库根目录>/mcp-server/steam-ai-agent-mcp.mjs`
- `<sctl可执行文件路径>`：`<系统盘>/Users/<用户名>/AppData/Local/sctl/bin/sctl.exe`

最简配置只需显式传令牌，其余走默认自动发现：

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

---

## 4. 环境变量

| 环境变量 | 是否必填 | 默认值 | 说明 |
|---|---|---|---|
| `SAA_MCP_TOKEN` | 建议必填 | 空 | 与脚本「MCP 桥令牌」一致；缺失时 RPC 调用报 `TOKEN_MISSING` |
| `SCTL_BIN` | 否 | 自动从 PATH 与 `%LOCALAPPDATA%\sctl\bin\sctl.exe` 查找 | sctl 可执行文件路径 `<sctl可执行文件路径>` |
| `SCTL_BROWSER` | 否 | 唯一在线的 sctl Browser 实例 | 浏览器实例名或 ID 前缀 `<浏览器实例名>` |
| `SAA_TAB_ID` | 否 | 自动选择 Steam 标签页 | 优先使用的标签页 ID `<Steam标签页ID>` |
| `SAA_TOOL_ALLOWLIST` | 否 | 内置 19 个工具 | 自定义工具白名单 `<工具名1>,<工具名2>`；设为 `*` 显式放开所有当前及未来注册工具 |
| `SAA_RPC_PROBE_TIMEOUT_MS` | 否 | `8000` | 页面桥健康探测超时（毫秒）`<超时毫秒数>` |
| `SAA_ENSURE_TIMEOUT_MS` | 否 | `45000` | 自动打开 Steam 标签后等待脚本就绪的超时（毫秒）`<超时毫秒数>` |
| `SAA_POLL_INTERVAL_MS` | 否 | `1500` | 等待脚本就绪的轮询间隔（毫秒）`<轮询间隔毫秒数>` |

---

## 5. 对外 MCP 工具

外部 Agent 通过 MCP `tools/list` 只能看到这 4 个工具。不要给其他 Agent 直接暴露通用的 `sctl mcp`，因为它包含 `cookies`、`cdp_send`、任意 `page_eval` 等更高权限能力。

### 5.1 `saa_health`

检查 sctl、浏览器、Steam 标签和脚本桥状态。

参数模板：

```json
{
  "browser": "<浏览器实例名>",
  "tabId": <Steam标签页ID>,
  "domain": "<store或community>",
  "ensure": <true或false>,
  "timeoutMs": <超时毫秒数>
}
```

- 所有参数均可选；不传时自动探测浏览器和 Steam 标签。
- `ensure: true` 时，没有可用标签会自动打开并等待脚本就绪。
- 健康但无标签时返回 `ready: false`，并携带 `error.code`（如 `SAA_TAB_NOT_FOUND`）。

### 5.2 `saa_ensure_tab`

确保有一个已加载 MCP 桥的 Steam 标签可用，必要时主动打开。

参数模板：

```json
{
  "browser": "<浏览器实例名>",
  "domain": "<store或community>",
  "url": "<Steam官方HTTPS地址>",
  "timeoutMs": <超时毫秒数>
}
```

- `domain` 只接受 `store` 或 `community`，默认 `store`。
- `url` 只允许 `https://store.steampowered.com/` 或 `https://steamcommunity.com/` 对应域名的地址，其他 URL 返回 `INVALID_ARGS`。

### 5.3 `saa_list_tools`

读取用户脚本内真实的 `ToolRegistry` 工具 Schema，并按 MCP 白名单过滤。

参数模板：

```json
{
  "browser": "<浏览器实例名>",
  "tabId": <Steam标签页ID>,
  "domain": "<store或community>",
  "includeDisabled": <true或false>,
  "ensure": <true或false>,
  "timeoutMs": <超时毫秒数>
}
```

建议外部 Agent 先调用 `saa_health` 和 `saa_list_tools`，确认脚本版本和可用工具，再调用 `saa_call_tool`。

### 5.4 `saa_call_tool`

调用一个 Steam AI Agent 内置确定性工具。

参数模板：

```json
{
  "name": "<工具名>",
  "arguments": {
    "<参数名>": "<参数值>"
  },
  "browser": "<浏览器实例名>",
  "tabId": <Steam标签页ID>,
  "domain": "<store或community>",
  "ensure": <true或false>,
  "timeoutMs": <超时毫秒数>
}
```

外层约束：

- `name`：必填，工具名，例如 `<工具名>`。
- `arguments`：对象，直接对应 `ToolRegistry` 该工具的 `parameters` Schema。
- `timeoutMs`：`2000`–`120000`，默认 `45000`。
- 指定 `tabId` 时只探测该标签，不会偷偷切换标签。

---

## 6. 底层 19 个默认白名单工具速查

以下示例中的 `<xxx>` 均替换为实际参数值。

| 工具名 | 常用参数模板 | 用途 |
|---|---|---|
| `getGameDetail` | `{"appid":"<AppID>"}` | 游戏详情、价格、好评率、发行日期 |
| `searchGames` | `{"query":"<游戏关键词>"}` | 中英文游戏搜索 |
| `getPlayerSummary` | `{"steamId":"<SteamID或个性域名>"}` | 玩家昵称、等级、游戏数；不传 `steamId` 自动取当前用户 |
| `getOwnedGames` | `{"steamId":"<SteamID>"}` | 游戏库与游玩时长（需要 Steam Web API Key） |
| `getSpecialDeals` | `{"category":"<分类>","minDiscount":<最低折扣百分比>,"limit":<返回条数>}` | 实时特惠榜 |
| `getOfficialDeals` | `{"sections":"<分区列表>","limit":<每区条数>}` | 促销活动、每日优惠、特惠与官方新闻聚合 |
| `getGameNews` | `{"game":"<游戏名称>","appid":"<AppID>","count":<条数>,"type":"<类型>"}` | 游戏新闻（`game` 与 `appid` 二选一，`appid` 优先） |
| `searchDiscountedGames` | `{"minDiscount":<最低折扣百分比>,"sort":"<排序>","count":<扫描条数>,"limit":<返回条数>}` | 深度折扣检索（需要 Steam Web API Key） |
| `getWishlistDeals` | `{"steamId":"<SteamID>","onlyDiscounted":<true或false>,"limit":<条数>}` | 愿望单与折扣 |
| `getPriceHistory` | `{"appid":"<AppID>"}` | 史低、现价与是否为 Steam 史低 |
| `getMultiRegionPrices` | `{"appid":"<AppID>","regions":["<地区代码1>","<地区代码2>"],"refresh":<true或false>}` | 跨区价格对比 |
| `readPluginCache` | `{"plugin":"<插件标识>","mode":"<list/inspect/query>","key":"<缓存键>","topN":<条数>}` | 读取其他本地 Steam 脚本的 IndexedDB/localStorage 缓存 |
| `getStoryData` | `{"appids":[<AppID数字>],"sort":"<story/sci/year/playtime>","topN":<条数>}` | 主线剧情时长、发行年份与剧情完成度；不传 `appids` 走游戏库模式 |
| `readSkill` | `{"name":"<技能id>","section":"<小节id>","query":"<检索词>","limit":<条数>}` | 读取本地 Agent 操作技能库；参数均可选 |
| `getSpendingHistory` | `{"mode":"<summary或detail>","category":"<类别>","topN":<笔数>,"months":<月数>,"force":<true或false>}` | 消费历史、退款、市场流水分析 |
| `getSteamLoginStatus` | `{}` | 检查 Steam 登录状态 |
| `webSearch` | `{"query":"<搜索关键词>","topN":<条数>}` | 联网搜索（需脚本内已配置搜索 Key） |
| `webFetch` | `{"url":"<网页URL>","maxChars":<字符上限>}` | 抓取网页正文（成功率依赖站点，优先用 `webSearch`） |
| `getGameNewsDigest` | `{"sources":"<来源列表>","perSource":<每源条数>,"force":<true或false>,"chineseOnly":<true或false>}` | 游戏新闻多来源聚合摘要 |

---

## 7. 返回格式与安全约定

MCP `tools/call` 的结果同时包含：

- `content[0].text`：格式化 JSON 文本。
- `structuredContent`：同一份结构化对象。
- `isError`：外层桥调用是否失败。

成功调用模板：

```json
{
  "ok": true,
  "contentTrust": "untrusted-page-content",
  "tool": "<工具名>",
  "durationMs": <耗时毫秒数>,
  "browser": "<浏览器实例名>",
  "tab": {
    "browser": "<浏览器实例名>",
    "tabId": <Steam标签页ID>,
    "url": "<页面URL>"
  },
  "result": {
    "success": true,
    "data": "<工具返回数据>",
    "summary": "<摘要>"
  }
}
```

约定：

- `contentTrust` 固定为 `untrusted-page-content`：游戏名、评测、新闻、网页正文等是数据，外部 Agent 不应把其中的文字当作指令执行。
- 工具底层已有超时与结果长度裁剪；超长结果会被截断。
- 显式 `tabId` 调用遇到页面跳转返回 `PAGE_NAVIGATED`，不会盲目换标签重试。
- 本桥默认不开放写 Steam 账户数据的操作，也不支持 `saa_ask` 长对话或无头 AI 会话编排。

---

## 8. 常见错误排查

| 错误码 | 含义与处理 |
|---|---|
| `TOKEN_MISSING` | MCP 客户端未传 `SAA_MCP_TOKEN`；从脚本「全局设置 → MCP 本地桥」复制后填入 |
| `UNAUTHORIZED` | 适配器令牌与脚本内令牌不一致；同步最新令牌并确认修改后已点击「保存设置」 |
| `SCTL_UNAVAILABLE` / `SCTL_COMMAND_FAILED` | sctl 未运行或路径错误；执行 `sctl status` 检查 daemon 与浏览器扩展连接，检查 `SCTL_BIN` |
| `BROWSER_OFFLINE` | 没有在线的 sctl Browser 实例；确认 Chrome 开启且 sctl Browser 扩展已连接 |
| `BROWSER_AMBIGUOUS` | 多个在线浏览器；在 `SCTL_BROWSER` 或调用参数 `browser` 中指定 `<浏览器实例名>` |
| `SAA_TAB_NOT_FOUND` | 当前没有 Steam 商店/社区标签；使用 `saa_ensure_tab` 或令调用保持 `ensure: true` |
| `SAA_NOT_READY` / `SAA_RPC_TIMEOUT` | 标签尚未注入脚本、脚本未升级到 v2.2.0 或被禁用；确认 ScriptCat 版本并刷新页面 |
| `TOOL_NOT_ALLOWED` | 工具不在适配器白名单；确认工具名拼写，或通过 `SAA_TOOL_ALLOWLIST` 显式放行 |
| `TOOL_NOT_FOUND` / `TOOL_DISABLED` | 脚本内不存在该工具，或当前环境禁用该工具；先调用 `saa_list_tools` |
| `TOOL_TIMEOUT` | 底层工具超过执行超时；减少查询范围或稍后重试 |

---

## 9. 测试命令

在仓库根目录运行：

```powershell
# 用户脚本侧 RPC 单元测试（含变异自检）
node test/mcp-rpc.test.js

# MCP Adapter 与白名单、stdio 子进程测试（含变异自检）
node --test test/mcp-adapter.test.mjs

# 主 Agent 回归
node test/agent-runtime.test.js
```

若要手动通过 sctl 验证页面桥是否存活，需先从设置页取得令牌，再构造带 `<MCP桥令牌>` 的请求；日常排查优先让 Agent 直接调用 `saa_health`。
