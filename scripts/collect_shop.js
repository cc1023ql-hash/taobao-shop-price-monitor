/**
 * 淘宝 / 天猫 PC 端店铺页通用采集脚本（含每次图片完整性核验 + 价格专属节点核验 + 首单礼金独立拆分）
 * 用途：供 chrome-devtools MCP 的 evaluate_script（内联 function 模式）执行
 * 约束：
 *   1. 仅采集页面实际可见数据，严禁编造划线原价、优惠金额或活动日期；
 *   2. 若检测到登录重定向或滑块验证，立即返回 BLOCKED 状态；
 *   3. 过滤顶部 TOP1/2/3 无价榜单小图节点，防止吞掉真实商品卡片或串错主图；
 *   4. 每次强制检测主图加载状态（未加载自动滚入视口补救）与价格专属 DOM 节点；
 *   5. 默认保留首单礼金（不排除），同时单独拆出 firstOrderDiscount 与 beforeFirstOrderPrice 供自由切换选择。
 */
async () => {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const round2 = (n) => Number(Number(n).toFixed(2));
  const cleanText = (s) => String(s || "").replace(/\s+/g, " ").trim();
  // 核心 SKU：执行前由 Agent 把 "__CORE_WATCH_IDS__" 替换为 watchlist.json 的 itemId（如 "123","456"）；不替换则自动取页面前 5 款做价格核验
  const CORE_WATCH_IDS = ["__CORE_WATCH_IDS__"].filter((x) => /^\d{6,}$/.test(String(x)));
  const detectStoreName = () => {
    const sels = [".shop-name", ".shop-name-link", ".slogo-shopname", "[class*='shopName']", "[class*='ShopName']", "[class*='shop-name']"];
    for (const s of sels) {
      const el = document.querySelector(s);
      const t = el ? cleanText(el.textContent) : "";
      if (t && t.length <= 40) return t;
    }
    const parts = String(document.title || "").split(/[-|_–—]/).map((x) => cleanText(x)).filter(Boolean);
    const shopPart = parts.find((p) => /店|铺|旗舰|专营|专卖/.test(p) && !/淘宝网|天猫|Tmall/i.test(p));
    return shopPart || parts.find((p) => !/首页|淘宝网|天猫|Tmall|所有宝贝|全部宝贝/i.test(p)) || location.hostname;
  };

  // 1. 登录拦截与滑块验证检测
  const detectBlock = () => {
    const href = location.href || "";
    const title = document.title || "";
    const bodyText = (document.body && document.body.innerText) ? document.body.innerText.slice(0, 2000) : "";

    if (/login\.(taobao|tmall)\.com/i.test(href) || /会员登录|扫码登录|密码登录/.test(title)) {
      return { blocked: true, blockType: "LOGIN_REQUIRED", reason: `页面已重定向至登录页（${href}）` };
    }
    if (/(punish|sec\.taobao\.com|baxia|captcha|verify|x5sec)/i.test(href)) {
      return { blocked: true, blockType: "SHIELD_CHALLENGE", reason: `触发淘宝安全盾/风控验证（${href}）` };
    }
    const captchaEl = document.querySelector(
      "#nc_1_n1z, .nc_wrapper, .baxia-dialog, .sufei-dialog, iframe[src*='punish'], iframe[src*='captcha'], iframe[src*='x5sec'], [id*='baxia-dialog']"
    );
    if (captchaEl) {
      return { blocked: true, blockType: "SHIELD_CHALLENGE", reason: "页面出现滑块或人机安全验证弹窗（淘宝盾）" };
    }
    const hasItems = Boolean(document.querySelector("a[href*='item.htm']"));
    if (!hasItems && /系统繁忙|挤爆了|被挤爆|访问过于频繁|请稍后再试|操作过于频繁/.test(bodyText)) {
      return { blocked: true, blockType: "RATE_LIMITED", reason: "触发淘宝限流或系统繁忙提示，已立刻停止避免加重风控" };
    }
    if (!hasItems && /请先登录|滑动验证|安全验证|亲，访问受限|无法访问/.test(bodyText)) {
      return { blocked: true, blockType: /登录/.test(bodyText) ? "LOGIN_REQUIRED" : "SHIELD_CHALLENGE", reason: "页面提示访问受限、需要登录或安全验证" };
    }
    return { blocked: false, blockType: "", reason: "" };
  };

  const initialBlock = detectBlock();
  if (initialBlock.blocked) {
    return {
      status: "BLOCKED",
      blockType: initialBlock.blockType || "SHIELD_CHALLENGE",
      reason: initialBlock.reason,
      capturedAt: new Date().toISOString(),
      url: location.href,
      title: document.title,
      store: detectStoreName(),
      promos: [],
      promoRawLines: [],
      redPacketInfo: { detected: false, amount: 0, text: "" },
      detectedActivities: [],
      items: []
    };
  }

  // 等待首屏异步优惠（首单礼金 / 淘金币 / 平台补贴）完成水合
  await sleep(1200);

  // 2. 分段向下滚动，触发懒加载主图与全部商品卡片
  const jitter = (base, spread = 180) => base + Math.floor(Math.random() * spread);
  const scrollPass = async (stepPx, maxSteps, waitMs) => {
    let lastY = -1;
    for (let i = 0; i < maxSteps; i++) {
      window.scrollBy(0, stepPx + Math.floor(Math.random() * 80));
      await sleep(jitter(waitMs, 200));
      if (i % 5 === 4 && detectBlock().blocked) break;
      const currentY = window.scrollY;
      const reachedBottom = currentY + window.innerHeight >= document.documentElement.scrollHeight - 40;
      if (reachedBottom || currentY === lastY) break;
      lastY = currentY;
    }
  };
  await scrollPass(640, 28, 460);
  await sleep(jitter(1100, 300));
  const countUniqueIds = () =>
    new Set(
      Array.from(document.querySelectorAll("a[href*='item.htm']"))
        .map((a) => ((a.href || a.getAttribute("href") || "").match(/[?&]id=(\d{8,16})/) || [])[1])
        .filter(Boolean)
    ).size;
  if (countUniqueIds() === 0 && !detectBlock().blocked) {
    window.scrollTo(0, 0);
    await sleep(jitter(700, 200));
    await scrollPass(620, 30, 520);
    await sleep(jitter(1200, 300));
  }
  window.scrollTo(0, 0);
  await sleep(400);

  const afterScrollBlock = detectBlock();
  if (afterScrollBlock.blocked) {
    return {
      status: "BLOCKED",
      blockType: afterScrollBlock.blockType || "SHIELD_CHALLENGE",
      reason: afterScrollBlock.reason,
      capturedAt: new Date().toISOString(),
      url: location.href,
      title: document.title,
      store: detectStoreName(),
      promos: [],
      promoRawLines: [],
      redPacketInfo: { detected: false, amount: 0, text: "" },
      detectedActivities: [],
      items: []
    };
  }

  // 3. 工具函数：图片与价格精准解析
  const normalizeUrl = (raw) => {
    if (!raw) return "";
    let url = String(raw).trim();
    if (!url || url.startsWith("data:")) return "";
    if (url.includes(",")) {
      const parts = url.split(",").map((s) => s.trim().split(/\s+/)[0]).filter(Boolean);
      url = parts[parts.length - 1] || "";
    } else {
      url = url.split(/\s+/)[0];
    }
    if (url.startsWith("//")) url = "https:" + url;
    if (!/^https?:\/\//i.test(url)) return "";
    return url;
  };

  const isPlaceholderOrBadgeImg = (url, imgEl) => {
    if (!url) return true;
    const lower = url.toLowerCase();
    if (!lower.includes("alicdn.com")) return true;
    if (
      lower.includes("tps-2-2") ||
      lower.includes("spacer") ||
      lower.includes("blank") ||
      lower.includes("loading") ||
      lower.includes("top1") ||
      lower.includes("top2") ||
      lower.includes("top3") ||
      lower.includes("_36x36") ||
      lower.includes("_50x50") ||
      lower.includes("_60x60") ||
      lower.includes("_90x90") ||
      lower.includes("_110x110")
    ) {
      return true;
    }
    if (imgEl) {
      const alt = String(imgEl.getAttribute("alt") || "");
      if (/榜单第\d+名/.test(alt)) return true;
      const cls = String(imgEl.className || "");
      if (/thumb/i.test(cls)) return true;
      const rect = imgEl.getBoundingClientRect();
      const natW = imgEl.naturalWidth || 0;
      const natH = imgEl.naturalHeight || 0;
      if ((natW > 0 && natW < 60) || (natH > 0 && natH < 60)) return true;
      if ((rect.width > 0 && rect.width < 60) || (rect.height > 0 && rect.height < 60)) return true;
    }
    return false;
  };

  const inspectCardImage = (card) => {
    const imgs = Array.from(card.querySelectorAll("img"));
    const candidates = [];
    for (const img of imgs) {
      const rawUrls = [
        img.currentSrc,
        img.getAttribute("src"),
        img.getAttribute("srcset"),
        img.getAttribute("data-ks-lazyload"),
        img.getAttribute("data-src"),
        img.getAttribute("data-original")
      ];
      for (const raw of rawUrls) {
        const url = normalizeUrl(raw);
        if (!url || isPlaceholderOrBadgeImg(url, img)) continue;
        const rect = img.getBoundingClientRect();
        const w = Math.max(rect.width || 0, img.naturalWidth || 0, Number(img.getAttribute("width") || 0));
        const h = Math.max(rect.height || 0, img.naturalHeight || 0, Number(img.getAttribute("height") || 0));
        const loaded = Boolean(img.complete && (img.naturalWidth || 0) >= 60);
        candidates.push({ url, area: w * h, loaded });
        break;
      }
    }
    if (candidates.length === 0) return { url: "", loaded: false };
    candidates.sort((a, b) => (Number(b.loaded) - Number(a.loaded)) || (b.area - a.area));
    return { url: candidates[0].url, loaded: candidates[0].loaded };
  };

  const extractItemId = (href) => {
    if (!href) return "";
    const m = href.match(/[?&]id=(\d{8,16})/);
    return m ? m[1] : "";
  };

  // 解析带空格小数的价格字符串（兼容天猫 "¥ 45 .02" 拆节点渲染）
  const parsePriceNumber = (text) => {
    const m = String(text || "").match(/(?:¥|￥)\s*(\d+)(?:\s*\.\s*(\d{1,2}))?/);
    if (!m) return null;
    const val = m[2] !== undefined ? parseFloat(`${m[1]}.${m[2]}`) : parseFloat(m[1]);
    return Number.isFinite(val) ? round2(val) : null;
  };

  // 从商品卡片专属价格节点提取展示价并核验（防止误抓满减/礼金金额）
  const extractVerifiedPrice = (card, rawText) => {
    const priceCandidates = [];
    const priceEls = Array.from(card.querySelectorAll("[class*='price'], [class*='Price']"));
    for (const el of priceEls) {
      if (el.closest("s, del")) continue;
      const cs = getComputedStyle(el);
      if ((cs.textDecorationLine || "").includes("line-through")) continue;
      const txt = cleanText(el.innerText || "");
      if (!txt || txt.length > 48) continue;
      if (/淘金币|直降|立减|礼金|满\d+/.test(txt) && !/^[¥￥]/.test(txt)) continue;
      const p = parsePriceNumber(txt);
      if (p !== null && p > 0) {
        const fontSize = parseFloat(cs.fontSize || "12") || 12;
        priceCandidates.push({ price: p, rawPriceText: txt, fontSize });
      }
    }
    if (priceCandidates.length > 0) {
      priceCandidates.sort((a, b) => b.fontSize - a.fontSize);
      return {
        displayPrice: priceCandidates[0].price,
        rawPriceText: priceCandidates[0].rawPriceText,
        domMatched: true
      };
    }
    // 兜底：剔除前置礼金短语后再匹配价格
    const sanitized = String(rawText || "").replace(/[¥￥]\s*\d+(?:\.\d+)?\s*元?\s*(?:首单|礼金|红包|优惠券|立减)/g, " ");
    const fallback = parsePriceNumber(sanitized);
    const rawMatch = sanitized.match(/(?:¥|￥)\s*\d+(?:\s*\.\s*\d{1,2})?/);
    return {
      displayPrice: fallback,
      rawPriceText: rawMatch ? cleanText(rawMatch[0]) : "",
      domMatched: false
    };
  };

  // 4. 采集店铺/平台活动规则与限时红包信息
  const PROMO_RE = /满\d+|减\d+|首单|新客|加补|补贴|立减|优惠券|店铺券|领券|购物津贴|跨店|淘金币|支付宝|88VIP|红包|大促|预售|定金|狂欢|年货节|双1[12]|双旦|礼遇季|圣诞|元旦|618|三八|38|焕新|品类券|前N件|官方补贴|聚划算|百亿补贴|天天特卖|明晚|开抢|限时/;
  const isVisible = (el) => {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== "hidden" && cs.display !== "none" && Number(cs.opacity) !== 0;
  };
  const insideItemCard = (el) => !!el.closest("a[href*='item.htm']");

  const promoLines = new Set();
  const addPromoLine = (txt) => {
    if (!txt || txt.length < 4 || txt.length > 220) return;
    if (!PROMO_RE.test(txt)) return;
    if (/人付款|人收货|已售/.test(txt)) return;
    if (/综合\s*销量.*价格/.test(txt) || /^限时红包$/.test(txt)) return;
    promoLines.add(txt);
  };

  const promoSelectors = [
    "[class*='coupon']", "[class*='Coupon']",
    "[class*='voucher']", "[class*='Voucher']",
    "[class*='promo']", "[class*='Promo']",
    "[class*='activity']", "[class*='Activity']",
    "[class*='benefit']", "[class*='Benefit']",
    "[class*='discount']", "[class*='Discount']",
    "[class*='bonus']", "[class*='quan']",
    "[class*='redpacket']", "[class*='redPacket']", "[class*='hongbao']",
    "[class*='shop-header']", "[class*='ShopHeader']", "[class*='shopHeader']",
    "[class*='banner']", "[class*='Banner']"
  ];
  for (const sel of promoSelectors) {
    document.querySelectorAll(sel).forEach((el) => {
      if (insideItemCard(el) || !isVisible(el)) return;
      addPromoLine(cleanText(el.innerText));
    });
  }

  const topLimit = 1800;
  document.querySelectorAll("div, span, p, a, li, em, strong, b, button").forEach((el) => {
    if (el.children.length > 4 || insideItemCard(el)) return;
    const rect = el.getBoundingClientRect();
    if (rect.top + window.scrollY > topLimit || !isVisible(el)) return;
    addPromoLine(cleanText(el.innerText));
  });

  const dedupedPromoLines = (() => {
    const arr = Array.from(promoLines).sort((a, b) => b.length - a.length);
    const kept = [];
    for (const line of arr) {
      if (!kept.some((k) => k.includes(line))) kept.push(line);
    }
    return kept;
  })();

  const redPacketInfo = (() => {
    for (const line of dedupedPromoLines) {
      if (/综合\s*销量.*价格/.test(line)) continue;
      if (/天降红包|限时红包/.test(line) && /无门槛/.test(line)) {
        const amt = parsePriceNumber(line);
        return { detected: true, amount: amt || 0, text: line };
      }
    }
    for (const line of dedupedPromoLines) {
      if (/综合\s*销量.*价格/.test(line)) continue;
      if (/天降红包/.test(line) || (/限时红包/.test(line) && /(?:¥|￥|\d+\s*元|满\d+|立减|领)/.test(line))) {
        const amt = parsePriceNumber(line);
        return { detected: true, amount: amt || 0, text: line };
      }
    }
    return { detected: false, amount: 0, text: "" };
  })();

  const categorizePromos = (lines) => {
    const groups = {
      "官方立减/跨店满减": [],
      "平台优惠/加补": [],
      "店铺满减券": [],
      "首单/新客补贴": [],
      "支付优惠": [],
      "大促/会员活动": [],
      "个人限时红包": []
    };
    for (const line of lines) {
      if (/天降红包|限时红包/.test(line)) {
        groups["个人限时红包"].push(line);
      } else if (/官方立减|跨店|购物津贴/.test(line)) {
        groups["官方立减/跨店满减"].push(line);
      } else if (/加补|平台|补贴|券满\d+/.test(line)) {
        groups["平台优惠/加补"].push(line);
      } else if (/首单|新客/.test(line)) {
        groups["首单/新客补贴"].push(line);
      } else if (/支付宝|微信|支付|银行卡/.test(line)) {
        groups["支付优惠"].push(line);
      } else if (/满\d+.*减\d+|店铺券|优惠券|领券|入会/.test(line)) {
        groups["店铺满减券"].push(line);
      } else if (/88VIP|大促|预售|定金|狂欢|年货节|双1[12]|双旦|礼遇季|圣诞|元旦|618|三八|38|焕新|前N件/.test(line)) {
        groups["大促/会员活动"].push(line);
      }
    }
    const result = [];
    for (const [type, list] of Object.entries(groups)) {
      const uniq = Array.from(new Set(list)).slice(0, 5);
      if (uniq.length > 0) {
        result.push({ type, detail: uniq.join("；") });
      }
    }
    return result;
  };

  // 5. 定位全部独立商品卡片，过滤 TOP1/2/3 无价榜单角标卡，并对未加载主图执行定向滚入补救
  const resolveCards = () => {
    const links = Array.from(document.querySelectorAll("a[href*='item.htm']"));
    const seenCardEls = new Set();
    const entries = [];
    let badgeCardsFiltered = 0;

    for (const link of links) {
      const itemId = extractItemId(link.href || link.getAttribute("href") || "");
      if (!itemId) continue;

      let card = link;
      for (let depth = 0; depth < 6 && card.parentElement; depth++) {
        const parent = card.parentElement;
        const parentItemIds = new Set(
          Array.from(parent.querySelectorAll("a[href*='item.htm']"))
            .map((a) => extractItemId(a.href || a.getAttribute("href") || ""))
            .filter(Boolean)
        );
        if (parentItemIds.size > 1) break;
        card = parent;
      }
      if (seenCardEls.has(card)) continue;
      seenCardEls.add(card);

      const rawText = cleanText(card.innerText || "");
      // 过滤顶部 TOP1/TOP2/TOP3 纯榜单无价格小图模块（防止吞掉主列表真实商品卡片）
      const isBadgeOnly =
        !rawText ||
        /^TOP\s*\d+$/i.test(rawText) ||
        (Boolean(card.querySelector("img[alt*='榜单第']")) && !/[¥￥]\s*\d/.test(rawText));
      if (isBadgeOnly) {
        badgeCardsFiltered++;
        continue;
      }
      entries.push({ itemId, link, card, rawText });
    }
    return { entries, badgeCardsFiltered };
  };

  let { entries: cardEntries, badgeCardsFiltered } = resolveCards();

  // 5.1 图片懒加载定向补救：发现未完成加载的卡片自动滚入视口中央等待图片渲染
  let rescuedImageCount = 0;
  for (const entry of cardEntries) {
    if (rescuedImageCount >= 30) break;
    const imgCheck = inspectCardImage(entry.card);
    if (!imgCheck.url || !imgCheck.loaded) {
      entry.card.scrollIntoView({ block: "center", behavior: "instant" });
      await sleep(220);
      const afterCheck = inspectCardImage(entry.card);
      if (afterCheck.url) rescuedImageCount++;
    }
  }
  if (rescuedImageCount > 0) {
    window.scrollTo(0, 0);
    await sleep(200);
  }

  // 5.2 解析全部商品并执行价格/图片完整性打分去重（完整主货架卡片覆盖残缺卡片）
  const parseAllEntries = (entries) => {
    const itemMap = new Map();
    for (const { itemId, link, card } of entries) {
      const rawText = cleanText(card.innerText || "");
      if (!rawText) continue;

      let title = "";
      const titleCandidates = [
        link.getAttribute("title"),
        ...Array.from(card.querySelectorAll("a[title], [class*='title'], [class*='Title'], img[alt]"))
          .map((el) => el.getAttribute("title") || el.getAttribute("alt") || el.innerText)
      ]
        .map((t) => cleanText(t).replace(/^(?:TOP\s*[123]\s*)+/i, "").trim())
        .filter((t) => t.length >= 6 && !/^¥?\d+(\.\d+)?$/.test(t) && !/人付款|榜单第\d+名/.test(t));

      if (titleCandidates.length > 0) {
        titleCandidates.sort((a, b) => b.length - a.length);
        title = titleCandidates[0];
      } else {
        title = rawText.replace(/^(?:TOP\s*[123]\s*)+/i, "").slice(0, 80);
      }

      const salesMatch = rawText.match(/(\d+(?:\.\d+)?万?\+?人付款|\d+(?:\.\d+)?万?\+?人收货|已售\s*\d+(?:\.\d+)?万?\+?)/);
      const salesText = salesMatch ? salesMatch[1] : "";

      const { displayPrice, rawPriceText, domMatched } = extractVerifiedPrice(card, rawText);

      // 实测划线原价节点（无渲染则返回 null，绝不编造）
      let rawOriginPrice = null;
      for (const el of card.querySelectorAll("s, del, span, div")) {
        const cs = getComputedStyle(el);
        if ((cs.textDecorationLine || "").includes("line-through")) {
          const p = parsePriceNumber(el.innerText);
          if (p !== null && (displayPrice === null || p >= displayPrice)) {
            rawOriginPrice = p;
            break;
          }
        }
      }

      // 淘金币抵扣
      let coinDiscount = 0;
      const coinMatch = rawText.match(/淘金币[^\d¥￥]{0,12}(?:抵扣?|减|省|已抵)?\s*[¥￥]?\s*(\d+(?:\.\d{1,2})?)/);
      if (coinMatch) {
        coinDiscount = round2(parseFloat(coinMatch[1]));
      }

      const redPacketDiscount = redPacketInfo.amount > 0 ? redPacketInfo.amount : 0;

      // 首单/新客礼金识别：先匹配明示文案，再通过店内固定 2% 淘金币基准核验列表页隐藏已扣减的首单礼金
      let firstOrderDiscount = 0;
      let firstOrderInferred = false;
      const firstOrderParts = [];
      const directDropMatch = rawText.match(/(?:首单|新客)[^¥￥\n]{0,24}(?:直降|立减|礼金|减)\s*[¥￥]?\s*(\d+(?:\.\d{1,2})?)\s*元?/);
      if (directDropMatch) {
        firstOrderDiscount = round2(parseFloat(directDropMatch[1]));
        firstOrderParts.push(`首单直降¥${firstOrderDiscount}`);
      }
      const firstOrderMatches = rawText.match(/(?:¥?\d+(?:\.\d+)?元?)?首单(?:礼金|价直降\s*¥?\d+(?:\.\d+)?|立减\s*¥?\d+(?:\.\d+)?|优惠|价)|(?:店铺)?新客(?:立减|补贴|减)\s*¥?\d+(?:\.\d+)?/g);
      if (firstOrderMatches) {
        for (const m of firstOrderMatches) {
          if (m === "首单价" && firstOrderDiscount > 0) continue;
          firstOrderParts.push(m);
        }
      }

      // 若列表页未明示“首单直降X元”，但淘金币抵扣（固定2%）反推优惠前整数标价高于(展示价+淘金币+红包)恰为整数礼金(1~15元且占比<=22%)
      if (firstOrderDiscount === 0 && displayPrice !== null && coinDiscount > 0) {
        const inferredBase = round2(coinDiscount / 0.02);
        const noCoinWithRp = round2(displayPrice + coinDiscount + redPacketDiscount);
        const gap = round2(inferredBase - noCoinWithRp);
        if (
          inferredBase >= 15 &&
          Math.abs(inferredBase - Math.round(inferredBase)) < 0.02 &&
          gap >= 1 &&
          gap <= 15 &&
          Math.abs(gap - Math.round(gap)) < 0.02 &&
          gap / inferredBase <= 0.22
        ) {
          firstOrderDiscount = Math.round(gap);
          firstOrderInferred = true;
          firstOrderParts.push(`首单礼金¥${firstOrderDiscount}`);
        }
      }

      const firstOrderPromo = Array.from(new Set(firstOrderParts)).join("；");

      // 榜单荣誉单独拆出（不混入商品促销活动）
      const rankRegex = /(?:88VIP甄选回购榜(?:第\d+名)?|(?:[^\s]{0,8})?(?:回购榜|好评榜|热销榜|畅销榜|人气榜)[·・]?第?\d*名?)/g;
      const rankMatches = rawText.match(rankRegex);
      const rankBadge = rankMatches ? Array.from(new Set(rankMatches.map((s) => cleanText(s)))).join("、") : "";

      // 商品卡真实具体活动提取（保留具体力度）
      const promoRegex = /(?:官方立减\s*(?:\d+(?:\.\d+)?%|[¥￥]?\d+(?:\.\d+)?元?)|官方立减|跨店满\d+减\d+|(?:店铺券|品类券|领券|券后|券)?满\d+元?减\d+元?|(?:满)?\d+件\d+(?:\.\d+)?折|第[二2]件半价|限时秒杀|限时特惠|单件直降\s*[¥￥]?\d+(?:\.\d+)?元?|直降\s*[¥￥]?\d+(?:\.\d+)?元?|平台加补后|补贴后|百亿补贴|聚划算|88VIP\s*9\.?5折|会员专享价|品牌新客补贴)/g;
      const promoMatches = rawText.match(promoRegex);
      const platformParts = promoMatches ? Array.from(new Set(promoMatches.map((s) => cleanText(s)))) : [];
      const platformPromo = platformParts.join("、");

      const cardActivities = Array.from(
        new Set([
          ...platformParts,
          ...(firstOrderDiscount > 0 ? [`首单礼金¥${firstOrderDiscount}`] : firstOrderPromo ? firstOrderPromo.split("；").filter(Boolean) : [])
        ])
      );

      let activityTag = "纯日常无活动";
      if (/官方立减|跨店满/.test(platformPromo)) {
        activityTag = "官方立减/跨店";
      } else if (/平台加补后|补贴后|百亿补贴|聚划算|限时秒杀|限时特惠/.test(platformPromo)) {
        activityTag = "平台补贴/加补";
      } else if (/满\d+元?减\d+|\d+件\d+(?:\.\d+)?折|半价|直降|88VIP|会员专享/.test(platformPromo)) {
        activityTag = "店铺满减/多件折";
      } else if (/品牌新客补贴/.test(platformPromo) || firstOrderDiscount > 0 || firstOrderPromo) {
        activityTag = "品牌新客/首单";
      }

      const imgInfo = inspectCardImage(card);
      const imageUrl = imgInfo.url;
      if (displayPrice === null && !imageUrl) continue;

      // 多口径价格（默认不排除首单礼金；单独提供 beforeFirstOrderPrice 供切换对比）
      const noCoinPrice = displayPrice !== null ? round2(displayPrice + coinDiscount) : null;
      // 含首单活动价（仅还原淘金币与限时无门槛红包，保留首单礼金）
      const activityPrice = displayPrice !== null ? round2(displayPrice + coinDiscount + redPacketDiscount) : null;
      // 排除首单标价（把首单礼金也加回后的优惠前日常标价，供单独选择查看）
      const beforeFirstOrderPrice = displayPrice !== null
        ? round2(displayPrice + coinDiscount + redPacketDiscount + firstOrderDiscount)
        : null;

      // 判断 PC 列表页是否已直接展示折后价；仅在有明确折扣活动但未直显折后价时推算折后参考价
      const priceDeductedOnList = /(券后|折后|补贴后|平台加补后|到手价|预估到手|立减后|已减|优惠后)/.test(rawText);
      let needsPromoCalc = false;
      let estimatedPromoPrice = null;
      let promoCalcNote = "";
      let priceSource = "列表实测";

      if (activityPrice !== null && !priceDeductedOnList && platformPromo) {
        const calcBase = activityPrice;
        let est = calcBase;
        const notes = [];

        const pctM = platformPromo.match(/官方立减\s*(\d+(?:\.\d+)?)%/);
        const yuanM = !pctM && platformPromo.match(/(?:官方立减|单件直降|直降)\s*[¥￥]?(\d+(?:\.\d+)?)元?/);
        const multiM = platformPromo.match(/(?:满)?(\d+)件(\d+(?:\.\d+)?)折/);
        const fullM = platformPromo.match(/(?:跨店|店铺券|品类券|领券|券)?满(\d+)元?减(\d+)元?/);
        const vipM = platformPromo.match(/88VIP\s*9\.?5折/i);

        if (pctM) {
          const pct = parseFloat(pctM[1]);
          if (pct > 0 && pct < 80) {
            est = round2(est * (1 - pct / 100));
            notes.push(`官方立减${pct}%`);
            needsPromoCalc = true;
          }
        } else if (yuanM) {
          const amt = parseFloat(yuanM[1]);
          if (amt > 0 && amt < est) {
            est = round2(est - amt);
            notes.push(`立减¥${amt}`);
            needsPromoCalc = true;
          }
        }
        if (fullM) {
          const th = parseFloat(fullM[1]), cut = parseFloat(fullM[2]);
          if (th > 0 && cut > 0 && cut < th) {
            if (est >= th) {
              est = round2(est - cut);
              notes.push(`满${th}减${cut}`);
            } else {
              notes.push(`满${th}减${cut}(需凑单)`);
            }
            needsPromoCalc = true;
          }
        }
        if (multiM) {
          const cnt = parseInt(multiM[1], 10), zhe = parseFloat(multiM[2]);
          if (cnt >= 2 && zhe > 0 && zhe < 10) {
            const perUnit = round2(est * (zhe / 10));
            notes.push(`满${cnt}件${zhe}折(折合单件约¥${perUnit})`);
            if (est === calcBase) est = perUnit;
            needsPromoCalc = true;
          }
        }
        if (vipM) {
          est = round2(est * 0.95);
          notes.push("88VIP 95折");
          needsPromoCalc = true;
        }
        if (needsPromoCalc) {
          estimatedPromoPrice = est < calcBase ? est : null;
          promoCalcNote = estimatedPromoPrice !== null
            ? `原¥${calcBase} 按「${notes.join("+")}」推算约 ¥${estimatedPromoPrice}`
            : `含「${notes.join("+")}」，需进详情/结算页核实折后价`;
          priceSource = "规则推算";
        }
      }

      const qualityScore =
        (displayPrice !== null ? 100 : 0) +
        (domMatched ? 25 : 0) +
        (imageUrl ? 20 : 0) +
        (imgInfo.loaded ? 10 : 0) +
        (salesText ? 10 : 0) +
        Math.min(20, title.length);

      const prev = itemMap.get(itemId);
      if (!prev || qualityScore > prev._qualityScore) {
        itemMap.set(itemId, {
          itemId,
          imageUrl,
          imageLoaded: imgInfo.loaded,
          title,
          salesText,
          rawPriceText,
          priceDomMatched: domMatched,
          displayPrice,
          coinDiscount,
          redPacketDiscount,
          firstOrderDiscount,
          firstOrderInferred,
          noCoinPrice,
          netPrice: noCoinPrice,
          activityPrice,
          beforeFirstOrderPrice,
          originPrice: rawOriginPrice,
          activityTag,
          rankBadge,
          cardActivities,
          priceDeductedOnList,
          needsPromoCalc,
          estimatedPromoPrice,
          promoCalcNote,
          priceSource,
          firstOrderPromo,
          platformPromo,
          _qualityScore: qualityScore
        });
      }
    }
    return itemMap;
  };

  let itemMap = parseAllEntries(cardEntries);
  const coreIds = CORE_WATCH_IDS.length ? CORE_WATCH_IDS.map(String) : Array.from(itemMap.keys()).slice(0, 5);
  const coreIdsSource = CORE_WATCH_IDS.length ? "watchlist" : "auto-top5";

  // 5.3 核心 SKU 价格二次稳定性核验：若核心款全部未触发首单礼金（疑似异步接口慢半拍），等待 1.5s 重采核验一次
  const coreInitial = coreIds.map((id) => itemMap.get(id)).filter(Boolean);
  if (coreInitial.length >= 2 && coreInitial.every((x) => x.coinDiscount > 0 && x.firstOrderDiscount === 0)) {
    await sleep(1500);
    const retryResolved = resolveCards();
    cardEntries = retryResolved.entries;
    badgeCardsFiltered = Math.max(badgeCardsFiltered, retryResolved.badgeCardsFiltered);
    itemMap = parseAllEntries(cardEntries);
  }

  const items = Array.from(itemMap.values()).map(({ _qualityScore, ...rest }) => rest);
  const validImageCount = items.filter((x) => Boolean(x.imageUrl)).length;
  const loadedImageDomCount = items.filter((x) => Boolean(x.imageLoaded)).length;
  const missingImageCount = items.length - validImageCount;
  const validPriceCount = items.filter((x) => typeof x.displayPrice === "number" && x.displayPrice > 0).length;
  const missingPriceCount = items.length - validPriceCount;
  const priceDomMatchedCount = items.filter((x) => Boolean(x.priceDomMatched)).length;
  const firstOrderCount = items.filter((x) => x.firstOrderDiscount > 0 || /品牌新客/.test(x.platformPromo)).length;

  const coreSkuCheck = coreIds.map((id) => {
    const it = itemMap.get(id);
    if (!it) return { itemId: id, found: false };
    return {
      itemId: id,
      found: true,
      rawPriceText: it.rawPriceText,
      displayPrice: it.displayPrice,
      firstOrderDiscount: it.firstOrderDiscount,
      coinDiscount: it.coinDiscount,
      activityPrice: it.activityPrice,
      beforeFirstOrderPrice: it.beforeFirstOrderPrice,
      hasImage: Boolean(it.imageUrl),
      imageLoaded: Boolean(it.imageLoaded)
    };
  });

  // 6. 汇总页面检测到的活动信号（含精确起止时间提取，绝不编造页面未写明的时间）
  const pad2 = (n) => String(n).padStart(2, "0");
  const fmtDate = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  const fmtDateTime = (d) => `${fmtDate(d)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  const resolveYMD = (mo, da, ref) => {
    const m = Number(mo), d = Number(da);
    if (m < 1 || m > 12 || d < 1 || d > 31) return "";
    const y = (ref.getMonth() + 1 >= 11 && m <= 2) ? ref.getFullYear() + 1 : ref.getFullYear();
    return `${y}-${pad2(m)}-${pad2(d)}`;
  };
  const normClock = (hh, mm, isEvening) => {
    let h = Number(hh);
    const m = Number(mm || 0);
    if (isEvening && h >= 1 && h <= 11) h += 12;
    if (h === 24 && m === 0) return "23:59";
    if (h < 0 || h > 23 || m < 0 || m > 59) return "";
    return `${pad2(h)}:${pad2(m)}`;
  };
  const extractActivityTime = (line) => {
    const s = String(line || "");
    const now = new Date();
    // 1) 完整起止日期+时刻：12月4日20:00-12月6日23:59 / 12月4日 20:00-23:59 / 12.4 晚8点至12.6 24点
    let m = s.match(/(\d{1,2})[月./](\d{1,2})日?\s*(早|上午|中午|下午|晚上|晚)?\s*(\d{1,2})(?::(\d{2})|[点时](\d{2})?分?)\s*[-~至到]\s*(?:(\d{1,2})[月./](\d{1,2})日?\s*)?(早|上午|中午|下午|晚上|晚)?\s*(\d{1,2})(?::(\d{2})|[点时](\d{2})?分?)/);
    if (m) {
      const sd = resolveYMD(m[1], m[2], now);
      const ed = m[7] && m[8] ? resolveYMD(m[7], m[8], now) : sd;
      const st = normClock(m[4], m[5] || m[6], /下午|晚/.test(m[3] || ""));
      const et = normClock(m[10], m[11] || m[12], /下午|晚/.test(m[9] || ""));
      if (sd && st && ed && et) return { startTime: `${sd} ${st}`, endTime: `${ed} ${et}`, timeText: m[0], timeConfirmed: true };
    }
    // 2) 单日期+时刻：12月4日20:00开抢 / 12.4 晚8点开始 / 12月6日23:59结束
    m = s.match(/(\d{1,2})[月./](\d{1,2})日?\s*(早|上午|中午|下午|晚上|晚)?\s*(\d{1,2})(?::(\d{2})|[点时](\d{2})?分?)(开抢|开启|开始|开卖|截至|截止|结束)?/);
    if (m) {
      const d = resolveYMD(m[1], m[2], now);
      const t = normClock(m[4], m[5] || m[6], /下午|晚/.test(m[3] || ""));
      if (d && t) {
        const isEnd = /截至|截止|结束/.test(m[7] || "");
        return { startTime: isEnd ? "" : `${d} ${t}`, endTime: isEnd ? `${d} ${t}` : "", timeText: m[0], timeConfirmed: true };
      }
    }
    // 3a) 今晚/明晚/今天/明天 + 起止时刻：明晚8点-12点 / 今晚20:00至23:59
    m = s.match(/(今晚|今天|今日|明晚|明天|明日)\s*(\d{1,2})(?::(\d{2})|[点时](\d{2})?分?)\s*[-~至到]\s*(早|上午|中午|下午|晚上|晚)?\s*(\d{1,2})(?::(\d{2})|[点时](\d{2})?分?)/);
    if (m) {
      const target = new Date(now.getTime() + (/明/.test(m[1]) ? 86400000 : 0));
      const isEve = /晚/.test(m[1]);
      const st = normClock(m[2], m[3] || m[4], isEve);
      const et = normClock(m[6], m[7] || m[8], isEve || /下午|晚/.test(m[5] || ""));
      if (st && et) {
        const dStr = fmtDate(target);
        return { startTime: `${dStr} ${st}`, endTime: `${dStr} ${et}`, timeText: m[0], timeConfirmed: true };
      }
    }
    // 3b) 今晚/明晚/今天/明天 + 单时刻：明晚8点 / 今晚20:00开抢 / 今日23:59结束
    m = s.match(/(今晚|今天|今日|明晚|明天|明日)\s*(\d{1,2})(?::(\d{2})|[点时](\d{2})?分?)(开抢|开启|开始|开卖|截至|截止|结束)?/);
    if (m) {
      const target = new Date(now.getTime() + (/明/.test(m[1]) ? 86400000 : 0));
      const t = normClock(m[2], m[3] || m[4], /晚/.test(m[1]));
      if (t) {
        const isEnd = /截至|截止|结束/.test(m[5] || "");
        const dt = `${fmtDate(target)} ${t}`;
        return { startTime: isEnd ? "" : dt, endTime: isEnd ? dt : "", timeText: m[0], timeConfirmed: true };
      }
    }
    // 4) 倒计时：距开始/距结束还剩 X天Y小时 / 还剩 Y小时Z分
    m = s.match(/(距开始|距离开始|距开抢|距结束|距离结束|还剩)\s*(?:(\d+)\s*天)?\s*(?:(\d+)\s*(?:小时|时))?\s*(?:(\d+)\s*分)?/);
    if (m && (m[2] || m[3] || m[4])) {
      const ms = (Number(m[2] || 0) * 86400 + Number(m[3] || 0) * 3600 + Number(m[4] || 0) * 60) * 1000;
      if (ms > 0) {
        const dt = fmtDateTime(new Date(now.getTime() + ms));
        const isStart = /开始|开抢/.test(m[1]);
        return { startTime: isStart ? dt : "", endTime: isStart ? "" : dt, timeText: m[0], timeConfirmed: true };
      }
    }
    // 5) 仅日期范围：12月8日-12月12日（无具体时分，timeConfirmed 记 false）
    m = s.match(/(\d{1,2})[月./](\d{1,2})日?\s*[-~至到]\s*(?:(\d{1,2})[月./])?(\d{1,2})日?/);
    if (m) {
      return { startTime: "", endTime: "", timeText: m[0], timeConfirmed: false };
    }
    return { startTime: "", endTime: "", timeText: "", timeConfirmed: false };
  };

  const detectedActivities = [];
  const seenAct = new Set();
  const pushAct = (act) => {
    const key = `${act.name}|${act.rawText}`;
    if (seenAct.has(key)) return;
    seenAct.add(key);
    detectedActivities.push(act);
  };

  const nowDateTimeStr = fmtDateTime(new Date());
  for (const line of dedupedPromoLines) {
    if (/天降红包|限时红包|您还需要消费/.test(line)) continue;
    let name = "";
    let level = "日常活动";
    if (/双12|双十二/.test(line)) { name = "双12"; level = "A级活动"; }
    else if (/双旦|礼遇季/.test(line)) { name = "双旦礼遇季"; level = "A级活动"; }
    else if (/双11|双十一/.test(line)) { name = "双11 全球狂欢季"; level = "S级大促"; }
    else if (/年货节/.test(line)) { name = "年货节"; level = "A级活动"; }
    else if (/三八|38|焕新/.test(line)) { name = "三八焕新节"; level = "A级活动"; }
    else if (/618/.test(line)) { name = "618 年中大促"; level = "S级大促"; }
    else if (/品类加补|.{0,6}加补/.test(line)) { name = "平台/品类加补"; level = "日常活动"; }
    else if (/官方立减/.test(line)) { name = "官方立减"; level = "日常活动"; }
    else if (/跨店满\d+减\d+/.test(line)) { name = "跨店满减活动"; level = "A级活动"; }
    if (name) {
      const tm = extractActivityTime(line);
      if (tm.endTime && tm.endTime < nowDateTimeStr) continue;
      const isUpcoming = tm.startTime
        ? tm.startTime > nowDateTimeStr
        : /明晚|明天|即将|预售|预告|开抢|开启|开卖/.test(line);
      pushAct({
        name,
        level,
        status: isUpcoming ? "upcoming" : "ongoing",
        rules: line,
        rawText: line,
        ...tm
      });
    }
  }

  const officialCount = items.filter((x) => /官方立减/.test(x.platformPromo)).length;
  const subsidyCount = items.filter((x) => /平台加补后|补贴后|百亿补贴/.test(x.platformPromo)).length;
  if (items.length > 0 && officialCount >= Math.max(5, Math.floor(items.length * 0.15))) {
    pushAct({
      name: "天猫官方立减",
      level: "日常活动",
      status: "ongoing",
      rules: `页面实测 ${officialCount}/${items.length} 款商品标注「官方立减」`,
      rawText: `items_official_discount:${officialCount}/${items.length}`
    });
  }
  if (items.length > 0 && subsidyCount >= Math.max(5, Math.floor(items.length * 0.15))) {
    pushAct({
      name: "平台补贴/品类加补",
      level: "日常活动",
      status: "ongoing",
      rules: `页面实测 ${subsidyCount}/${items.length} 款商品标注「补贴后/平台加补」`,
      rawText: `items_platform_subsidy:${subsidyCount}/${items.length}`
    });
  }

  return {
    status: items.length > 0 ? "OK" : "EMPTY",
    reason: items.length > 0 ? "" : "未在当前页面解析到商品卡片，请检查页面结构或登录状态",
    capturedAt: new Date().toISOString(),
    url: location.href,
    title: document.title,
    store: detectStoreName(),
    redPacketInfo,
    promos: categorizePromos(dedupedPromoLines),
    promoRawLines: dedupedPromoLines.slice(0, 30),
    detectedActivities,
    items,
    verification: {
      totalItems: items.length,
      validImageCount,
      loadedImageDomCount,
      missingImageCount,
      rescuedImageCount,
      validPriceCount,
      missingPriceCount,
      priceDomMatchedCount,
      badgeCardsFiltered,
      firstOrderCount,
      coreSkuCheck,
      coreIdsSource,
      needsPromoCalcCount: items.filter((x) => Boolean(x.needsPromoCalc)).length,
      coreNeedsVerifyIds: coreIds.filter((id) => Boolean(itemMap.get(id)?.needsPromoCalc)).slice(0, 5)
    },
    stats: {
      totalItems: items.length,
      missingImageCount,
      officialDiscountCount: officialCount,
      platformSubsidyCount: subsidyCount,
      firstOrderCount
    }
  };
}
