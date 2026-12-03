# 淘宝 / 天猫 PC 端店铺价格监控 · 提示词（通用版）

> 使用前把 `<工作目录>` 换成你放脚本的文件夹（如 `C:\Users\<用户名>\Desktop\TB`）。店铺链接写在 `<工作目录>\monitor_config.json` 里，以后换店铺只改这个文件，提示词不用改。

---

## ① 首次配置提示词（只用一次）

```text
帮我配置淘宝/天猫店铺价格监控。工作目录：<工作目录>
1. 检查目录里是否有 collect_shop.min.js、update_monitor.mjs、index.html、monitor_config.json、watchlist.json、notify_config.json，缺什么告诉我。
2. 把 monitor_config.json 的 storeUrl 改成：<店铺PC端链接，推荐“全部宝贝/所有商品”页>
   storeName：<店铺名，不填就留空，自动识别>
   categoryRules：按我卖的品类帮我写 3–6 个分类关键词（我的品类：<如：连衣裙/半身裙/T恤>），不需要就填 []。
3. 如果我给了核心款，就写进 watchlist.json，格式 [{"itemId":"商品ID","note":"备注","originPrice":原价}]：<核心款ID和原价，没有就写“暂无”>
4. 运行 node <工作目录>\update_monitor.mjs --test-notify 测试通知是否正常。
全部用简体中文、大白话汇报结果。
```

---

## ② 日常监控提示词（早 / 晚 / 手动补跑通用）

```text
用 chrome-devtools MCP（本地 Chrome）执行淘宝/天猫店铺价格监控，工作目录：<工作目录>。
规则：只读 monitor_config.json、watchlist.json 和 collect_shop.min.js；不要读 data.js 和日报 .md 全文。遇到登录、滑块或验证码不要尝试绕过，直接走第 4 步的 blocked 分支。

1. 读 monitor_config.json 拿 storeUrl，读 watchlist.json 拿全部 itemId。storeUrl 为空或还是示例值就停下来问我。
2. 先 list_pages 记下已打开的标签页，再 new_page 打开 storeUrl。
3. 读 collect_shop.min.js 里的 async () => {...} 字符串，把 "__CORE_WATCH_IDS__" 换成 "id1","id2" 这种格式的 itemId 列表（watchlist 为空就不换）。在店铺页 pageId 上调用 evaluate_script（传 function，waitForStableDom: false，不传 sourcePath/filePath）。拿到结果后立刻 close_page 关掉店铺页。
4. 入库（PowerShell 里不要用 &&）：
   - 正常：node <工作目录>\update_monitor.mjs --input "<采集结果或output.txt路径>" --protect-partial
     （不想算淘金币抵扣，就在末尾加 --no-coin）
   - 返回 BLOCKED，或遇到登录/验证/权限拦截：node <工作目录>\update_monitor.mjs --blocked --reason "具体原因"
5. 看板：第 2 步里已有 <工作目录>/index.html 标签页就 navigate_page(type:"reload") 再 select_page(bringToFront:true)；没有就 new_page 打开 file:///<工作目录>/index.html。
6. 只根据第 4 步输出的 JSON 用简体中文汇报。先说结论，不要编造原价：
   - 核验：主图有效数/总数（补救数）、价格节点匹配数/总数（过滤的榜单卡数）、核心款 rawPriceText 和展示价是否对齐；
   - 快照时间、对比基准、商品总数、降价/涨价数、近7天/30天新低；
   - 涨跌明细：displayPrice、firstOrderDiscount、coinDiscount、activityPrice、beforeFirstOrderPrice、foldText、discountType（有 diffNote 要写出来）；
   - 核心款对比表（watchlistSummary）；
   - 当前活动和下一场活动（source 是“预估”的标“不确定”）；
   - 日报路径、data.js 是否更新、通知是否触发（alert）、看板是否刷新。
```

---

## ③ 一句话版（装好 Skill 之后）

```text
用 taobao-shop-price-monitor 技能跑一次店铺价格监控，工作目录 <工作目录>。
```

---

## 价格口径与通知（参考）
- **实付到手价 `displayPrice`**：和页面红字价一致（含首单礼金 + 淘金币）；看板顶部有「取消淘金币」开关。
- **含首单活动价 `activityPrice`**：加回淘金币和限时红包。
- **排除首单标价 `beforeFirstOrderPrice`**：再加回首单礼金。
- **通知**（`notify_config.json`）：全店没有涨跌就不打扰；有涨跌或采集被拦截时弹 Windows 通知。把 `webhookEnabled` 设为 `true` 并填 `webhookUrl`，可以同步推到飞书/钉钉/企微群。
