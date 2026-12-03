# 淘宝 / 天猫 PC 端店铺价格监控（通用版 Antigravity Skill）

任何淘宝 C 店或天猫店都能用。通过本地 Chrome（`chrome-devtools` MCP）采集店铺页商品，做主图 + 价格双检，再用 Node.js 入库、对比历史价格、生成日报、刷新本地看板，价格有变化时发桌面/Webhook 提醒。

## 快速开始
1. 把 `scripts/*`、`assets/*` 复制到同一个文件夹（如 `C:\Users\<用户名>\Desktop\TB`）。
2. 安装 Node.js 18+；Antigravity 连接 `chrome-devtools` MCP；在本地 Chrome 手动登录淘宝。
3. 编辑 `monitor_config.json`，把 `storeUrl` 改成目标店铺的 PC 端链接（推荐「全部宝贝」页）。
4. 复制 [`references/monitor_prompt.md`](references/monitor_prompt.md) 里的提示词发给 Antigravity。也可以把本仓库导入为 Skill，然后直接说「用 taobao-shop-price-monitor 跑一次店铺价格监控」。

## 目录
- [`SKILL.md`](SKILL.md)：Skill 说明与标准流程
- `scripts/`：`collect_shop.min.js`（内联采集）、`collect_shop.js`（源码）、`update_monitor.mjs`（入库/日报/通知）
- `assets/`：`index.html` 看板、`monitor_config.json` 店铺配置、`watchlist.json` 核心款（`watchlist.example.json` 是示例）、`notify_config.json` 通知配置
- `references/monitor_prompt.md`：首次配置、日常执行、一句话三套提示词

## 注意
- 遇到登录、滑块或验证码时，脚本只记录「待人工处理」，不会尝试绕过。
- 只采集当前打开的那一页；店铺商品分多页时，请用能展示最多商品的列表页。
