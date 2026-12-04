import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { initDb, upsertShop } from "./db.mjs";

const ROOT = path.join(import.meta.dirname, "..");
const DATA_JS_PATH = path.join(ROOT, "data.js");
const WATCHLIST_PATH = path.join(ROOT, "watchlist.json");
const CONFIG_PATH = path.join(ROOT, "monitor_config.json");

function parseSales(salesText) {
  const m = String(salesText || "").match(/(\d+(?:\.\d+)?)(万)?/);
  if (!m) return 0;
  return Math.round(Number(m[1]) * (m[2] ? 10000 : 1));
}

function runMigration() {
  if (!fs.existsSync(DATA_JS_PATH)) {
    console.log("未找到旧版 data.js，跳过迁移。");
    return;
  }

  const code = fs.readFileSync(DATA_JS_PATH, "utf8");
  const sandbox = { window: {} };
  vm.runInNewContext(code, sandbox);
  const legacy = sandbox.window?.SHOP_MONITOR_DATA;
  if (!legacy) {
    console.log("data.js 中未解析到 SHOP_MONITOR_DATA。");
    return;
  }

  const db = initDb();
  let cfg = legacy.config || {};
  if (fs.existsSync(CONFIG_PATH)) {
    try {
      cfg = { ...cfg, ...JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8")) };
    } catch {
      // 忽略
    }
  }

  const storeUrl = cfg.storeUrl || "";
  let shopId = "legacy_shop";
  try {
    if (storeUrl) shopId = new URL(storeUrl).hostname.replace(/^www\./, "");
  } catch {
    // 忽略
  }
  const shopName = cfg.storeName || legacy.reports?.[0]?.store || shopId;

  upsertShop(db, {
    shopId,
    shopName,
    storeUrl,
    platform: /tmall\.com/i.test(storeUrl) ? "tmall" : "taobao",
  });

  if (Array.isArray(cfg.categoryRules)) {
    db.prepare("UPDATE shops SET category_rules = ? WHERE shop_id = ?").run(JSON.stringify(cfg.categoryRules), shopId);
  }

  // 迁移活动日历
  const upsertCamp = db.prepare(`
    INSERT INTO campaigns (shop_id, title, start_time, end_time, time_confirmed, item_ids_json, updated_at)
    VALUES (?, ?, ?, ?, ?, '[]', ?)
    ON CONFLICT(shop_id, title) DO UPDATE SET
      start_time = COALESCE(NULLIF(excluded.start_time, ''), campaigns.start_time),
      end_time = COALESCE(NULLIF(excluded.end_time, ''), campaigns.end_time),
      time_confirmed = MAX(campaigns.time_confirmed, excluded.time_confirmed)
  `);
  const now = new Date().toISOString();
  for (const c of legacy.campaigns || []) {
    if (!c?.name) continue;
    upsertCamp.run(
      shopId,
      String(c.name),
      String(c.startTime || c.startDate || ""),
      String(c.endTime || c.endDate || ""),
      c.timeConfirmed ? 1 : 0,
      now
    );
  }

  // 迁移历史快照
  const reports = Array.isArray(legacy.reports) ? legacy.reports : [];
  let importedSnapshots = 0;
  let importedRecords = 0;

  const insertSnap = db.prepare(`
    INSERT INTO snapshots (shop_id, captured_at, status, reason, health_score, item_count, api_matched_count, dom_conflict_count)
    VALUES (?, ?, 'VALID', '从旧版 data.js 无损迁移', 100, ?, 0, 0)
  `);
  const upsertItem = db.prepare(`
    INSERT INTO items (item_id, shop_id, title, pic_url, item_url, first_seen_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(item_id) DO UPDATE SET
      title = excluded.title,
      pic_url = COALESCE(NULLIF(excluded.pic_url, ''), items.pic_url),
      updated_at = excluded.updated_at
  `);
  const insertPrice = db.prepare(`
    INSERT INTO price_records (
      snapshot_id, shop_id, item_id, captured_at,
      raw_price, final_price, api_price, dom_price,
      price_diff_flag, price_source, sales_count, activity_summary
    ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 0, ?, ?, ?)
  `);

  db.exec("BEGIN;");
  try {
    for (const rep of reports) {
      const repItems = Array.isArray(rep.items) ? rep.items : [];
      const capturedAt = rep.date ? new Date(rep.date.replace(" ", "T") + ":00+08:00").toISOString() : now;
      const existingSnap = db
        .prepare("SELECT id FROM snapshots WHERE shop_id = ? AND captured_at = ?")
        .get(shopId, capturedAt);
      if (existingSnap) continue;

      const snapRes = insertSnap.run(shopId, capturedAt, repItems.length);
      const snapId = Number(snapRes.lastInsertRowid);
      importedSnapshots += 1;

      for (const it of repItems) {
        if (!it.itemId) continue;
        const itemId = String(it.itemId);
        const itemUrl = `https://item.taobao.com/item.htm?id=${itemId}`;
        upsertItem.run(itemId, shopId, String(it.title || itemId), it.imageUrl || "", itemUrl, capturedAt, capturedAt);

        const finalP = Number(it.verifiedCheckoutPrice ?? it.estimatedPromoPrice ?? it.netPrice ?? it.displayPrice ?? 0) || null;
        const domP = Number(it.displayPrice ?? it.netPrice ?? finalP ?? 0) || null;
        const rawP = Number(it.originPrice ?? it.noCoinPrice ?? domP ?? finalP ?? 0) || null;
        insertPrice.run(
          snapId,
          shopId,
          itemId,
          capturedAt,
          rawP,
          finalP,
          domP,
          String(it.priceSource || "旧版迁移"),
          parseSales(it.salesText),
          String(it.activitySummary || "")
        );
        importedRecords += 1;
      }
    }

    // 同步核心款 watchlist.json
    let watchCount = 0;
    if (fs.existsSync(WATCHLIST_PATH)) {
      const wl = JSON.parse(fs.readFileSync(WATCHLIST_PATH, "utf8"));
      const updWatch = db.prepare(
        "UPDATE items SET is_watchlist = 1, note = COALESCE(NULLIF(?, ''), note), origin_price = COALESCE(?, origin_price) WHERE item_id = ?"
      );
      for (const w of wl) {
        if (!w?.itemId) continue;
        const r = updWatch.run(String(w.note || ""), w.originPrice ?? null, String(w.itemId));
        if (r.changes > 0) watchCount += 1;
      }
    }
    db.exec("COMMIT;");
    console.log(`迁移完成：店铺=${shopName}，导入快照=${importedSnapshots}，价格记录=${importedRecords}，标记核心款=${watchCount}`);
  } catch (err) {
    db.exec("ROLLBACK;");
    throw err;
  }
}

runMigration();
