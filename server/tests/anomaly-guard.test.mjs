import test from "node:test";
import assert from "node:assert/strict";
import { evaluateSnapshotHealth } from "../anomaly-guard.mjs";
import { initDb, upsertShop } from "../db.mjs";

test("遇淘宝盾时立即返回 BLOCKED 且健康分为 0", () => {
  const res = evaluateSnapshotHealth({ status: "BLOCKED", blockType: "SHIELD_CHALLENGE", reason: "滑块拦截", items: [] });
  assert.equal(res.status, "BLOCKED");
  assert.equal(res.healthScore, 0);
});

test("商品数骤降至历史均值 70% 以下时触发完整性熔断", () => {
  const items = Array.from({ length: 5 }, (_, i) => ({ itemId: `1000000${i}`, finalPrice: 29.9, domPrice: 29.9 }));
  const res = evaluateSnapshotHealth({ status: "OK", items }, [], 20);
  assert.equal(res.status, "SUSPECT_PRICE");
  assert.ok(res.reason.includes("商品数骤降"));
});

test("全店群体性涨价且活动消失（典型未登录/风控降级）触发熔断", () => {
  const prev = Array.from({ length: 10 }, (_, i) => ({
    item_id: `2000000${i}`,
    final_price: 20,
    activity_summary: "下单立减12%",
  }));
  const currItems = Array.from({ length: 10 }, (_, i) => ({
    itemId: `2000000${i}`,
    finalPrice: 25,
    domPrice: 25,
    apiPrice: 25,
    activitySummary: "",
  }));
  const res = evaluateSnapshotHealth({ status: "OK", items: currItems }, prev, 10);
  assert.equal(res.status, "SUSPECT_PRICE");
  assert.ok(res.reason.includes("群体异常涨价熔断"));
});

test("正常价格微调与双检一致时返回 VALID", () => {
  const prev = Array.from({ length: 10 }, (_, i) => ({
    item_id: `3000000${i}`,
    final_price: 30,
    activity_summary: "官方立减12%",
  }));
  const currItems = Array.from({ length: 10 }, (_, i) => ({
    itemId: `3000000${i}`,
    finalPrice: i === 0 ? 27 : 30,
    domPrice: i === 0 ? 27 : 30,
    apiPrice: i === 0 ? 27 : 30,
    activitySummary: "官方立减12%",
  }));
  const res = evaluateSnapshotHealth({ status: "OK", items: currItems }, prev, 10);
  assert.equal(res.status, "VALID");
  assert.equal(res.healthScore, 100);
});

test("SQLite 内存库初始化与店铺写入正常", () => {
  const db = initDb(":memory:");
  upsertShop(db, { shopId: "demo-shop.taobao.com", shopName: "示例淘宝店铺" });
  const row = db.prepare("SELECT * FROM shops WHERE shop_id = ?").get("demo-shop.taobao.com");
  assert.equal(row.shop_name, "示例淘宝店铺");
});
