# 淘宝 / 天猫 PC 端店铺价格监控 · 提示词（通用版 · 含活动时间同步与防盾冷却）

> 使用前把 `<工作目录>` 换成你放脚本的文件夹（如 `C:\Users\<用户名>\Desktop\TB`）。店铺链接与防盾冷却参数写在 `<工作目录>\monitor_config.json` 里，以后换店铺只改这个文件，提示词不用改。

---

## ① 首次配置提示词（只用一次）

```text
帮我配置淘宝/天猫店铺价格监控。工作目录：<工作目录>
1. 检查目录里是否有 collect_shop.min.js、update_monitor.mjs、index.html、monitor_config.json、watchlist.json、notify_config.json，缺什么告诉我。
2. 修改 monitor_config.json：
   - storeUrl：<店铺PC端链接，推荐“全部宝贝/所有商品”页>
   - storeName：<店铺名，不填就留空，自动识别>
   - minIntervalMinutes：30，blockedCooldownMinutes：60（防高频与遇淘宝盾自动冷却）
   - categoryRules：按我卖的品类帮我写 3–6 个分类关键词（我的品类：<如：连衣裙/半身裙/T恤>），不需要就填 []。
3. 如果我给了核心款，就写进 watchlist.json，格式 [{"itemId":"商品ID","note":"备注","originPrice":原价}]：<核心款ID和原价，没有就写“暂无”>
4. 运行 node <工作目录>\update_monitor.mjs --test-notify 测试通知是否正常。
全部用简体中文、大白话汇报结果。
```

---

## ② 日常监控提示词（早 / 晚 / 手动补跑通用 · 含防盾冷却 + 活动时间同步）

```text
用 chrome-devtools MCP（本地 Chrome）执行淘宝/天猫店铺价格监控，工作目录：<工作目录>。
规则：只读 monitor_config.json、watchlist.json 和 collect_shop.min.js；不要读 data.js 和日报 .md 全文。遇到登录、淘宝盾、滑块、验证码或限流提示严禁尝试绕过或自动重试，立刻走 blocked 分支进入冷却。

0. 防盾冷却检查：先运行 `node <工作目录>\update_monitor.mjs --check-cooldown`（若我明确要求强制补跑再加 `--force`）。若返回 canRun: false，立刻停止并把 reason 和建议等待时间汇报给我，不要打开店铺页。
1. 读 monitor_config.json 拿 storeUrl，读 watchlist.json 拿全部 itemId。storeUrl 为空或还是示例值就停下来问我。
2. 先 list_pages 记下已打开的标签页，再 new_page 打开 storeUrl。
3. 读 collect_shop.min.js 里的 async () => {...} 字符串，把 "__CORE_WATCH_IDS__" 换成 "id1","id2" 这种格式的 itemId 列表（watchlist 为空就不换）。在店铺页 pageId 上调用 evaluate_script（传 function，waitForStableDom: false，不传 sourcePath/filePath）。拿到结果后立刻 close_page 关掉店铺页。
   - 若 verification.coreNeedsVerifyIds 为空（列表页已正常显示折后价），直接跳到第 4 步，0 额外页面操作。
3.5. （仅按需触发）若 verification.coreNeedsVerifyIds 非空，仅对其中最多 5 款核心 SKU 逐个核价（每款间隔 3–6 秒）：打开 https://item.taobao.com/item.htm?id=<itemId>，内联执行 verify_detail_price.min.js（优先读详情页优惠明细/预计到手价；若返回 NAVIGATING_CHECKOUT 再在结算预览页读实付款，严禁点击提交订单/付款），读完立刻 close_page；若遇 BLOCKED 立刻停止核价。将核价结果 JSON 传给第 4 步的 --detail-verify。
4. 入库与活动同步（PowerShell 里不要用 &&）：
   - 正常：node <工作目录>\update_monitor.mjs --input "<采集结果或output.txt路径>" --protect-partial
     （有核心款核价结果时加 --detail-verify "<核价JSON或路径>"；不想算淘金币抵扣加 --no-coin）
   - 返回 BLOCKED，或遇到登录/淘宝盾/限流拦截：node <工作目录>\update_monitor.mjs --blocked --block-type "<blockType>" --reason "具体原因"
5. 看板：第 2 步里已有 <工作目录>/index.html 标签页就 navigate_page(type:"reload") 再 select_page(bringToFront:true)；没有就 new_page 打开 file:///<工作目录>/index.html。
6. 只根据第 4 步输出的 JSON 用简体中文汇报。先说结论，不要编造原价或活动时间：
   - 【核验与折后补救】：主图/价格双检结果，以及 promoVerifySummary（是否触发折后补算/核价、规则推算款数、核心款实测款数）；
   - 【活动时间表（标准时钟格式）】：列出当前进行中及即将开始的活动（严格按具体时刻判定，未到开卖点的如今晚 20:00 归入「即将开始」），统一用 `YYYY-MM-DD HH:mm ~ YYYY-MM-DD HH:mm`（如 `2026-12-04 20:00 ~ 2026-12-14 23:59`；未写明具体几点标「具体时间待确认」，预估标「不确定」），并注明 campaignSyncSummary 中每个活动同步覆盖的商品数和核心款数；
   - 【价格变动与具体活动明细】：快照时间、对比基准、商品总数、降价/涨价数、近7天/30天新低，以及重点涨跌明细（含折后核验/推算价、priceSource 价格来源与 activitySummary，不含热销榜/回购榜等非促销标签）；
   - 【核心款对比表】（watchlistSummary，含价格来源、折后核验/推算价及具体活动与标准时钟起止时间）；
   - 【产物与通知】：日报路径、data.js 是否更新、通知是否触发（alert）、看板是否刷新。
```

---

## ③ 一句话版（装好 Skill 之后）

```text
用 taobao-shop-price-monitor 技能跑一次店铺价格监控，工作目录 <工作目录>。
```
