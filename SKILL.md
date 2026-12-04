---
name: taobao-shop-price-monitor
description: 通用的淘宝 / 天猫 PC 端店铺价格雷达与监控自动化（任意店铺可用）。v5 支持 Chrome MV3 扩展被动监听 + DOM 交叉核验 + SQLite 时序库 + 异常价熔断引擎 + 只读 MCP，并向下兼容经典 chrome-devtools MCP 脚本模式。用户要求运行、部署、配置、审查异常快照或生成淘宝/天猫店铺价格日报时使用。
---

# 淘宝价格雷达（Taobao Price Radar · v5 通用版）

从「外部调试高频开页/滚动」升级为 **Chrome MV3 扩展被动捕获 + 本地异常价熔断服务 + SQLite 持久化 + 只读 MCP**，显著降低触发淘宝盾概率，并彻底隔离未登录/风控降级导致的异常价；同时保留 `scripts/` + `assets/` 经典模式供无扩展环境兼容使用。

## 目录结构
- **v5 价格雷达（默认推荐）**：
  - `extension/`：Chrome MV3 扩展（`main-hook.js` 在 `MAIN` 世界被动拦截接口 JSON，`content.js` 做 DOM 交叉核验与风控检测）
  - `server/`：Node.js 22.5+/24 原生服务（基于内置 `node:sqlite`、`anomaly-guard.mjs` 异常价熔断引擎、`notify.mjs`、`migrate-legacy.mjs`）
  - `web/`：本地可视化看板（`index.html`，支持单品价格走势图与异常快照隔离审查台）
  - `mcp/`：零依赖只读 MCP 服务（`mcp-server.mjs`）
  - `start.bat`：Windows 一键启动本地服务与看板（默认端口 `18900`）
- **经典无扩展兼容模式**：
  - `scripts/`（`collect_shop.min.js`、`verify_detail_price.min.js`、`update_monitor.mjs`）、`assets/`、`references/monitor_prompt.md`

## 快速使用（v5 价格雷达）
1. 运行 `start.bat`（或 `node server/server.mjs`），打开 `http://127.0.0.1:18900/`。
2. Chrome 打开 `chrome://extensions/` → 开启「开发者模式」 → 「加载已解压的扩展程序」 → 选择 `extension/`。
3. 在已登录淘宝/天猫的浏览器中正常打开店铺「全部宝贝」页，点击右下角 **「📡 价格雷达」** 即可核验并一键同步到本地看板。
4. 如从旧版升级，可运行 `node server/migrate-legacy.mjs` 将旧版 `data.js` 历史快照导入 `data/monitor.db`。

## 只读 MCP 配置与汇报规范
在 Antigravity / Claude 等 AI 的 MCP 配置中挂载：
- Command: `node`
- Args: `["<仓库路径>/mcp/mcp-server.mjs"]`

挂载后即可直接调用以下工具生成简体中文日报（无需再驱动浏览器抓数，严禁编造原价或活动时间）：
- `get_latest_price_diff`：获取最新有效快照的价格变动汇总、降价/涨价商品及核验状态
- `get_watchlist_status`：获取核心监控款（Watchlist）的最新到手价、价格来源与活动信息
- `get_suspect_snapshots`：获取被异常价熔断引擎拦截的 `SUSPECT_PRICE` / `BLOCKED` 快照列表
- `get_campaign_calendar`：获取店铺活动日历及精确起止时间（`YYYY-MM-DD HH:mm ~ YYYY-MM-DD HH:mm`）

## 合规与防盾铁律
- 遇到登录页、淘宝盾/滑块或限流拦截时，**严禁尝试绕过或破解验证**；扩展与熔断引擎会自动标记 `BLOCKED` / `SUSPECT_PRICE` 隔离处理，由本人手动完成验证后再同步。
- 经典模式详细操作步骤与提示词见 `references/monitor_prompt.md`。
