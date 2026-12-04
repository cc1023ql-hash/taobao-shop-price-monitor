/**
 * 运行在 ISOLATED 世界：
 * 1. 接收 MAIN 世界被动拦截的接口商品数据；
 * 2. 扫描页面 DOM 交叉核验价格（拆出展示价/淘金币/首单礼金/含首单活动价/排除首单标价/折后推算）、主图、榜单与具体活动、活动时间窗；
 * 3. 实时检测淘宝盾/登录失效，遇阻即停；
 * 4. 注入轻量悬浮雷达条 + 筛选导出/一键同步弹窗。
 */
(() => {
  if (window.__TB_PRICE_RADAR_CONTENT__) return;
  window.__TB_PRICE_RADAR_CONTENT__ = true;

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
  const round2 = (n) => Number(Number(n).toFixed(2));
  const pad2 = (n) => String(n).padStart(2, "0");
  const fmtDate = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  const fmtDateTime = (d) => `${fmtDate(d)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  const toNum = (s) => {
    const m = String(s || "").replace(/,/g, "").match(/\d+(\.\d+)?/);
    return m ? round2(parseFloat(m[0])) : null;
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

  function resolveYMD(mo, da, ref) {
    const m = Number(mo), d = Number(da);
    if (m < 1 || m > 12 || d < 1 || d > 31) return "";
    const y = (ref.getMonth() + 1 >= 11 && m <= 2) ? ref.getFullYear() + 1 : ref.getFullYear();
    return `${y}-${pad2(m)}-${pad2(d)}`;
  }

  function normClock(hh, mm, isEvening) {
    let h = Number(hh);
    const m = Number(mm || 0);
    if (isEvening && h >= 1 && h <= 11) h += 12;
    if (h === 24 && m === 0) return "23:59";
    if (h < 0 || h > 23 || m < 0 || m > 59) return "";
    return `${pad2(h)}:${pad2(m)}`;
  }

  function extractActivityTime(line) {
    const s = String(line || "");
    const now = new Date();
    let m = s.match(/(\d{1,2})[月./](\d{1,2})日?\s*(\d{1,2})(?::(\d{2})|[点时](\d{2})?分?)\s*[-~至到]\s*(?:(\d{1,2})[月./](\d{1,2})日?\s*)?(\d{1,2})(?::(\d{2})|[点时](\d{2})?分?)/);
    if (m) {
      const sd = resolveYMD(m[1], m[2], now);
      const ed = m[6] && m[7] ? resolveYMD(m[6], m[7], now) : sd;
      const st = normClock(m[3], m[4] || m[5], false);
      const et = normClock(m[8], m[9] || m[10], false);
      if (sd && st && ed && et) return { startTime: `${sd} ${st}`, endTime: `${ed} ${et}`, timeText: m[0], timeConfirmed: true };
    }
    m = s.match(/(\d{1,2})[月./](\d{1,2})日?\s*(\d{1,2})(?::(\d{2})|[点时](\d{2})?分?)(开抢|开启|开始|截至|截止|结束)?/);
    if (m) {
      const d = resolveYMD(m[1], m[2], now);
      const t = normClock(m[3], m[4] || m[5], false);
      if (d && t) {
        const isEnd = /截至|截止|结束/.test(m[6] || "");
        return { startTime: isEnd ? "" : `${d} ${t}`, endTime: isEnd ? `${d} ${t}` : "", timeText: m[0], timeConfirmed: true };
      }
    }
    m = s.match(/(今晚|今天|今日|明晚|明天|明日)\s*(\d{1,2})(?::(\d{2})|[点时](\d{2})?分?)(开抢|开启|开始|截至|截止|结束)?/);
    if (m) {
      const target = new Date(now.getTime() + (/明/.test(m[1]) ? 86400000 : 0));
      const t = normClock(m[2], m[3] || m[4], /晚/.test(m[1]));
      if (t) {
        const isEnd = /截至|截止|结束/.test(m[5] || "");
        const dt = `${fmtDate(target)} ${t}`;
        return { startTime: isEnd ? "" : dt, endTime: isEnd ? dt : "", timeText: m[0], timeConfirmed: true };
      }
    }
    m = s.match(/(距开始|距离开始|距开抢|距结束|距离结束|还剩)\s*(?:(\d+)\s*天)?\s*(?:(\d+)\s*(?:小时|时))?\s*(?:(\d+)\s*分)?/);
    if (m && (m[2] || m[3] || m[4])) {
      const ms = (Number(m[2] || 0) * 86400 + Number(m[3] || 0) * 3600 + Number(m[4] || 0) * 60) * 1000;
      if (ms > 0) {
        const dt = fmtDateTime(new Date(now.getTime() + ms));
        const isStart = /开始|开抢/.test(m[1]);
        return { startTime: isStart ? dt : "", endTime: isStart ? "" : dt, timeText: m[0], timeConfirmed: true };
      }
    }
    m = s.match(/(\d{1,2})[月./](\d{1,2})日?\s*[-~至到]\s*(?:(\d{1,2})[月./])?(\d{1,2})日?/);
    if (m) {
      const sd = resolveYMD(m[1], m[2], now);
      const ed = resolveYMD(m[3] || m[1], m[4], now);
      return { startTime: sd ? `${sd} 00:00` : "", endTime: ed ? `${ed} 23:59` : "", timeText: m[0], timeConfirmed: false };
    }
    return { startTime: "", endTime: "", timeText: "", timeConfirmed: false };
  }

  function extractBannerCampaigns(items) {
    const lines = new Set();
    document.querySelectorAll("div, span, p, a, li").forEach((el) => {
      if (el.closest("a[href*='item.htm']")) return;
      const t = cleanText(el.innerText);
      if (!t || t.length < 4 || t.length > 90) return;
      if (/(官方立减|跨店满|双12|双十二|双11|双十一|年货节|三八|38|焕新|618|品类加补|平台加补|满\d+减\d+)/.test(t)) {
        lines.add(t);
      }
    });
    const acts = [];
    const seen = new Set();
    const push = (a) => {
      const k = `${a.title}|${a.startTime}|${a.endTime}`;
      if (seen.has(k)) return;
      seen.add(k);
      acts.push(a);
    };

    for (const line of lines) {
      let title = "";
      let level = "日常活动";
      if (/双12|双十二/.test(line)) { title = "双12"; level = "A级活动"; }
      else if (/双11|双十一/.test(line)) { title = "双11 全球狂欢季"; level = "S级大促"; }
      else if (/年货节/.test(line)) { title = "年货节"; level = "A级活动"; }
      else if (/三八|38|焕新/.test(line)) { title = "三八焕新节"; level = "A级活动"; }
      else if (/618/.test(line)) { title = "618 年中大促"; level = "S级大促"; }
      else if (/品类加补|平台加补|.{0,4}加补/.test(line)) { title = "平台/品类加补"; level = "日常活动"; }
      else if (/官方立减/.test(line)) { title = "官方立减"; level = "日常活动"; }
      else if (/跨店满\d+减\d+/.test(line)) { title = "跨店满减活动"; level = "A级活动"; }
      if (title) {
        const tm = extractActivityTime(line);
        push({ title, level, rules: line, source: "页面自动检测", ...tm, itemIds: [] });
      }
    }

    const officialIds = items.filter((x) => /官方立减/.test(x.activitySummary || "")).map((x) => x.itemId);
    if (officialIds.length >= Math.max(3, Math.floor(items.length * 0.15))) {
      push({ title: "官方立减", level: "日常活动", rules: `页面实测 ${officialIds.length}/${items.length} 款标注官方立减`, source: "页面自动检测", startTime: "", endTime: "", timeText: "", timeConfirmed: false, itemIds: officialIds });
    }
    const subsidyIds = items.filter((x) => /加补|补贴后|百亿补贴/.test(x.activitySummary || "")).map((x) => x.itemId);
    if (subsidyIds.length >= Math.max(3, Math.floor(items.length * 0.15))) {
      push({ title: "平台/品类加补", level: "日常活动", rules: `页面实测 ${subsidyIds.length}/${items.length} 款标注补贴/加补`, source: "页面自动检测", startTime: "", endTime: "", timeText: "", timeConfirmed: false, itemIds: subsidyIds });
    }
    return acts;
  }

  function extractDomItems() {
    const links = Array.from(document.querySelectorAll("a[href*='item.htm']"));
    const cardMap = new Map();

    for (const a of links) {
      const href = a.href || a.getAttribute("href") || "";
      const idMatch = href.match(/[?&]id=(\d{8,16})/);
      if (!idMatch) continue;
      const itemId = idMatch[1];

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

      // 展示价格
      let domPrice = null;
      const priceEl = card.querySelector("[class*='price'], [class*='Price'], strong, em");
      if (priceEl && !priceEl.closest("s, del")) {
        const pText = cleanText(priceEl.textContent);
        if (/¥|￥|\d+\.\d{2}/.test(pText)) domPrice = toNum(pText);
      }
      if (domPrice === null) {
        const pm = cardText.match(/[¥￥]\s*(\d+(?:\.\d{1,2})?)/);
        if (pm) domPrice = round2(parseFloat(pm[1]));
      }

      // 抓取页面划线原价（只认真实 line-through / s / del 节点，不编造）
      let domOriginPrice = null;
      for (const el of card.querySelectorAll("s, del, [class*='orig'], [class*='Orig'], [class*='line'], span, div")) {
        const isStrikeTag = el.tagName === "S" || el.tagName === "DEL";
        const cs = isStrikeTag ? null : getComputedStyle(el);
        if (isStrikeTag || (cs && (cs.textDecorationLine || "").includes("line-through"))) {
          const op = toNum(el.innerText);
          if (op !== null && op > 0 && op < 100000 && (domPrice === null || (op >= domPrice && op <= domPrice * 10))) {
            domOriginPrice = op;
            break;
          }
        }
      }

      // 淘金币抵扣
      let coinDiscount = 0;
      const coinM = cardText.match(/淘金币[^\d¥￥]{0,12}(?:抵扣?|减|省|已抵)?\s*[¥￥]?\s*(\d+(?:\.\d{1,2})?)/);
      if (coinM) coinDiscount = round2(parseFloat(coinM[1]));

      // 首单/新客礼金识别（明示 + 2% 淘金币反推核验）
      let firstOrderDiscount = 0;
      const foParts = [];
      const foDirect = cardText.match(/(?:首单|新客)[^¥￥\n]{0,24}(?:直降|立减|礼金|减)\s*[¥￥]?\s*(\d+(?:\.\d{1,2})?)\s*元?/);
      if (foDirect) {
        firstOrderDiscount = round2(parseFloat(foDirect[1]));
        foParts.push(`首单礼金¥${firstOrderDiscount}`);
      }
      if (firstOrderDiscount === 0 && domPrice !== null && coinDiscount > 0) {
        const base = round2(coinDiscount / 0.02);
        const gap = round2(base - round2(domPrice + coinDiscount));
        if (base >= 15 && Math.abs(base - Math.round(base)) < 0.02 && gap >= 1 && gap <= 15 && Math.abs(gap - Math.round(gap)) < 0.02 && gap / base <= 0.22) {
          firstOrderDiscount = Math.round(gap);
          foParts.push(`首单礼金¥${firstOrderDiscount}`);
        }
      }

      // 榜单荣誉单独拆出（不混入活动列）
      const rankMatches = cardText.match(/(?:88VIP甄选回购榜(?:第\d+名)?|(?:[^\s]{0,8})?(?:回购榜|好评榜|热销榜|畅销榜|人气榜)[·・]?第?\d*名?)/g);
      const rankBadge = rankMatches ? [...new Set(rankMatches.map(cleanText))].join("、") : "";

      // 商品卡真实具体活动
      const promoRegex = /(?:官方立减\s*(?:\d+(?:\.\d+)?%|[¥￥]?\d+(?:\.\d+)?元?)|官方立减|跨店满\d+减\d+|(?:店铺券|品类券|领券|券后|券)?满\d+元?减\d+元?|(?:满)?\d+件\d+(?:\.\d+)?折|第[二2]件半价|限时秒杀|限时特惠|单件直降\s*[¥￥]?\d+(?:\.\d+)?元?|直降\s*[¥￥]?\d+(?:\.\d+)?元?|平台加补后|补贴后|百亿补贴|聚划算|88VIP\s*9\.?5折|会员专享价|品牌新客补贴)/g;
      const promoMatches = cardText.match(promoRegex) || [];
      const specificActivities = [...new Set([...promoMatches.map(cleanText), ...foParts])];

      const img = card.querySelector("img");
      const titleEl = card.querySelector("[class*='title'], [class*='Title']");
      const title = cleanText(titleEl?.textContent || img?.alt || a.title || "");

      let salesCount = 0;
      const sm = cardText.match(/(\d+(?:\.\d+)?)(万)?\+?人付款/);
      if (sm) salesCount = Math.round(Number(sm[1]) * (sm[2] ? 10000 : 1));

      cardMap.set(itemId, {
        itemId,
        title: title || `商品 ${itemId}`,
        picUrl: img?.src || img?.getAttribute("data-src") || "",
        itemUrl: `https://item.taobao.com/item.htm?id=${itemId}`,
        domPrice,
        domOriginPrice,
        coinDiscount,
        firstOrderDiscount,
        rankBadge,
        specificActivities,
        priceDeductedOnList: /(券后|折后|补贴后|平台加补后|到手价|预估到手|立减后|已减|优惠后)/.test(cardText),
        salesCount,
        activitySummary: specificActivities.join("；"),
      });
    }
    return cardMap;
  }

  function sanitizeOriginPrice(candidate, sellPrice) {
    if (candidate === null || candidate === undefined || !Number.isFinite(Number(candidate))) return null;
    const op = round2(candidate);
    if (op <= 0 || op >= 100000) return null;
    if (sellPrice !== null && sellPrice > 0 && (op < sellPrice || op > sellPrice * 10)) return null;
    return op;
  }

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
        detectedActivities: [],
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
      const displayPrice = domPrice ?? apiPrice;
      const coinDiscount = dom?.coinDiscount || 0;
      const firstOrderDiscount = dom?.firstOrderDiscount || 0;
      const activityPrice = displayPrice !== null ? round2(displayPrice + coinDiscount) : null;
      const beforeFirstOrderPrice = activityPrice !== null ? round2(activityPrice + firstOrderDiscount) : null;

      // 安全原价抓取：优先页面真实划线价，其次接口原价；严格过滤异常值，绝不污染最终价与熔断引擎
      const safeDomOrig = sanitizeOriginPrice(dom?.domOriginPrice, displayPrice);
      const safeApiOrig = sanitizeOriginPrice(api?.apiOriginPrice, displayPrice);
      const grabbedOriginPrice = safeDomOrig ?? safeApiOrig ?? null;
      const originPriceSource = safeDomOrig !== null ? "页面划线价" : safeApiOrig !== null ? "接口原价" : "";
      const rawPrice = grabbedOriginPrice ?? beforeFirstOrderPrice ?? displayPrice;

      // 仅当列表页未直显折后价且有明确折扣活动时，推算折后参考价
      const specificActivities = dom?.specificActivities?.length ? dom.specificActivities : (api?.activitySummary ? [api.activitySummary] : []);
      const promoJoined = specificActivities.join("；");
      let estimatedPromoPrice = null;
      let promoCalcNote = "";
      if (activityPrice !== null && !dom?.priceDeductedOnList && promoJoined) {
        let est = activityPrice;
        const pctM = promoJoined.match(/官方立减\s*(\d+(?:\.\d+)?)%/);
        const yuanM = !pctM && promoJoined.match(/(?:官方立减|单件直降|直降)\s*[¥￥]?(\d+(?:\.\d+)?)元?/);
        const vipM = promoJoined.match(/88VIP\s*9\.?5折/i);
        if (pctM) est = round2(est * (1 - parseFloat(pctM[1]) / 100));
        else if (yuanM) est = round2(Math.max(0.01, est - parseFloat(yuanM[1])));
        if (vipM) est = round2(est * 0.95);
        if (est < activityPrice) {
          estimatedPromoPrice = est;
          promoCalcNote = `原¥${activityPrice} 按「${promoJoined}」推算 ≈ ¥${est}`;
        }
      }

      const priceSource =
        apiPrice !== null && domPrice !== null ? "API_DOM_VERIFIED" : apiPrice !== null ? "API_ONLY" : "DOM_ONLY";

      items.push({
        itemId,
        title: dom?.title || api?.title || `商品 ${itemId}`,
        picUrl: dom?.picUrl || api?.picUrl || "",
        itemUrl: dom?.itemUrl || `https://item.taobao.com/item.htm?id=${itemId}`,
        apiPrice,
        domPrice,
        displayPrice,
        coinDiscount,
        firstOrderDiscount,
        activityPrice,
        beforeFirstOrderPrice,
        estimatedPromoPrice,
        promoCalcNote,
        finalPrice: displayPrice,
        rawPrice,
        grabbedOriginPrice,
        originPriceSource,
        priceSource,
        rankBadge: dom?.rankBadge || "",
        specificActivities,
        salesCount: dom?.salesCount || api?.salesCount || 0,
        activitySummary: promoJoined || "无活动日常款",
      });
    }

    const detectedActivities = extractBannerCampaigns(items);

    return {
      status: "OK",
      shopId,
      storeName,
      url: location.href,
      capturedAt: new Date().toISOString(),
      detectedActivities,
      items,
    };
  }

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
    const headers = ["商品ID", "标题", "实付展示价", "首单礼金", "淘金币", "含首单活动价", "排除首单标价", "折后推算价", "接口价", "页面价", "价格来源", "销量", "具体活动", "榜单", "链接"];
    const rows = items.map((it) => [
      it.itemId,
      `"${String(it.title).replace(/"/g, '""')}"`,
      it.displayPrice ?? "",
      it.firstOrderDiscount ?? 0,
      it.coinDiscount ?? 0,
      it.activityPrice ?? "",
      it.beforeFirstOrderPrice ?? "",
      it.estimatedPromoPrice ?? "",
      it.apiPrice ?? "",
      it.domPrice ?? "",
      it.priceSource,
      it.salesCount,
      `"${String(it.activitySummary).replace(/"/g, '""')}"`,
      `"${String(it.rankBadge || "").replace(/"/g, '""')}"`,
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
        <td style="padding:8px;max-width:250px;">
          <div style="font-weight:600;color:#0f172a;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" title="${it.title}">${it.title}</div>
          <div style="font-size:11px;color:#64748b;">ID: ${it.itemId} ${it.rankBadge ? `<span style="background:#fef3c7;color:#92400e;padding:1px 5px;border-radius:4px;">${it.rankBadge}</span>` : ""}</div>
        </td>
        <td style="padding:8px;font-weight:700;color:#e11d48;">¥${it.displayPrice ?? "-"}</td>
        <td style="padding:8px;font-size:12px;color:#16a34a;">${it.firstOrderDiscount > 0 ? `-¥${it.firstOrderDiscount}` : "-"}</td>
        <td style="padding:8px;font-size:12px;color:#d97706;">${it.coinDiscount > 0 ? `-¥${it.coinDiscount}` : "-"}</td>
        <td style="padding:8px;font-size:12px;font-weight:600;color:#0f172a;">¥${it.activityPrice ?? "-"}</td>
        <td style="padding:8px;font-size:12px;color:#0369a1;max-width:200px;">${it.activitySummary || "-"}</td>
      </tr>`
      )
      .join("");

    const campNote = snap.detectedActivities.length
      ? `识别到 ${snap.detectedActivities.length} 个活动（${snap.detectedActivities.map((a) => a.title).join("、")}）`
      : "当前页未检测到横幅活动";

    modalEl.innerHTML = `
      <div style="width:980px;max-width:95vw;max-height:86vh;background:#fff;border-radius:12px;box-shadow:0 20px 50px rgba(0,0,0,.25);display:flex;flex-direction:column;overflow:hidden;">
        <div style="padding:14px 20px;background:#0f172a;color:#fff;display:flex;align-items:center;justify-content:space-between;">
          <div>
            <span style="font-size:16px;font-weight:700;">📡 淘宝价格雷达 · ${snap.storeName}</span>
            <span style="margin-left:12px;font-size:12px;color:#94a3b8;">共捕获 ${snap.items.length} 款 · ${campNote} ${snap.status === "BLOCKED" ? "（⚠️ 风控拦截）" : ""}</span>
          </div>
          <button id="tb-radar-close" style="background:none;border:none;color:#cbd5e1;font-size:20px;cursor:pointer;">✕</button>
        </div>
        <div style="padding:12px 20px;background:#f8fafc;border-bottom:1px solid #e2e8f0;display:flex;gap:10px;align-items:center;justify-content:space-between;">
          <div id="tb-radar-sync-status" style="font-size:13px;color:#334155;">提示：已自动拆出实付展示价、首单礼金、淘金币与含首单活动价，同步后过异常价熔断引擎。</div>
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
                <th style="padding:10px 8px;">实付展示价</th>
                <th style="padding:10px 8px;">首单礼金</th>
                <th style="padding:10px 8px;">淘金币</th>
                <th style="padding:10px 8px;">含首单活动价</th>
                <th style="padding:10px 8px;">具体活动</th>
              </tr>
            </thead>
            <tbody>${rowsHtml || '<tr><td colspan="7" style="padding:24px;text-align:center;color:#64748b;">暂无商品数据，请向下浏览页面后重试</td></tr>'}</tbody>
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
