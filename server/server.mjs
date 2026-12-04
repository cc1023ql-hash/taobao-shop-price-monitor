import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { initDb, upsertShop } from "./db.mjs";
import { evaluateSnapshotHealth } from "./anomaly-guard.mjs";
import { sendAlert } from "./notify.mjs";

const PORT = Number(process.env.PORT || 18900);
const WEB_DIR = path.join(import.meta.dirname, "..", "web");

const db = initDb();

function sendJson(res, status, data) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  });
  res.end(JSON.stringify(data));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > 15 * 1024 * 1024) {
        reject(new Error("Payload too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8");
        resolve(raw ? JSON.parse(raw) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on("error", reject);
  });
}

function getLatestValidSnapshot(shopId) {
  return db
    .prepare(
      `SELECT * FROM snapshots
       WHERE shop_id = ? AND status IN ('VALID', 'RESOLVED_VALID')
       ORDER BY captured_at DESC, id DESC LIMIT 1`
    )
    .get(shopId);
}

function getAvgValidCount(shopId) {
  const row = db
    .prepare(
      `SELECT AVG(item_count) as avg_cnt FROM (
        SELECT item_count FROM snapshots
        WHERE shop_id = ? AND status IN ('VALID', 'RESOLVED_VALID')
        ORDER BY id DESC LIMIT 10
      )`
    )
    .get(shopId);
  return Number(row?.avg_cnt || 0);
}

function matchCategory(title, rulesJson) {
  try {
    const rules = JSON.parse(rulesJson || "[]");
    for (const r of rules) {
      if (!r?.name || !Array.isArray(r.keywords)) continue;
      if (r.keywords.some((kw) => kw && title.includes(kw))) return r.name;
    }
  } catch {
    // 忽略
  }
  return "未分类";
}

/**
 * 处理插件同步上来的快照并执行异常价熔断检测
 */
async function handleSync(payload) {
  const shopId = String(payload.shopId || payload.storeName || "default_shop").trim();
  const shopName = String(payload.storeName || shopId).trim();
  const capturedAt = payload.capturedAt || new Date().toISOString();

  upsertShop(db, {
    shopId,
    shopName,
    storeUrl: payload.url || "",
    platform: /tmall\.com/i.test(payload.url || "") ? "tmall" : "taobao",
  });

  const shopRow = db.prepare("SELECT * FROM shops WHERE shop_id = ?").get(shopId);
  const prevSnap = getLatestValidSnapshot(shopId);
  const prevRecords = prevSnap
    ? db.prepare("SELECT * FROM price_records WHERE snapshot_id = ?").all(prevSnap.id)
    : [];
  const avgValidCount = getAvgValidCount(shopId);

  const health = evaluateSnapshotHealth(payload, prevRecords, avgValidCount);

  const insertSnap = db.prepare(`
    INSERT INTO snapshots (
      shop_id, captured_at, status, block_type, reason,
      health_score, item_count, api_matched_count, dom_conflict_count, diagnostics_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const snapResult = insertSnap.run(
    shopId,
    capturedAt,
    health.status,
    payload.blockType || "",
    health.reason,
    health.healthScore,
    health.diagnostics.itemCount,
    health.diagnostics.apiMatchedCount,
    health.diagnostics.domConflictCount,
    JSON.stringify(health.diagnostics)
  );
  const snapshotId = Number(snapResult.lastInsertRowid);

  const items = Array.isArray(payload.items) ? payload.items : [];

  const upsertItemStmt = db.prepare(`
    INSERT INTO items (item_id, shop_id, title, pic_url, item_url, category, first_seen_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(item_id) DO UPDATE SET
      title = excluded.title,
      pic_url = COALESCE(NULLIF(excluded.pic_url, ''), items.pic_url),
      item_url = COALESCE(NULLIF(excluded.item_url, ''), items.item_url),
      category = CASE WHEN items.category = '未分类' THEN excluded.category ELSE items.category END,
      updated_at = excluded.updated_at
  `);

  const insertPriceStmt = db.prepare(`
    INSERT INTO price_records (
      snapshot_id, shop_id, item_id, captured_at,
      raw_price, final_price, api_price, dom_price,
      display_price, coin_discount, first_order_discount,
      activity_price, before_first_order_price, estimated_promo_price, promo_calc_note,
      grabbed_origin_price, origin_price_source,
      rank_badge, specific_activities_json, activity_window,
      price_diff_flag, price_source, sales_count,
      activity_summary, campaign_start, campaign_end
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const round2 = (n) => Number(Number(n).toFixed(2));
  const campaigns = Array.isArray(payload.detectedActivities) ? payload.detectedActivities : [];

  function fmtCampWin(c) {
    if (!c) return "";
    const st = String(c.startTime || c.start_time || "").slice(0, 16);
    const et = String(c.endTime || c.end_time || "").slice(0, 16);
    if (st && et) return `${st} ~ ${et}`;
    if (st) return `${st} 起`;
    if (et) return `至 ${et}`;
    return c.timeText || c.time_text || "具体时间待确认";
  }

  db.exec("BEGIN;");
  try {
    // 先同步活动日历，方便随后绑定到商品上
    const upsertCamp = db.prepare(`
      INSERT INTO campaigns (shop_id, title, start_time, end_time, time_confirmed, level, rules, source, note, time_text, item_ids_json, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(shop_id, title) DO UPDATE SET
        start_time = COALESCE(NULLIF(excluded.start_time, ''), campaigns.start_time),
        end_time = COALESCE(NULLIF(excluded.end_time, ''), campaigns.end_time),
        time_confirmed = MAX(campaigns.time_confirmed, excluded.time_confirmed),
        level = COALESCE(NULLIF(excluded.level, ''), campaigns.level),
        rules = COALESCE(NULLIF(excluded.rules, ''), campaigns.rules),
        source = CASE WHEN campaigns.source = '手动登记' THEN campaigns.source ELSE excluded.source END,
        time_text = COALESCE(NULLIF(excluded.time_text, ''), campaigns.time_text),
        item_ids_json = excluded.item_ids_json,
        updated_at = excluded.updated_at
    `);
    for (const c of campaigns) {
      const title = c?.title || c?.name;
      if (!title) continue;
      upsertCamp.run(
        shopId,
        String(title),
        String(c.startTime || ""),
        String(c.endTime || ""),
        c.startTime && c.endTime ? 1 : 0,
        String(c.level || "日常活动"),
        String(c.rules || ""),
        String(c.source || "页面自动检测"),
        String(c.note || ""),
        String(c.timeText || ""),
        JSON.stringify(c.itemIds || []),
        capturedAt
      );
    }

    const shopCamps = db.prepare("SELECT * FROM campaigns WHERE shop_id = ?").all(shopId);

    for (const item of items) {
      if (!item.itemId) continue;
      const itemId = String(item.itemId);
      const title = String(item.title || `商品 ${itemId}`);
      const category = matchCategory(title, shopRow?.category_rules);
      upsertItemStmt.run(
        itemId,
        shopId,
        title,
        item.picUrl || "",
        item.itemUrl || `https://item.taobao.com/item.htm?id=${itemId}`,
        category,
        capturedAt,
        capturedAt
      );

      const apiP = Number.isFinite(Number(item.apiPrice)) ? round2(item.apiPrice) : null;
      const domP = Number.isFinite(Number(item.domPrice)) ? round2(item.domPrice) : null;
      const displayP = Number.isFinite(Number(item.displayPrice)) ? round2(item.displayPrice) : Number.isFinite(Number(item.finalPrice)) ? round2(item.finalPrice) : domP ?? apiP;
      const coinD = Number.isFinite(Number(item.coinDiscount)) ? round2(item.coinDiscount) : 0;
      const foD = Number.isFinite(Number(item.firstOrderDiscount)) ? round2(item.firstOrderDiscount) : 0;
      const actP = Number.isFinite(Number(item.activityPrice)) ? round2(item.activityPrice) : displayP !== null ? round2(displayP + coinD) : null;
      const beforeFoP = Number.isFinite(Number(item.beforeFirstOrderPrice)) ? round2(item.beforeFirstOrderPrice) : actP !== null ? round2(actP + foD) : null;
      const estPromoP = Number.isFinite(Number(item.estimatedPromoPrice)) ? round2(item.estimatedPromoPrice) : null;
      const finalP = displayP;
      const rawOrigCandidate = Number.isFinite(Number(item.grabbedOriginPrice)) ? round2(item.grabbedOriginPrice) : null;
      const grabbedOrigP =
        rawOrigCandidate !== null && rawOrigCandidate > 0 && rawOrigCandidate < 100000 && (finalP === null || (rawOrigCandidate >= finalP && rawOrigCandidate <= finalP * 10))
          ? rawOrigCandidate
          : null;
      const origSource = grabbedOrigP !== null ? String(item.originPriceSource || "页面/接口原价") : "";
      const rawP = Number.isFinite(Number(item.rawPrice)) ? round2(item.rawPrice) : grabbedOrigP ?? beforeFoP ?? finalP;
      const diffFlag =
        apiP !== null && domP !== null && Math.abs(apiP - domP) > 0.5 && Math.abs(apiP - domP) / Math.max(apiP, domP, 1) > 0.03
          ? 1
          : 0;

      const cardActs = Array.isArray(item.specificActivities)
        ? item.specificActivities.filter(Boolean)
        : String(item.activitySummary || "").split(/[；|]/).map((s) => s.trim()).filter((s) => s && s !== "无活动日常款");

      const matchedCamps = [];
      for (const c of shopCamps) {
        let ids = [];
        try { ids = JSON.parse(c.item_ids_json || "[]"); } catch {}
        const hitById = ids.includes(itemId);
        const hitByText = cardActs.some((a) => a.includes(c.title) || (c.title === "官方立减" && /官方立减/.test(a)) || (c.title.includes("加补") && /加补|补贴/.test(a)));
        const isStoreWide = /双12|双11|年货节|618|三八|大促/.test(c.title) || c.level === "S级大促" || c.level === "A级活动";
        if (hitById || hitByText || isStoreWide) {
          matchedCamps.push(c);
        }
      }
      const actWindow = matchedCamps.map((c) => `${c.title}（${fmtCampWin(c)}）`).join("；");
      const mergedActs = [...new Set([...cardActs, ...matchedCamps.map((c) => `${c.title}｜${fmtCampWin(c)}`)])];
      const actSummary = mergedActs.length ? mergedActs.join("；") : "无活动日常款";

      insertPriceStmt.run(
        snapshotId,
        shopId,
        itemId,
        capturedAt,
        rawP,
        finalP,
        apiP,
        domP,
        displayP,
        coinD,
        foD,
        actP,
        beforeFoP,
        estPromoP,
        String(item.promoCalcNote || ""),
        grabbedOrigP,
        origSource,
        String(item.rankBadge || ""),
        JSON.stringify(mergedActs),
        actWindow,
        diffFlag,
        item.priceSource || (apiP !== null && domP !== null ? "API_DOM_VERIFIED" : apiP !== null ? "API_ONLY" : "DOM_ONLY"),
        Number(item.salesCount || 0),
        actSummary,
        String(item.campaignStart || matchedCamps[0]?.start_time || ""),
        String(item.campaignEnd || matchedCamps[0]?.end_time || "")
      );
    }

    if (health.status === "BLOCKED") {
      db.prepare("UPDATE shops SET last_blocked_at = ? WHERE shop_id = ?").run(capturedAt, shopId);
    }
    db.exec("COMMIT;");
  } catch (err) {
    db.exec("ROLLBACK;");
    throw err;
  }

  // 触发通知逻辑
  if (health.status === "BLOCKED") {
    await sendAlert({
      title: `${shopName} 触发风控/登录拦截，已静默停手`,
      lines: [`原因：${health.reason}`, `时间：${capturedAt}`],
    });
  } else if (health.status === "SUSPECT_PRICE") {
    await sendAlert({
      title: `${shopName} 触发异常价熔断（已隔离，未污染主库）`,
      lines: [`健康分：${health.healthScore}/100`, `原因：${health.reason}`, `请前往本地看板「异常快照审查台」核实`],
    });
  }

  return {
    ok: true,
    snapshotId,
    shopId,
    shopName,
    status: health.status,
    healthScore: health.healthScore,
    reason: health.reason,
    diagnostics: health.diagnostics,
  };
}

function buildDashboardData(shopIdParam) {
  const shops = db.prepare("SELECT * FROM shops ORDER BY updated_at DESC").all();
  const activeShop = shopIdParam ? shops.find((s) => s.shop_id === shopIdParam) || shops[0] : shops[0];
  if (!activeShop) {
    return { shops: [], activeShop: null, latestValid: null, items: [], suspectSnapshots: [], campaigns: [] };
  }

  const shopId = activeShop.shop_id;
  const validSnaps = db
    .prepare(
      `SELECT * FROM snapshots WHERE shop_id = ? AND status IN ('VALID', 'RESOLVED_VALID')
       ORDER BY captured_at DESC, id DESC LIMIT 2`
    )
    .all(shopId);

  const latestValid = validSnaps[0] || null;
  const prevValid = validSnaps[1] || null;

  let items = [];
  if (latestValid) {
    const currRows = db
      .prepare(
        `SELECT pr.*, it.title, it.pic_url, it.item_url, it.category, it.is_watchlist, it.origin_price, it.note
         FROM price_records pr
         JOIN items it ON pr.item_id = it.item_id
         WHERE pr.snapshot_id = ?
         ORDER BY it.is_watchlist DESC, pr.sales_count DESC`
      )
      .all(latestValid.id);

    const prevMap = new Map();
    if (prevValid) {
      const prevRows = db
        .prepare("SELECT item_id, final_price, display_price, activity_price, before_first_order_price FROM price_records WHERE snapshot_id = ?")
        .all(prevValid.id);
      for (const r of prevRows) prevMap.set(r.item_id, r);
    }

    // 计算近 30 天最低价
    const cutoff30 = new Date(Date.now() - 30 * 86400 * 1000).toISOString();
    const minRows = db
      .prepare(
        `SELECT pr.item_id, MIN(pr.final_price) as min_30d
         FROM price_records pr
         JOIN snapshots s ON pr.snapshot_id = s.id
         WHERE pr.shop_id = ? AND s.status IN ('VALID', 'RESOLVED_VALID') AND pr.captured_at >= ? AND pr.final_price > 0
         GROUP BY pr.item_id`
      )
      .all(shopId, cutoff30);
    const minMap = new Map(minRows.map((r) => [r.item_id, r.min_30d]));

    items = currRows.map((r) => {
      const prev = prevMap.get(r.item_id) || null;
      const prevPrice = prev ? prev.final_price : null;
      const diff = prevPrice !== null && r.final_price !== null ? Number((r.final_price - prevPrice).toFixed(2)) : 0;
      const diffPct = prevPrice && diff !== 0 ? Number(((diff / prevPrice) * 100).toFixed(2)) : 0;
      const min30d = minMap.get(r.item_id) ?? r.final_price;
      const is30dLow = r.final_price !== null && min30d !== null && r.final_price <= min30d;
      let specificActivities = [];
      try { specificActivities = JSON.parse(r.specific_activities_json || "[]"); } catch {}
      return {
        ...r,
        display_price: r.display_price ?? r.final_price,
        coin_discount: Number(r.coin_discount || 0),
        first_order_discount: Number(r.first_order_discount || 0),
        activity_price: r.activity_price ?? (r.final_price !== null ? Number((r.final_price + Number(r.coin_discount || 0)).toFixed(2)) : null),
        before_first_order_price: r.before_first_order_price ?? (r.final_price !== null ? Number((r.final_price + Number(r.coin_discount || 0) + Number(r.first_order_discount || 0)).toFixed(2)) : null),
        specific_activities: specificActivities,
        prev_price: prevPrice,
        prev_activity_price: prev ? (prev.activity_price ?? prev.final_price) : null,
        prev_before_first_order_price: prev ? (prev.before_first_order_price ?? prev.final_price) : null,
        diff,
        diff_pct: diffPct,
        min_30d: min30d,
        is_30d_low: is30dLow,
      };
    });
  }

  const suspectSnapshots = db
    .prepare(
      `SELECT * FROM snapshots WHERE shop_id = ? AND status IN ('SUSPECT_PRICE', 'BLOCKED')
       ORDER BY id DESC LIMIT 20`
    )
    .all(shopId);

  const campaigns = db
    .prepare("SELECT * FROM campaigns WHERE shop_id = ? ORDER BY start_time ASC, updated_at DESC")
    .all(shopId);

  return {
    shops,
    activeShop,
    latestValid,
    prevValid,
    items,
    suspectSnapshots,
    campaigns,
  };
}

const server = http.createServer(async (req, res) => {
  const urlObj = new URL(req.url || "/", `http://127.0.0.1:${PORT}`);
  const pathname = urlObj.pathname;

  if (req.method === "OPTIONS") {
    sendJson(res, 204, {});
    return;
  }

  try {
    if (pathname === "/api/health" && req.method === "GET") {
      sendJson(res, 200, { ok: true, service: "taobao-price-radar", time: new Date().toISOString() });
      return;
    }

    if (pathname === "/api/sync" && req.method === "POST") {
      const body = await readBody(req);
      const result = await handleSync(body);
      sendJson(res, 200, result);
      return;
    }

    if (pathname === "/api/dashboard" && req.method === "GET") {
      const shopId = urlObj.searchParams.get("shopId") || "";
      sendJson(res, 200, buildDashboardData(shopId));
      return;
    }

    if (pathname.startsWith("/api/items/") && req.method === "GET") {
      const itemId = decodeURIComponent(pathname.replace("/api/items/", ""));
      const item = db.prepare("SELECT * FROM items WHERE item_id = ?").get(itemId);
      const history = db
        .prepare(
          `SELECT pr.captured_at, pr.raw_price, pr.final_price, pr.display_price, pr.coin_discount, pr.first_order_discount, pr.activity_price, pr.before_first_order_price, pr.api_price, pr.dom_price, pr.price_source, pr.activity_summary
           FROM price_records pr
           JOIN snapshots s ON pr.snapshot_id = s.id
           WHERE pr.item_id = ? AND s.status IN ('VALID', 'RESOLVED_VALID')
           ORDER BY pr.captured_at ASC`
        )
        .all(itemId);
      sendJson(res, 200, { item, history });
      return;
    }

    if (pathname === "/api/watchlist" && req.method === "POST") {
      const { itemId, isWatchlist, note, originPrice } = await readBody(req);
      db.prepare(
        `UPDATE items SET is_watchlist = ?, note = COALESCE(?, note), origin_price = COALESCE(?, origin_price) WHERE item_id = ?`
      ).run(isWatchlist ? 1 : 0, note ?? null, originPrice ?? null, String(itemId));
      sendJson(res, 200, { ok: true });
      return;
    }

    if (pathname === "/api/campaigns" && req.method === "POST") {
      const { id, shopId, title, startTime, endTime, level, rules, source, note } = await readBody(req);
      const targetShop = shopId || db.prepare("SELECT shop_id FROM shops ORDER BY updated_at DESC LIMIT 1").get()?.shop_id;
      if (!targetShop || !title) {
        sendJson(res, 400, { error: "缺少店铺ID或活动名称" });
        return;
      }
      const now = new Date().toISOString();
      if (id) {
        db.prepare(`UPDATE campaigns SET title=?, start_time=?, end_time=?, time_confirmed=?, level=?, rules=?, source=?, note=?, updated_at=? WHERE id=?`)
          .run(title, startTime || "", endTime || "", startTime && endTime ? 1 : 0, level || "A级活动", rules || "", source || "手动登记", note || "", now, Number(id));
      } else {
        db.prepare(`
          INSERT INTO campaigns (shop_id, title, start_time, end_time, time_confirmed, level, rules, source, note, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(shop_id, title) DO UPDATE SET
            start_time=excluded.start_time, end_time=excluded.end_time, time_confirmed=excluded.time_confirmed,
            level=excluded.level, rules=excluded.rules, source=excluded.source, note=excluded.note, updated_at=excluded.updated_at
        `).run(targetShop, title, startTime || "", endTime || "", startTime && endTime ? 1 : 0, level || "A级活动", rules || "", source || "手动登记", note || "", now);
      }
      sendJson(res, 200, { ok: true });
      return;
    }

    if (pathname.match(/^\/api\/campaigns\/\d+$/) && req.method === "DELETE") {
      const campId = Number(pathname.split("/")[3]);
      db.prepare("DELETE FROM campaigns WHERE id = ?").run(campId);
      sendJson(res, 200, { ok: true });
      return;
    }

    if (pathname.match(/^\/api\/snapshots\/\d+\/resolve$/) && req.method === "POST") {
      const snapId = Number(pathname.split("/")[3]);
      const { action } = await readBody(req);
      const nextStatus = action === "approve" ? "RESOLVED_VALID" : "DISCARDED";
      db.prepare("UPDATE snapshots SET status = ? WHERE id = ?").run(nextStatus, snapId);
      sendJson(res, 200, { ok: true, status: nextStatus });
      return;
    }

    // 静态托管 Web 看板
    if (pathname === "/" || pathname === "/index.html") {
      const htmlPath = path.join(WEB_DIR, "index.html");
      if (fs.existsSync(htmlPath)) {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(fs.readFileSync(htmlPath, "utf8"));
        return;
      }
    }

    sendJson(res, 404, { error: "Not Found" });
  } catch (err) {
    console.error("[Server Error]", err);
    sendJson(res, 500, { error: String(err?.message || err) });
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`淘宝价格雷达后端服务已启动：http://127.0.0.1:${PORT}`);
});
