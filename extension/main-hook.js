/**
 * 运行在页面 MAIN 世界：
 * 纯被动只读拦截页面自身发起的 fetch / XHR 商品列表响应，绝不主动构造额外请求。
 */
(() => {
  if (window.__TB_PRICE_RADAR_HOOKED__) return;
  window.__TB_PRICE_RADAR_HOOKED__ = true;

  const MSG_TYPE = "TB_PRICE_RADAR_API_DATA";

  const toNum = (v) => {
    if (v === null || v === undefined || v === "") return null;
    const m = String(v).replace(/,/g, "").match(/\d+(\.\d+)?/);
    return m ? Number(Number(m[0]).toFixed(2)) : null;
  };

  /**
   * 递归扫描 JSON 中的商品数组（兼容多种淘宝/天猫店铺列表接口结构）
   */
  function extractItemsFromJson(root) {
    const found = [];
    const seen = new Set();
    const stack = [root];
    let steps = 0;

    while (stack.length > 0 && steps < 4000) {
      steps += 1;
      const cur = stack.pop();
      if (!cur || typeof cur !== "object") continue;

      if (Array.isArray(cur)) {
        for (let i = 0; i < cur.length; i++) {
          stack.push(cur[i]);
        }
        continue;
      }

      // 判断是否为商品卡片对象
      const rawId = cur.itemId || cur.nid || cur.item_id || cur.id;
      const title = cur.title || cur.itemTitle || cur.rawTitle;
      const hasPrice =
        cur.price !== undefined ||
        cur.viewPrice !== undefined ||
        cur.discountPrice !== undefined ||
        cur.actPrice !== undefined ||
        cur.finalPrice !== undefined ||
        cur.priceShow !== undefined;

      if (rawId && /^\d{8,16}$/.test(String(rawId)) && title && hasPrice) {
        const itemId = String(rawId);
        if (!seen.has(itemId)) {
          seen.add(itemId);
          const finalPrice =
            toNum(cur.finalPrice) ??
            toNum(cur.discountPrice) ??
            toNum(cur.actPrice) ??
            toNum(cur.priceShow?.price) ??
            toNum(cur.price) ??
            toNum(cur.viewPrice);
          const apiOriginPrice =
            toNum(cur.reservePrice) ??
            toNum(cur.origPrice) ??
            toNum(cur.originalPrice) ??
            toNum(cur.linePrice) ??
            toNum(cur.priceShow?.linePrice) ??
            null;
          const rawPrice = apiOriginPrice ?? toNum(cur.price) ?? finalPrice;

          let sales = 0;
          const salesStr = String(cur.realSales || cur.viewSales || cur.saleCount || cur.sold || "");
          const sm = salesStr.match(/(\d+(?:\.\d+)?)(万)?/);
          if (sm) {
            sales = Math.round(Number(sm[1]) * (sm[2] ? 10000 : 1));
          }

          const tags = [];
          if (Array.isArray(cur.icons)) {
            for (const ic of cur.icons) {
              const t = ic?.text || ic?.title || ic?.name;
              if (t) tags.push(String(t));
            }
          }
          if (cur.umpText) tags.push(String(cur.umpText));

          found.push({
            itemId,
            title: String(title).replace(/<[^>]+>/g, "").trim(),
            apiPrice: finalPrice,
            apiOriginPrice,
            rawPrice,
            salesCount: sales,
            picUrl: cur.picUrl || cur.pic_path || cur.img || "",
            activitySummary: [...new Set(tags)].join(" | "),
          });
        }
      }

      for (const k of Object.keys(cur)) {
        const v = cur[k];
        if (v && typeof v === "object") stack.push(v);
      }
    }
    return found;
  }

  function handleResponseText(url, text) {
    if (!text || text.length < 50) return;
    if (!/(taobao|tmall)\.com/i.test(url) && !url.startsWith("/")) return;
    try {
      // 兼容 JSONP: mtopjsonp1({...})
      let jsonStr = text.trim();
      const jsonpMatch = jsonStr.match(/^[a-zA-Z0-9_$]+\(([\s\S]*)\);?$/);
      if (jsonpMatch) jsonStr = jsonpMatch[1];
      if (!jsonStr.startsWith("{") && !jsonStr.startsWith("[")) return;

      const parsed = JSON.parse(jsonStr);
      const items = extractItemsFromJson(parsed);
      if (items.length > 0) {
        window.postMessage({ type: MSG_TYPE, url, items, ts: Date.now() }, "*");
      }
    } catch {
      // 非 JSON 忽略
    }
  }

  // Hook fetch
  const origFetch = window.fetch;
  window.fetch = async function (...args) {
    const res = await origFetch.apply(this, args);
    try {
      const reqUrl = typeof args[0] === "string" ? args[0] : args[0]?.url || "";
      if (/mtop|search|shop|item|list/i.test(reqUrl)) {
        res
          .clone()
          .text()
          .then((txt) => handleResponseText(reqUrl, txt))
          .catch(() => {});
      }
    } catch {
      // 忽略
    }
    return res;
  };

  // Hook XMLHttpRequest
  const OrigXHR = window.XMLHttpRequest;
  function PatchedXHR() {
    const xhr = new OrigXHR();
    let reqUrl = "";
    const origOpen = xhr.open;
    xhr.open = function (method, url, ...rest) {
      reqUrl = String(url || "");
      return origOpen.apply(this, [method, url, ...rest]);
    };
    xhr.addEventListener("load", () => {
      try {
        if (/mtop|search|shop|item|list/i.test(reqUrl) && (xhr.responseType === "" || xhr.responseType === "text")) {
          handleResponseText(reqUrl, xhr.responseText);
        }
      } catch {
        // 忽略
      }
    });
    return xhr;
  }
  PatchedXHR.prototype = OrigXHR.prototype;
  window.XMLHttpRequest = PatchedXHR;
})();
