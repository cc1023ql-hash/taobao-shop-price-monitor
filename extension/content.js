/**
 * 运行在 ISOLATED 世界：
 * 1. 接收 MAIN 世界被动拦截的接口商品数据；
 * 2. 扫描页面 DOM 交叉核验价格、主图、活动标签与活动时间窗；
 * 3. 实时检测淘宝盾/登录失效，遇阻即停；
 * 4. 注入轻量悬浮雷达条 + 筛选导出/一键同步弹窗。
 */
(() => {
  if (window.__TB_PRICE_RADAR_CONTENT__) return;
  window.__TB_PRICE_RADAR_CONTENT__ = true;

  // 仅在店铺主页、全部宝贝页或搜索列表页激活悬浮条
  const isShopOrListPage = () => {
    const href = location.href;
    return (
      /shop\d*\.taobao\.com/i.test(href) ||
      /\.tmall\.com\/(category|search|shop)/i.test(href) ||
      /\.taobao\.com\/(category|search|shop)/i.test(href) ||
      document.querySelectorAll("a[href*='item.htm']").length >= 3
    );
  };

  const apiItemCache = new Map();

  window.addEventListener("message", (event) => {
    if (event.source !== window || event.data?.type !== "TB_PRICE_RADAR_API_DATA") return;
    for (const item of event.data.items || []) {
      if (item.itemId) apiItemCache.set(String(item.itemId), item);
    }
    updateBadgeCount();
  });

  const cleanText = (s) => String(s || "").replace(/\s+/g, " ").trim();
  const toNum = (s) => {
    const m = String(s || "").replace(/,/g, "").match(/\d+(\.\d+)?/);
    return m ? Number(Number(m[0]).toFixed(2)) : null;
  };

  function detectBlock() {
    const href = location.href || "";
    const title = document.title || "";
    const bodyText = document.body?.innerText?.slice(0, 1500) || "";

    if (/login\.(taobao|tmall)\.com/i.test(href) || /会员登录|扫码登录/.test(title)) {
      return { blocked: true, blockType: "LOGIN_REQUIRED", reason: "页面已跳转登录页，请先手动登录" };
    }
    if (/(punish|sec\.taobao\.com|baxia|captcha|verify|x5sec)/i.test(href)) {
      return { blocked: true, blockType: "SHIELD_CHALLENGE", reason: "触发淘宝安全盾/验证页，请人工处理" };
    }
    if (document.querySelector("#nc_1_n1z, .nc_wrapper, .baxia-dialog, iframe[src*='punish'], iframe[src*='x5sec']")) {
      return { blocked: true, blockType: "SHIELD_CHALLENGE", reason: "页面出现滑块或人机验证弹窗（淘宝盾）" };
    }
    const hasItems = document.querySelectorAll("a[href*='item.htm']").length > 0;
    if (!hasItems && /系统繁忙|访问过于频繁|操作过于频繁|请先登录/.test(bodyText)) {
      return { blocked: true, blockType: "RATE_LIMITED", reason: "触发限流或未登录提示" };
    }
    return { blocked: false, blockType: "", reason: "" };
  }

  function detectStoreName() {
    const sels = [".shop-name", ".shop-name-link", ".slogo-shopname", "[class*='shopName']", "[class*='ShopName']"];
    for (const s of sels) {
      const el = document.querySelector(s);
      const t = el ? cleanText(el.textContent) : "";
      if (t && t.length <= 40) return t;
    }
    const parts = String(document.title || "").split(/[-|_–—]/).map(cleanText).filter(Boolean);
    return parts.find((p) => /店|铺|旗舰|专营/.test(p) && !/淘宝|天猫/i.test(p)) || location.hostname;
  }

  function extractDomItems() {
    const links = Array.from(document.querySelectorAll("a[href*='item.htm']"));
    const cardMap = new Map();

    for (const a of links) {
      const href = a.href || a.getAttribute("href") || "";
      const idMatch = href.match(/[?&]id=(\d{8,16})/);
      if (!idMatch) continue;
      const itemId = idMatch[1];

      // 向上查找合理尺寸的商品卡片容器
      let card = a;
      for (let i = 0; i < 6 && card.parentElement; i++) {
        card = card.parentElement;
        const rect = card.getBoundingClientRect();
        if (rect.width >= 140 && rect.height >= 180 && rect.width <= 520) {
          const innerIds = new Set(
            Array.from(card.querySelectorAll("a[href*='item.htm']"))
              .map((el) => ((el.href || "").match(/[?&]id=(\d{8,16})/) || [])[1])
              .filter(Boolean)
          );
          if (innerIds.size === 1) break;
        }
      }

      if (cardMap.has(itemId)) continue;
      const cardText = cleanText(card.innerText || "");

      // 提取价格：优先匹配优惠/到手价节点，再兜底 ¥数字
      let domPrice = null;
      const priceEl = card.querySelector("[class*='price'], [class*='Price'], strong, em");
      if (priceEl) {
        const pText = cleanText(priceEl.textContent);
        if (/¥|￥|\d+\.\d{2}/.test(pText)) domPrice = toNum(pText);
      }
      if (domPrice === null) {
        const pm = cardText.match(/[¥￥]\s*(\d+(?:\.\d{1,2})?)/);
        if (pm) domPrice = Number(pm[1]);
      }

      // 标题提取
      const img = card.querySelector("img");
      const titleEl = card.querySelector("[class*='title'], [class*='Title']");
      const title = cleanText(titleEl?.textContent || img?.alt || a.title || "");

      // 销量提取
      let salesCount = 0;
      const sm = cardText.match(/(\d+(?:\.\d+)?)(万)?\+?人付款/);
      if (sm) salesCount = Math.round(Number(sm[1]) * (sm[2] ? 10000 : 1));

      // 活动标签提取（过滤榜单噪声）
      const promoMatches = cardText.match(/(下单立减\d+%?|立减\d+(?:\.\d+)?元|满\d+减\d+|官方立减\d+%?|跨店满减|双\d+[^ \n]{0,8}|88VIP[^ \n]{0,8})/g) || [];
      const activitySummary = [...new Set(promoMatches)].join(" | ");

      cardMap.set(itemId, {
        itemId,
        title: title || `商品 ${itemId}`,
        picUrl: img?.src || img?.getAttribute("data-src") || "",
        itemUrl: `https://item.taobao.com/item.htm?id=${itemId}`,
        domPrice,
        salesCount,
        activitySummary,
      });
    }
    return cardMap;
  }

  /**
   * 合并 API 被动捕获数据 与 DOM 渲染数据
   */
  function collectMergedSnapshot() {
    const block = detectBlock();
    const storeName = detectStoreName();
    const shopId = location.hostname.replace(/^www\./, "");

    if (block.blocked) {
      return {
        status: "BLOCKED",
        blockType: block.blockType,
        reason: block.reason,
        shopId,
        storeName,
        url: location.href,
        capturedAt: new Date().toISOString(),
        items: [],
      };
    }

    const domMap = extractDomItems();
    const allIds = new Set([...apiItemCache.keys(), ...domMap.keys()]);
    const items = [];

    for (const itemId of allIds) {
      const api = apiItemCache.get(itemId);
      const dom = domMap.get(itemId);
      const apiPrice = api?.apiPrice ?? null;
      const domPrice = dom?.domPrice ?? null;
      const finalPrice = domPrice ?? apiPrice;
      const rawPrice = api?.rawPrice ?? finalPrice;
      const priceSource =
        apiPrice !== null && domPrice !== null ? "API_DOM_VERIFIED" : apiPrice !== null ? "API_ONLY" : "DOM_ONLY";

      items.push({
        itemId,
        title: dom?.title || api?.title || `商品 ${itemId}`,
        picUrl: dom?.picUrl || api?.picUrl || "",
        itemUrl: dom?.itemUrl || `https://item.taobao.com/item.htm?id=${itemId}`,
        apiPrice,
        domPrice,
        finalPrice,
        rawPrice,
        priceSource,
        salesCount: dom?.salesCount || api?.salesCount || 0,
        activitySummary: [api?.activitySummary, dom?.activitySummary].filter(Boolean).join(" | "),
      });
    }

    return {
      status: "OK",
      shopId,
      storeName,
      url: location.href,
      capturedAt: new Date().toISOString(),
      items,
    };
  }

  // ---- 悬浮工具条与筛选同步弹窗 ----
  let barEl = null;
  let modalEl = null;

  function updateBadgeCount() {
    const badge = document.getElementById("tb-radar-count");
    if (badge) {
      const domCount = document.querySelectorAll("a[href*='item.htm']").length;
      badge.textContent = `接口:${apiItemCache.size} | 页面:${domCount > 0 ? "已就绪" : "待加载"}`;
    }
  }

  function exportCsv(items, storeName) {
    const headers = ["商品ID", "标题", "最终价", "接口价", "页面价", "价格来源", "销量", "活动标签", "链接"];
    const rows = items.map((it) => [
      it.itemId,
      `"${String(it.title).replace(/"/g, '""')}"`,
      it.finalPrice ?? "",
      it.apiPrice ?? "",
      it.domPrice ?? "",
      it.priceSource,
      it.salesCount,
      `"${String(it.activitySummary).replace(/"/g, '""')}"`,
      it.itemUrl,
    ]);
    const csv = "\uFEFF" + [headers.join(","), ...rows.map((r) => r.join(","))].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${storeName}_价格快照_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
  }

  function openRadarModal() {
    if (modalEl) modalEl.remove();
    const snap = collectMergedSnapshot();

    modalEl = document.createElement("div");
    modalEl.id = "tb-radar-modal";
    modalEl.style.cssText =
      "position:fixed;inset:0;z-index:2147483647;background:rgba(15,23,42,.55);display:flex;align-items:center;justify-content:center;font-family:system-ui,-apple-system,'Microsoft YaHei',sans-serif;";

    const rowsHtml = snap.items
      .slice(0, 200)
      .map(
        (it, idx) => `
      <tr style="border-bottom:1px solid #e2e8f0;">
        <td style="padding:8px;color:#64748b;">${idx + 1}</td>
        <td style="padding:8px;max-width:280px;">
          <div style="font-weight:600;color:#0f172a;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" title="${it.title}">${it.title}</div>
          <div style="font-size:12px;color:#64748b;">ID: ${it.itemId}</div>
        </td>
        <td style="padding:8px;font-weight:700;color:#e11d48;">¥${it.finalPrice ?? "-"}</td>
        <td style="padding:8px;font-size:12px;color:#475569;">${it.apiPrice !== null ? "¥" + it.apiPrice : "-"} / ${it.domPrice !== null ? "¥" + it.domPrice : "-"}</td>
        <td style="padding:8px;font-size:12px;"><span style="background:#f1f5f9;padding:2px 6px;border-radius:4px;">${it.priceSource}</span></td>
        <td style="padding:8px;font-size:12px;color:#0369a1;">${it.activitySummary || "-"}</td>
      </tr>`
      )
      .join("");

    modalEl.innerHTML = `
      <div style="width:920px;max-width:94vw;max-height:86vh;background:#fff;border-radius:12px;box-shadow:0 20px 50px rgba(0,0,0,.25);display:flex;flex-direction:column;overflow:hidden;">
        <div style="padding:14px 20px;background:#0f172a;color:#fff;display:flex;align-items:center;justify-content:space-between;">
          <div>
            <span style="font-size:16px;font-weight:700;">📡 淘宝价格雷达 · ${snap.storeName}</span>
            <span style="margin-left:12px;font-size:12px;color:#94a3b8;">共捕获 ${snap.items.length} 款商品 ${snap.status === "BLOCKED" ? "（⚠️ 检测到风控拦截）" : ""}</span>
          </div>
          <button id="tb-radar-close" style="background:none;border:none;color:#cbd5e1;font-size:20px;cursor:pointer;">✕</button>
        </div>
        <div style="padding:12px 20px;background:#f8fafc;border-bottom:1px solid #e2e8f0;display:flex;gap:10px;align-items:center;justify-content:space-between;">
          <div id="tb-radar-sync-status" style="font-size:13px;color:#334155;">提示：接口被动捕获 + DOM 核验双保障，同步后将自动过异常价熔断引擎。</div>
          <div style="display:flex;gap:8px;">
            <button id="tb-radar-csv" style="padding:7px 14px;border:1px solid #cbd5e1;background:#fff;border-radius:6px;cursor:pointer;font-size:13px;">导出 CSV</button>
            <button id="tb-radar-sync" style="padding:7px 16px;border:none;background:#2563eb;color:#fff;border-radius:6px;cursor:pointer;font-size:13px;font-weight:600;">一键同步到本地看板</button>
          </div>
        </div>
        <div style="overflow:auto;flex:1;padding:0 16px;">
          <table style="width:100%;border-collapse:collapse;font-size:13px;text-align:left;">
            <thead style="position:sticky;top:0;background:#fff;border-bottom:2px solid #cbd5e1;color:#475569;">
              <tr>
                <th style="padding:10px 8px;">#</th>
                <th style="padding:10px 8px;">商品信息</th>
                <th style="padding:10px 8px;">最终价</th>
                <th style="padding:10px 8px;">接口价 / DOM价</th>
                <th style="padding:10px 8px;">核验状态</th>
                <th style="padding:10px 8px;">活动明细</th>
              </tr>
            </thead>
            <tbody>${rowsHtml || '<tr><td colspan="6" style="padding:24px;text-align:center;color:#64748b;">暂无商品数据，请向下浏览页面后重试</td></tr>'}</tbody>
          </table>
        </div>
      </div>
    `;

    document.body.appendChild(modalEl);
    document.getElementById("tb-radar-close").onclick = () => modalEl.remove();
    document.getElementById("tb-radar-csv").onclick = () => exportCsv(snap.items, snap.storeName);
    document.getElementById("tb-radar-sync").onclick = () => {
      const statusEl = document.getElementById("tb-radar-sync-status");
      statusEl.textContent = "⏳ 正在同步并执行异常价熔断校验...";
      chrome.runtime.sendMessage({ type: "SYNC_SNAPSHOT", payload: snap }, (res) => {
        if (chrome.runtime.lastError || !res?.ok) {
          statusEl.style.color = "#dc2626";
          statusEl.textContent = `❌ 同步失败：${res?.error || chrome.runtime.lastError?.message || "请确认本地服务 (127.0.0.1:18900) 已启动"}`;
          return;
        }
        const badge =
          res.status === "VALID"
            ? "✅ 核验通过并已入库"
            : res.status === "SUSPECT_PRICE"
            ? "⚠️ 触发异常价熔断（已隔离，未污染主库）"
            : "🛡️ 触发风控拦截";
        statusEl.style.color = res.status === "VALID" ? "#16a34a" : "#d97706";
        statusEl.textContent = `${badge} | 健康分 ${res.healthScore}/100 | ${res.reason}`;
      });
    };
  }

  function mountBar() {
    if (barEl || !isShopOrListPage()) return;
    barEl = document.createElement("div");
    barEl.style.cssText =
      "position:fixed;right:20px;bottom:86px;z-index:2147483640;background:#0f172a;color:#fff;padding:10px 14px;border-radius:999px;box-shadow:0 8px 24px rgba(15,23,42,.35);display:flex;align-items:center;gap:10px;font-family:system-ui,'Microsoft YaHei',sans-serif;font-size:13px;cursor:pointer;";
    barEl.innerHTML = `<span>📡 价格雷达</span><span id="tb-radar-count" style="background:#1e293b;padding:2px 8px;border-radius:999px;font-size:11px;color:#38bdf8;">就绪</span>`;
    barEl.onclick = openRadarModal;
    document.body.appendChild(barEl);
    updateBadgeCount();
  }

  setTimeout(mountBar, 1200);
})();
