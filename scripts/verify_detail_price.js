/**
 * 淘宝 / 天猫 PC 端单品详情页 & 结算预览核价脚本（仅在列表页未显示折后价时对核心 SKU 使用）
 * 安全铁律：
 *   1. 遇登录页、淘宝盾、滑块或限流立刻返回 BLOCKED，绝不绕过；
 *   2. 优先只读详情页「优惠明细 / 券后价 / 预计到手价」；
 *   3. 若需进入「立即购买」结算预览页查看真实折后价，严禁点击「提交订单 / 立即付款」；
 *   4. 不污染购物车，核验完成后由调用方立即关闭标签页。
 */
async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const round2 = (n) => Number(Number(n).toFixed(2));
  const cleanText = (s) => String(s || "").replace(/\s+/g, " ").trim();
  const ALLOW_CHECKOUT_PREVIEW = true;

  const detectBlock = () => {
    const href = location.href || "";
    const title = document.title || "";
    const bodyText = (document.body && document.body.innerText) ? document.body.innerText.slice(0, 2000) : "";
    if (/login\.(taobao|tmall)\.com/i.test(href) || /会员登录|扫码登录|密码登录/.test(title)) {
      return { blocked: true, blockType: "LOGIN_REQUIRED", reason: `详情页跳转登录（${href}）` };
    }
    if (/(punish|sec\.taobao\.com|baxia|captcha|verify|x5sec)/i.test(href)) {
      return { blocked: true, blockType: "SHIELD_CHALLENGE", reason: `详情页触发淘宝盾/风控验证（${href}）` };
    }
    if (document.querySelector("#nc_1_n1z, .nc_wrapper, .baxia-dialog, .sufei-dialog, iframe[src*='punish'], iframe[src*='captcha'], iframe[src*='x5sec']")) {
      return { blocked: true, blockType: "SHIELD_CHALLENGE", reason: "详情页出现滑块或人机安全验证弹窗（淘宝盾）" };
    }
    if (/系统繁忙|挤爆了|访问过于频繁|请稍后再试/.test(bodyText) && !/[¥￥]\s*\d/.test(bodyText)) {
      return { blocked: true, blockType: "RATE_LIMITED", reason: "详情页触发限流或系统繁忙" };
    }
    return { blocked: false, blockType: "", reason: "" };
  };

  const b0 = detectBlock();
  if (b0.blocked) return { status: "BLOCKED", ...b0, url: location.href };

  await sleep(1200 + Math.floor(Math.random() * 400));
  const b1 = detectBlock();
  if (b1.blocked) return { status: "BLOCKED", ...b1, url: location.href };

  const itemId = ((location.href || "").match(/[?&]id=(\d{6,16})/) || [])[1] || "";
  const isCheckoutPage = /buy\.(taobao|tmall)\.com/i.test(location.href || "");

  const parsePrice = (s) => {
    const m = String(s || "").match(/[¥￥]?\s*(\d+(?:\.\d{1,2})?)/);
    if (!m) return null;
    const v = parseFloat(m[1]);
    return Number.isFinite(v) && v > 0 && v < 100000 ? round2(v) : null;
  };

  // 如果当前已在结算预览页（buy.taobao.com / buy.tmall.com），只读实付款与优惠明细，绝不点提交订单
  if (isCheckoutPage) {
    const text = cleanText(document.body ? document.body.innerText : "");
    const payMatch = text.match(/(?:实付款|实付金额|应付总额|合计)[：:\s]*[¥￥]?\s*(\d+(?:\.\d{1,2})?)/);
    const promoLines = Array.from(document.querySelectorAll("div, span, p, li"))
      .map((el) => cleanText(el.innerText))
      .filter((t) => t && t.length <= 60 && /(立减|满减|优惠|省|券|补贴|88VIP|淘金币|首单)/.test(t))
      .slice(0, 10);
    const verifiedCheckoutPrice = payMatch ? round2(parseFloat(payMatch[1])) : null;
    return {
      status: verifiedCheckoutPrice ? "OK" : "EMPTY",
      itemId,
      verifiedCheckoutPrice,
      priceSource: "结算预览实测",
      verifiedDetailNote: promoLines.slice(0, 4).join("；") || "结算预览页实付款",
      rawLines: promoLines,
      url: location.href
    };
  }

  // 第一步：优先只读商品详情页「优惠前 / 券后 / 折后 / 预计到手价 / 优惠明细」
  const bodyLines = (document.body ? document.body.innerText : "")
    .split(/\n+/)
    .map((l) => cleanText(l))
    .filter(Boolean);

  const promoHits = bodyLines.filter((l) =>
    l.length <= 80 && /(券后|折后|预计到手|预估到手|到手价|补贴后|立减后|官方立减|跨店满|满\d+减\d+|满\d+件\d+(?:\.\d+)?折|88VIP|首单礼金|单件直降)/.test(l)
  );

  let detailPromoPrice = null;
  let detailMatchedLine = "";
  for (const line of promoHits) {
    const m = line.match(/(?:券后|折后|预计到手|预估到手|到手价|补贴后|立减后|优惠后)[^¥￥\d]{0,10}[¥￥]?\s*(\d+(?:\.\d{1,2})?)/);
    if (m) {
      const p = parsePrice(m[1]);
      if (p !== null) {
        detailPromoPrice = p;
        detailMatchedLine = line;
        break;
      }
    }
  }

  if (detailPromoPrice !== null) {
    return {
      status: "OK",
      itemId,
      verifiedCheckoutPrice: detailPromoPrice,
      priceSource: "详情页实测",
      verifiedDetailNote: detailMatchedLine || promoHits.slice(0, 3).join("；"),
      rawLines: promoHits.slice(0, 8),
      needsCheckoutClick: false,
      url: location.href
    };
  }

  // 第二步：若详情页仍未直接展示折后价，且允许结算预览，定位「立即购买」按钮提示调用方安全点击预览（绝不提交订单）
  let canClickBuyNow = false;
  if (ALLOW_CHECKOUT_PREVIEW) {
    // 若存在未选中的 SKU 选项，先选中第一个可用规格
    const skuGroups = Array.from(document.querySelectorAll("[class*='skuItem'], [class*='SkuItem'], [class*='prop'] ul"));
    for (const g of skuGroups) {
      if (g.querySelector("[class*='selected'], [class*='Selected'], .tb-selected")) continue;
      const firstAvail = Array.from(g.querySelectorAll("div, li, button, a")).find((el) => {
        const cls = String(el.className || "");
        return !/disabled|out-of-stock|soldout/i.test(cls) && cleanText(el.innerText).length > 0 && cleanText(el.innerText).length <= 30;
      });
      if (firstAvail) {
        firstAvail.click();
        await sleep(300);
      }
    }
    const buyBtn = Array.from(document.querySelectorAll("button, a, div")).find((el) => {
      const t = cleanText(el.innerText);
      return /^(立即购买|领券购买)$/.test(t) && el.offsetParent !== null;
    });
    if (buyBtn) {
      canClickBuyNow = true;
      buyBtn.click();
    }
  }

  return {
    status: canClickBuyNow ? "NAVIGATING_CHECKOUT" : "NO_DISCOUNT_FOUND",
    itemId,
    verifiedCheckoutPrice: null,
    priceSource: "",
    verifiedDetailNote: canClickBuyNow
      ? "详情页未直接展示折后价，已点击立即购买进入结算预览页（请等待页面加载后再次执行本脚本读取实付款，严禁提交订单）"
      : promoHits.slice(0, 4).join("；") || "详情页未发现额外折后价",
    rawLines: promoHits.slice(0, 8),
    needsCheckoutClick: canClickBuyNow,
    url: location.href
  };
}
