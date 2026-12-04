import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

const DEFAULT_DATA_DIR = path.join(import.meta.dirname, "..", "data");

function ensureColumn(db, table, colDef) {
  const colName = colDef.trim().split(/\s+/)[0];
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!cols.includes(colName)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${colDef};`);
  }
}

/**
 * 初始化并返回 SQLite 数据库实例（基于 Node 22.5+/24 内置 node:sqlite）
 * @param {string} [dbPath] 数据库文件路径，测试时可传 ":memory:"
 */
export function initDb(dbPath) {
  const targetPath = dbPath || path.join(DEFAULT_DATA_DIR, "monitor.db");
  if (targetPath !== ":memory:") {
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  }
  const db = new DatabaseSync(targetPath);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");

  db.exec(`
    CREATE TABLE IF NOT EXISTS shops (
      shop_id TEXT PRIMARY KEY,
      shop_name TEXT NOT NULL,
      store_url TEXT DEFAULT '',
      platform TEXT DEFAULT 'taobao',
      category_rules TEXT DEFAULT '[]',
      min_interval_minutes INTEGER DEFAULT 30,
      blocked_cooldown_minutes INTEGER DEFAULT 60,
      last_blocked_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      shop_id TEXT NOT NULL,
      captured_at TEXT NOT NULL,
      status TEXT NOT NULL, -- VALID | SUSPECT_PRICE | BLOCKED | RESOLVED_VALID | DISCARDED
      block_type TEXT DEFAULT '',
      reason TEXT DEFAULT '',
      health_score INTEGER DEFAULT 100,
      item_count INTEGER DEFAULT 0,
      api_matched_count INTEGER DEFAULT 0,
      dom_conflict_count INTEGER DEFAULT 0,
      diagnostics_json TEXT DEFAULT '{}',
      FOREIGN KEY (shop_id) REFERENCES shops(shop_id)
    );

    CREATE TABLE IF NOT EXISTS items (
      item_id TEXT PRIMARY KEY,
      shop_id TEXT NOT NULL,
      title TEXT NOT NULL,
      pic_url TEXT DEFAULT '',
      item_url TEXT DEFAULT '',
      category TEXT DEFAULT '未分类',
      is_watchlist INTEGER DEFAULT 0,
      origin_price REAL,
      note TEXT DEFAULT '',
      first_seen_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (shop_id) REFERENCES shops(shop_id)
    );

    CREATE TABLE IF NOT EXISTS price_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      snapshot_id INTEGER NOT NULL,
      shop_id TEXT NOT NULL,
      item_id TEXT NOT NULL,
      captured_at TEXT NOT NULL,
      raw_price REAL,
      final_price REAL,
      api_price REAL,
      dom_price REAL,
      price_diff_flag INTEGER DEFAULT 0,
      price_source TEXT DEFAULT 'DOM',
      sales_count INTEGER DEFAULT 0,
      activity_summary TEXT DEFAULT '',
      campaign_start TEXT DEFAULT '',
      campaign_end TEXT DEFAULT '',
      FOREIGN KEY (snapshot_id) REFERENCES snapshots(id) ON DELETE CASCADE,
      FOREIGN KEY (shop_id) REFERENCES shops(shop_id)
    );

    CREATE TABLE IF NOT EXISTS campaigns (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      shop_id TEXT NOT NULL,
      title TEXT NOT NULL,
      start_time TEXT DEFAULT '',
      end_time TEXT DEFAULT '',
      time_confirmed INTEGER DEFAULT 0,
      item_ids_json TEXT DEFAULT '[]',
      updated_at TEXT NOT NULL,
      UNIQUE(shop_id, title)
    );

    CREATE INDEX IF NOT EXISTS idx_snapshots_shop_time ON snapshots(shop_id, captured_at DESC);
    CREATE INDEX IF NOT EXISTS idx_price_item_time ON price_records(item_id, captured_at DESC);
    CREATE INDEX IF NOT EXISTS idx_price_snapshot ON price_records(snapshot_id);
  `);

  // 兼容旧库平滑升级：补齐多口径价格、淘金币、首单礼金与活动同步字段
  for (const col of [
    "display_price REAL",
    "coin_discount REAL DEFAULT 0",
    "first_order_discount REAL DEFAULT 0",
    "activity_price REAL",
    "before_first_order_price REAL",
    "estimated_promo_price REAL",
    "promo_calc_note TEXT DEFAULT ''",
    "grabbed_origin_price REAL",
    "origin_price_source TEXT DEFAULT ''",
    "rank_badge TEXT DEFAULT ''",
    "specific_activities_json TEXT DEFAULT '[]'",
    "activity_window TEXT DEFAULT ''"
  ]) {
    ensureColumn(db, "price_records", col);
  }

  for (const col of [
    "level TEXT DEFAULT '日常活动'",
    "rules TEXT DEFAULT ''",
    "source TEXT DEFAULT '页面自动检测'",
    "note TEXT DEFAULT ''",
    "time_text TEXT DEFAULT ''"
  ]) {
    ensureColumn(db, "campaigns", col);
  }

  return db;
}

/**
 * 确保店铺记录存在
 */
export function upsertShop(db, { shopId, shopName, storeUrl = "", platform = "taobao" }) {
  const now = new Date().toISOString();
  const existing = db.prepare("SELECT shop_id, shop_name FROM shops WHERE shop_id = ?").get(shopId);
  if (existing) {
    db.prepare(`
      UPDATE shops SET
        shop_name = COALESCE(NULLIF(?, ''), shop_name),
        store_url = COALESCE(NULLIF(?, ''), store_url),
        platform = COALESCE(NULLIF(?, ''), platform),
        updated_at = ?
      WHERE shop_id = ?
    `).run(shopName, storeUrl, platform, now, shopId);
  } else {
    db.prepare(`
      INSERT INTO shops (shop_id, shop_name, store_url, platform, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(shopId, shopName || shopId, storeUrl, platform, now, now);
  }
}
