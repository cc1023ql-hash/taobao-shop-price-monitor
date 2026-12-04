# 淘宝价格雷达（Taobao Price Radar · v5 通用版 Antigravity Skill）

任何淘宝 C 店或天猫店都能用。v5 版本升级为 **Chrome MV3 原生扩展（被动监听 + DOM 交叉核验） + Node.js 原生 SQLite + 异常价熔断引擎 + 本地可视化看板 + 只读 MCP 服务**，同时向下兼容旧版 `chrome-devtools` MCP 无扩展采集脚本。

## ✨ 核心特性
- **低风控被动采集（`extension/`）**：`main-hook.js` 在页面 `MAIN` 世界被动捕获接口数据，`content.js` 做 DOM 交叉核验与风控检测，不依赖高频外部调试脚本疯狂滚动，显著降低触发淘宝盾的概率。
- **异常价熔断引擎（`server/anomaly-guard.mjs`）**：自动拦截商品数骤降（< 均值 70%）、全店群体性异常涨价（典型未登录/风控降级）以及遇淘宝盾 `BLOCKED` 快照，隔离进 `SUSPECT_PRICE` 审查台，**绝不污染有效历史价格库**。
- **SQLite 持久化 & 只读 MCP（`server/db.mjs` + `mcp/mcp-server.mjs`）**：基于 Node.js 内置 `node:sqlite` 存储店铺、商品、时序价格、活动日历与核心款；AI 助手可直接通过只读 MCP 工具查询最新差价与异常快照。
- **本地可视化看板（`web/index.html`）**：支持单品价格走势图、活动精确时间窗、异常快照隔离审查与历史数据一键迁移（`server/migrate-legacy.mjs`）。

## 📂 目录结构
| 目录 / 文件 | 作用 |
| :-- | :-- |
| `extension/` | Chrome MV3 扩展（免构建，加载即用） |
| `server/` | 本地 HTTP 服务（端口 `18900`）、SQLite 库、异常熔断引擎与单元测试 |
| `web/` | 本地可视化看板与异常快照审查台 |
| `mcp/` | 零依赖只读 MCP Server（`mcp-server.mjs`） |
| `start.bat` | Windows 一键启动本地服务与看板 |
| `SKILL.md` | Antigravity Skill 说明书 |
| `scripts/` · `assets/` · `references/` | 经典版 `chrome-devtools` MCP 无扩展模式（向下兼容保留） |

## 🚀 快速开始（v5 价格雷达模式）
1. **环境要求**：Node.js 22.5+（推荐 Node.js 24，内置 `node:sqlite`）。
2. **启动本地服务与看板**：双击 `start.bat`（或在终端运行 `node server/server.mjs`），浏览器打开 `http://127.0.0.1:18900/`。
3. **安装 Chrome 扩展**：打开 `chrome://extensions/` → 开启右上角「开发者模式」 → 「加载已解压的扩展程序」 → 选择本仓库的 `extension/` 目录。
4. **采集与同步**：在日常已登录淘宝/天猫的 Chrome 中正常打开目标店铺「全部宝贝」页，点击右下角 **「📡 价格雷达」** 悬浮球，即可预览双检价格并一键同步到本地看板。
5. **（可选）挂载只读 MCP**：在 AI 工具的 MCP 配置中添加 `node <仓库路径>/mcp/mcp-server.mjs`，即可直接让 AI 读取精准价格库生成日报。
6. **（可选）迁移旧版 `data.js`**：运行 `node server/migrate-legacy.mjs` 即可把旧版快照导入 SQLite。
