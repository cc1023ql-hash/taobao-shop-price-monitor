---
name: taobao-shop-price-monitor
description: 通用的淘宝 / 天猫 PC 端店铺价格监控自动化（任意店铺可用）。通过 chrome-devtools MCP 在本地 Chrome 打开店铺主页或「全部宝贝」页，内联执行采集脚本做主图完整性 + 价格一致性双检，再用 Node.js（update_monitor.mjs）入库、对比历史价格、拆分首单礼金/淘金币、生成 Markdown 日报、刷新本地 index.html 看板，并在价格异动时发桌面/Webhook 提醒。用户要求运行、定时、配置或排查淘宝/天猫店铺价格监控时使用。
---

# 淘宝 / 天猫 PC 端店铺价格监控（通用版）

任何淘宝 C 店或天猫店都能用：只需在 `monitor_config.json` 里填好店铺链接，其余流程不变。

## 文件说明
| 路径 | 作用 |
| :-- | :-- |
| `scripts/collect_shop.min.js` | 压缩版采集脚本，给 `evaluate_script` 内联执行 |
| `scripts/collect_shop.js` | 采集脚本可读源码（维护/调试用） |
| `scripts/update_monitor.mjs` | 入库、双检校验、历史对比、日报、通知引擎 |
| `assets/index.html` | 本地看板（店名、分类自动读取配置） |
| `assets/monitor_config.json` | **必填**：`storeUrl`（店铺链接）；可选 `storeName`、`categoryRules` |
| `assets/watchlist.json` | 核心 SKU 清单（默认空，格式见 `watchlist.example.json`） |
| `assets/notify_config.json` | 桌面弹窗 / 飞书·钉钉·企微 Webhook 配置 |
| `references/monitor_prompt.md` | 可直接复制的首次配置与日常执行提示词 |

## 首次部署
1. 把 `scripts/*` 和 `assets/*` 复制到同一个工作目录（下文记作 `<工作目录>`，如 `C:\Users\<用户名>\Desktop\TB`）。
2. 本机安装 Node.js 18+，Antigravity 已连接 `chrome-devtools` MCP，并在本地 Chrome 里手动登录淘宝。
3. 编辑 `<工作目录>\monitor_config.json`：
   - `storeUrl`：店铺 PC 端链接。可以填店铺主页，但**推荐填「全部宝贝 / 所有商品」列表页**（如 `https://xxx.taobao.com/category.htm`、`https://xxx.tmall.com/category.htm`），覆盖的商品更完整；
   - `storeName`：留空会自动从页面识别；
   - `categoryRules`：看板按标题关键词分类，如 `[{"name":"连衣裙","keywords":["连衣裙","裙"]}]`，不需要就填 `[]`。
4. （可选）在 `watchlist.json` 里填核心 SKU 的 `itemId` / `note` / `originPrice`。

## 日常执行流程

> **省 Token**：只读取 `monitor_config.json`、`watchlist.json` 这两个小文件和采集脚本；不要读取 `data.js`、日报 `.md` 全文，汇报只依据 `update_monitor.mjs` 输出的精简 JSON。
> **合规**：遇到未登录、滑块、验证码或访问受限时，**不要尝试绕过或代填验证**，也不要覆盖 `data.js`。应走 `--blocked` 分支记录，并提醒本人手动处理。

1. **读配置**：从 `<工作目录>\monitor_config.json` 取 `storeUrl`，从 `watchlist.json` 取全部 `itemId`。如果 `storeUrl` 为空或还是示例值，先停下来，请用户提供店铺链接。
2. **打开店铺页**：`list_pages` 记下已打开的标签页，再用 `new_page` 打开 `storeUrl`。
3. **采集**：读取 `<工作目录>\collect_shop.min.js` 的 `async () => {...}` 字符串，把其中的 `"__CORE_WATCH_IDS__"` 替换成 `"id1","id2"` 形式的 itemId 列表（watchlist 为空就不替换，脚本会自动取页面前 5 款做核验）。然后在店铺页 `pageId` 上调用 `evaluate_script`：传 `function`，设 `waitForStableDom: false`，不传 `sourcePath` / `filePath`。返回后立即 `close_page` 关闭店铺页。
4. **入库**（PowerShell 里不要用 `&&` 串联）：
   - 正常：`node <工作目录>\update_monitor.mjs --input "<采集结果或output.txt路径>" --protect-partial`（不想算淘金币抵扣就加 `--no-coin`）
   - 采集返回 `status: "BLOCKED"`、遇到登录/验证/权限拦截：`node <工作目录>\update_monitor.mjs --blocked --reason "具体原因"`
5. **刷新看板**：第 2 步列表里已有 `<工作目录>/index.html` 标签页就 `navigate_page(type:"reload")` + `select_page(bringToFront:true)`；没有就 `new_page` 打开 `file:///<工作目录>/index.html`。
6. **中文汇报**（先说结论，严禁编造原价）：
   - 核验结果：主图有效数/总数（补救数）、价格节点匹配数/总数（过滤的榜单卡数）、核心 SKU `rawPriceText` 是否和展示价对齐；
   - 快照时间、对比基准、商品总数、降价/涨价数，以及近 7 天/30 天新低；
   - 重点涨跌明细：`displayPrice`、`firstOrderDiscount`、`coinDiscount`、`activityPrice`、`beforeFirstOrderPrice`、`foldText`、`discountType`（有 `diffNote` 要注明）；
   - 核心 SKU（`watchlistSummary`）对比表；
   - 当前活动阶段和下一场活动（`source` 为“预估”的要标“不确定”）；
   - 日报路径、`data.js` 是否更新、通知是否触发（`alert`）、看板是否刷新。

## 价格口径
- `displayPrice` 实付到手价：和页面红字价一致（含首单礼金 + 淘金币）；
- `activityPrice` 含首单活动价：加回淘金币和限时红包；
- `beforeFirstOrderPrice` 排除首单标价：再加回首单礼金。

## 其它命令
- `--migrate [--dry-run]`：补齐 `data.js` 结构，不新增快照
- `--test-notify`：测试桌面/Webhook 通知
- `--dry-run`：只计算不写文件

## 已知限制
- 只采集当前打开的这一页。店铺商品分了多页时，请把 `storeUrl` 设成能一页展示最多商品的列表页，或分页分别执行。
- 桌面气泡通知依赖 Windows；其它系统可只用 Webhook。
