# 淘宝 / 天猫 PC 端店铺价格监控（通用版 Antigravity Skill）

任何淘宝 C 店或天猫店都能用。通过本地 Chrome（`chrome-devtools` MCP）采集店铺页商品，做主图 + 价格双检、**活动具体时间登记与商品自动同步**，内置**防高频冷却与遇淘宝盾自动停手保护**，再用 Node.js 入库、对比历史价格、生成日报、刷新本地看板并在价格异动或遇盾时发桌面/Webhook 提醒。

## 核心特性
- **任意店铺通用**：店铺链接、店名、分类规则全部在 `monitor_config.json` 配置。
- **活动精确时间登记 & 商品同步**：自动识别页面可见活动起止时间（精确到分钟，绝不编造），登记进活动日历且不覆盖手动配置，并自动绑定同步到对应商品及本地看板。
- **防淘宝盾与异常保护**：
  - 温和随机间隔滚动，降低高频机械请求特征；
  - 采前 `--check-cooldown` 自动拦截短时间重复采集（默认 30 分钟）与遇盾冷却期（默认 60 分钟）；
  - 检测到登录跳转、淘宝盾/滑块、系统繁忙限流时立刻停手、不覆盖 `data.js`、记录冷却并弹窗通知人工处理。

## 快速开始
1. 把 `scripts/*`、`assets/*` 复制到同一个文件夹（如 `C:\Users\<用户名>\Desktop\TB`）。
2. 安装 Node.js 18+；Antigravity 连接 `chrome-devtools` MCP；在本地 Chrome 手动登录淘宝。
3. 编辑 `monitor_config.json`，把 `storeUrl` 改成目标店铺的 PC 端链接（推荐「全部宝贝」页）。
4. 复制 [`references/monitor_prompt.md`](references/monitor_prompt.md) 里的提示词发给 Antigravity，或直接导入本仓库作为 Skill 后说「用 taobao-shop-price-monitor 跑一次店铺价格监控」。
