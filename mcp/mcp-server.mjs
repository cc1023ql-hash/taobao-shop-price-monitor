import readline from "node:readline";
import { initDb } from "../server/db.mjs";

/**
 * 只读 MCP Server（零外部依赖，标准 JSON-RPC 2.0 over stdio）
 * 供 Antigravity / Claude 等 AI 助手直接查询本地精准价格库与异常隔离状态。
 */
const db = initDb();

const TOOLS = [
  {
    name: "get_latest_price_diff",
    description: "获取指定店铺最新有效快照的价格变动汇总、降价/涨价商品及核验状态",
    inputSchema: {
      type: "object",
      properties: { shopId: { type: "string", description: "可选店铺ID，留空默认取最近更新店铺" } },
    },
  },
  {
    name: "get_watchlist_status",
    description: "获取核心监控款（Watchlist）的最新到手价、价格来源与活动信息",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "get_suspect_snapshots",
    description: "获取被异常价熔断引擎拦截的 SUSPECT_PRICE / BLOCKED 快照列表",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "get_campaign_calendar",
    description: "获取店铺活动日历及精确起止时间",
    inputSchema: { type: "object", properties: {} },
  },
];

function callTool(name, args = {}) {
  if (name === "get_latest_price_diff") {
    const shop = args.shopId
      ? db.prepare("SELECT * FROM shops WHERE shop_id = ?").get(args.shopId)
      : db.prepare("SELECT * FROM shops ORDER BY updated_at DESC LIMIT 1").get();
    if (!shop) return { message: "暂无店铺数据" };

    const snaps = db
      .prepare(
        "SELECT * FROM snapshots WHERE shop_id = ? AND status IN ('VALID','RESOLVED_VALID') ORDER BY captured_at DESC, id DESC LIMIT 2"
      )
      .all(shop.shop_id);
    if (!snaps.length) return { shop: shop.shop_name, message: "暂无有效快照" };

    const latest = snaps[0];
    const prev = snaps[1];
    const currRows = db
      .prepare(
        "SELECT pr.item_id, it.title, pr.final_price, pr.price_source, pr.activity_summary FROM price_records pr JOIN items it ON pr.item_id = it.item_id WHERE pr.snapshot_id = ?"
      )
      .all(latest.id);
    const prevMap = new Map(
      prev ? db.prepare("SELECT item_id, final_price FROM price_records WHERE snapshot_id = ?").all(prev.id).map((r) => [r.item_id, r.final_price]) : []
    );

    const diffs = [];
    for (const r of currRows) {
      const p = prevMap.get(r.item_id);
      if (p !== undefined && p !== r.final_price) {
        diffs.push({ ...r, prev_price: p, diff: Number((r.final_price - p).toFixed(2)) });
      }
    }
    return { shop: shop.shop_name, capturedAt: latest.captured_at, totalItems: currRows.length, changedCount: diffs.length, diffs };
  }

  if (name === "get_watchlist_status") {
    return db
      .prepare(
        `SELECT it.item_id, it.title, it.origin_price, it.note, pr.final_price, pr.price_source, pr.activity_summary, pr.captured_at
         FROM items it
         LEFT JOIN price_records pr ON pr.id = (
           SELECT pr2.id FROM price_records pr2 JOIN snapshots s ON pr2.snapshot_id = s.id
           WHERE pr2.item_id = it.item_id AND s.status IN ('VALID','RESOLVED_VALID')
           ORDER BY pr2.captured_at DESC LIMIT 1
         )
         WHERE it.is_watchlist = 1`
      )
      .all();
  }

  if (name === "get_suspect_snapshots") {
    return db
      .prepare("SELECT id, shop_id, captured_at, status, health_score, reason, item_count FROM snapshots WHERE status IN ('SUSPECT_PRICE','BLOCKED') ORDER BY id DESC LIMIT 20")
      .all();
  }

  if (name === "get_campaign_calendar") {
    return db.prepare("SELECT shop_id, title, start_time, end_time, time_confirmed, updated_at FROM campaigns ORDER BY updated_at DESC").all();
  }

  throw new Error(`Unknown tool: ${name}`);
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on("line", (line) => {
  if (!line.trim()) return;
  let req;
  try {
    req = JSON.parse(line);
  } catch {
    return;
  }

  const reply = (result) => {
    if (req.id !== undefined) {
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result }) + "\n");
    }
  };

  try {
    if (req.method === "initialize") {
      reply({
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "taobao-price-radar-mcp", version: "1.0.0" },
      });
    } else if (req.method === "tools/list") {
      reply({ tools: TOOLS });
    } else if (req.method === "tools/call") {
      const data = callTool(req.params?.name, req.params?.arguments || {});
      reply({ content: [{ type: "text", text: JSON.stringify(data, null, 2) }] });
    } else if (req.id !== undefined) {
      reply({});
    }
  } catch (err) {
    if (req.id !== undefined) {
      process.stdout.write(
        JSON.stringify({ jsonrpc: "2.0", id: req.id, error: { code: -32000, message: String(err?.message || err) } }) + "\n"
      );
    }
  }
});
