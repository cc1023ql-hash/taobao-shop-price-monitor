---
name: taobao-shop-price-monitor
description: 通用的淘宝 / 天猫 PC 端店铺价格监控自动化（任意店铺可用）。通过 chrome-devtools MCP 在本地 Chrome 打开店铺主页或「全部宝贝」页，内联执行采集脚本做主图完整性 + 价格一致性双检、活动具体时间提取与商品同步，内置防高频冷却与遇盾静默保护机制，再用 Node.js（update_monitor.mjs）入库、对比历史价格、生成 Markdown 日报、刷新本地 index.html 看板并在价格异动或遇盾时发桌面/Webhook 提醒。用户要求运行、定时、配置或排查淘宝/天猫店铺价格监控时使用。
---

# 淘宝 / 天猫 PC 端店铺价格监控（通用版）

任何淘宝 C 店或天猫店都能用：只需在 `monitor_config.json` 里填好店铺链接，其余流程不变。

## 文件说明
| 路径 | 作用 |
| :-- | :-- |
| `scripts/collect_shop.min.js` | 压缩版店铺列表采集脚本（双检 + 活动精确时间 + 折后价规则推算 + 遇盾识别） |
| `scripts/collect_shop.js` | 采集脚本可读源码（维护/调试用） |
| `scripts/verify_detail_price.min.js` | 压缩版核心 SKU 详情/结算预览核价脚本（仅在列表页未显折后价时触发，严禁提交订单） |
| `scripts/verify_detail_price.js` | 核心 SKU 核价脚本可读源码 |
| `scripts/update_monitor.mjs` | 入库、双检校验、活动时间与商品同步、防盾冷却、日报与通知引擎 |
| `assets/index.html` | 本地看板（展示精确活动时间窗、具体活动独立列、折后核验/推算价与一键筛选） |
| `assets/monitor_config.json` | **必填**：`storeUrl`；可选 `storeName`、`categoryRules`、`minIntervalMinutes`、`blockedCooldownMinutes`、`promoFallback` |
| `assets/watchlist.json` | 核心 SKU 清单（默认空，格式见 `watchlist.example.json`） |
| `assets/notify_config.json` | 桌面弹窗 / 飞书·钉钉·企微 Webhook 配置 |
| `references/monitor_prompt.md` | 可直接复制的首次配置与日常执行提示词 |

## 首次部署
1. 把 `scripts/*` 和 `assets/*` 复制到同一个工作目录（下文记作 `<工作目录>`，如 `C:\Users\<用户名>\Desktop\TB`）。
2. 本机安装 Node.js 18+，Antigravity 已连接 `chrome-devtools` MCP，并在本地 Chrome 里手动登录淘宝。
3. 编辑 `<工作目录>\monitor_config.json`：
   - `storeUrl`：推荐填「全部宝贝 / 所有商品」列表页（如 `https://xxx.taobao.com/category.htm` 或 `https://xxx.tmall.com/category.htm`）；
   - `storeName`：留空会自动从页面识别；
   - `minIntervalMinutes` / `blockedCooldownMinutes`：默认 `30` / `60` 分钟，用于防高频与遇盾后自动冷却；
   - `promoFallback`：默认 `hybrid` 混合模式（正常显示折后价时 0 额外动作；仅在列表页未显折后价时，全店先按规则推算，并仅对最多 5 款核心 SKU 进详情/结算预览核价）；
   - `categoryRules`：看板按标题关键词分类，不需要就填 `[]`。
4. （可选）在 `watchlist.json` 里填核心 SKU 的 `itemId` / `note` / `originPrice`。

## 日常执行流程（含防淘宝盾保护 & 折后价智能补救）

> **省 Token**：只读取 `monitor_config.json`、`watchlist.json` 和采集脚本；不要读取 `data.js` 和日报 `.md` 全文，汇报只依据 `update_monitor.mjs` 输出的精简 JSON。
> **合规与安全铁律**：遇到未登录、淘宝盾/滑块、验证码或限流提示时，**严禁尝试绕过、点击或自动重试**，严禁覆盖 `data.js`；若触发核心款结算预览核价，**严禁点击提交订单或支付**。

0. **冷却检查（先防盾，再开页）**：运行 `node <工作目录>\update_monitor.mjs --check-cooldown`（用户明确要求强制补跑时加 `--force`）。若返回 `canRun: false`，立刻停止并把 `reason` 和建议等待时间汇报给用户，**不要打开店铺页**。
1. **读配置**：从 `<工作目录>\monitor_config.json` 取 `storeUrl`，从 `watchlist.json` 取全部 `itemId`。若 `storeUrl` 为空或还是示例值，先停下来请用户提供店铺链接。
2. **打开店铺页**：`list_pages` 记下已打开的标签页，再用 `new_page` 打开 `storeUrl`。
3. **列表页采集**：读取 `<工作目录>\collect_shop.min.js` 的 `async () => {...}` 字符串，把其中的 `"__CORE_WATCH_IDS__"` 替换成 `"id1","id2"` 形式的 itemId 列表（watchlist 为空就不替换）。在店铺页 `pageId` 上调用 `evaluate_script`（传 `function`，设 `waitForStableDom: false`，不传 `sourcePath` / `filePath`）。返回后立刻 `close_page` 关闭店铺页。
   - **正常显示折后价时（`verification.coreNeedsVerifyIds` 为空）**：直接跳到第 4 步，**0 额外页面操作**。
3.5. **（仅按需触发）核心 SKU 详情/结算预览核价**：
   - 仅当 `verification.coreNeedsVerifyIds` 非空（即 PC 列表页有折扣标签但未扣减折后价）时，对其中最多 5 款核心 SKU 逐个执行（每款之间随机停顿 3–6 秒）：
     1. `new_page` 打开 `https://item.taobao.com/item.htm?id=<itemId>`；
     2. 内联执行 `<工作目录>\verify_detail_price.min.js`：优先只读详情页「优惠明细/预计到手价」；若返回 `status: "NAVIGATING_CHECKOUT"`（已点击立即购买进入结算预览页），等待页面稳定后再执行一次 `verify_detail_price.min.js` 读取实付款（**严禁点击提交订单/支付**）；
     3. 若返回 `status: "BLOCKED"`，立即关闭标签页并中止后续核心款核价，已收集的结果仍可保留或直接走 `--blocked`；
     4. 每款读完后立即 `close_page` 关闭标签页，将所有核心款核价结果存为 JSON 传给第 4 步的 `--detail-verify`。
4. **入库与活动同步**（PowerShell 里不要用 `&&`）：
   - 正常：`node <工作目录>\update_monitor.mjs --input "<采集结果或output.txt路径>" --protect-partial`（有核心款核价结果时加 `--detail-verify "<核价JSON或路径>"`；不想算淘金币抵扣加 `--no-coin`）
   - 采集返回 `status: "BLOCKED"`、或遇到登录/淘宝盾/限流拦截：`node <工作目录>\update_monitor.mjs --blocked --block-type "<blockType>" --reason "具体原因"`（会自动写入 `monitor_state.json` 开启冷却，不覆盖 `data.js`）。
5. **刷新看板**：第 2 步列表里已有 `<工作目录>/index.html` 标签页就 `navigate_page(type:"reload")` + `select_page(bringToFront:true)`；没有就 `new_page` 打开 `file:///<工作目录>/index.html`。
6. **中文汇报**（先说结论，严禁编造原价与活动时间）：
   - **核验与折后补救状态**：主图/价格双检结果，以及 `promoVerifySummary`（本次是否触发折后补算/核价、全店规则推算款数、核心款实测核价款数）；
   - **活动时间表（标准时钟格式）**：列出当前进行中及即将开始的活动（严格按精确时刻判定：例如 `20:00` 开卖的活动在开卖前归入「即将开始」，不误判为进行中），统一用 `YYYY-MM-DD HH:mm ~ YYYY-MM-DD HH:mm`（未写明具体几点须标「具体时间待确认」，预估须标「不确定」），并注明 `campaignSyncSummary` 中每个活动同步覆盖的商品数与核心款数；
   - **涨跌概览与具体活动明细**：快照时间、对比基准、商品总数、降价/涨价数、近 7 天/30 天新低，以及重点涨跌商品的各口径价格、折后核验/推算价及 `priceSource`（列表实测 / 详情页实测 / 结算预览实测 / 规则推算）、`activitySummary`（真实具体活动 + 标准时钟起止时间，不含热销榜/回购榜等非促销标签）；
   - **核心 SKU（`watchlistSummary`）对比表**：含原价、各口径价格、折后实测/推算价与来源、`activitySummary`；
   - **产物与提醒**：日报路径、`data.js` 更新状态、通知触发状态（`alert`）与看板刷新状态。

## 天猫官方活动节点与自动获取机制

1. **自动提取与合并原则**：
   - `collect_shop.min.js` 自动识别店铺顶部横幅、券栏与商品卡上的大促/加补/官方立减文案，解析精确到分钟的时间窗（支持 `12月4日20:00-12月14日23:59`、同日时段 `12月4日 20:00-23:59`、`今晚/明晚8点`、`距开始/结束倒计时` 等），并按当前时刻自动区分 `ongoing`（进行中）与 `upcoming`（未到开卖点）。
   - `update_monitor.mjs` 按优先级合并：`campaigns.json`（手动维护最高优先，绝不覆盖） > 页面实测/自动检测 > 内置 `DEFAULT_CAMPAIGNS`。仅当来源为 `页面自动检测` 时才允许按日顺延，不篡改官方固定规则。
2. **已核实节点与预估排期简要（2026–2027）**：

| 活动名称 | 级别 | 精确时间窗 | 核心玩法简要 | 来源与确定性 |
| :--- | :--- | :--- | :--- | :--- |
| **2026 双12 狂欢节** | A级活动 | `2026-12-04 20:00 ~ 2026-12-14 23:59` | 官方立减为主（单件直降无需凑单），可叠加店铺券/品类券/跨店满减/前N件优惠 | 官方规则（淘宝学习中心） |
| **2026 双旦礼遇季** | A级活动 | `2026-12-15 00:00 ~ 2026-12-25 23:59` | 无缝衔接双12，主打官方立减、礼赠满减及店铺券叠加 | 官方规则（淘宝学习中心） |
| **2027 年货节** | A级活动 | `2027-01-05 ~ 2027-01-20`（具体时刻待公布） | 往年主打官方立减/跨店满减，开卖通常为晚 20:00 | 预估（**不确定**） |
| **2027 三八焕新节** | A级活动 | `2027-02-27 ~ 2027-03-08`（具体时刻待公布） | 往年主打官方立减/跨店满减，开卖通常为晚 20:00 | 预估（**不确定**） |
| **2027 618 年中大促** | S级大促 | `2027-05-20 ~ 2027-06-20`（具体时刻待公布） | 往年分波次开卖，主打官方立减 + 跨店满减 | 预估（**不确定**） |

> 提示：若在看板中手动新增/修改活动，请点击「导出 campaigns.json」覆盖保存到 `<工作目录>\campaigns.json`，再跑 `node update_monitor.mjs --migrate` 即可同步至 `data.js` 与全部商品明细。

## 降低触发淘宝盾（风控异常）的建议
- **控制频率**：日常建议每天 1–2 次（如早 08:40、晚 20:40），错开整点大促秒杀高峰；定时任务不要高频轮询。
- **使用本人正常登录的 Chrome**：避免无痕模式或频繁切换账号/IP。
- **遇盾立刻停手**：脚本检测到 `punish` / `baxia` / `x5sec` / 滑块 / 系统繁忙会立刻返回 `BLOCKED` 并进入 `blockedCooldownMinutes`（默认 60 分钟）冷却；由本人到 Chrome 手动完成验证或等待冷却后再补跑。
