#!/usr/bin/env node
/**
 * 淘宝 / 天猫 PC 端店铺通用价格监控：每日快照登记、多口径价格对比、活动自动检测同步、核心 SKU 对比、日报生成
 *
 * 用法：
 *   1) 正常更新（追加/覆盖同时间戳快照，历史永久留存）：
 *      node update_monitor.mjs --input <采集结果.json> [--date "YYYY-MM-DD 08:30"] [--dry-run] [--cleanup]
 *   2) 拦截/异常记录（不修改 data.js，仅生成【待人工处理】日报）：
 *      node update_monitor.mjs --blocked --reason "具体拦截原因" [--date "YYYY-MM-DD 08:30"]
 *   3) 仅迁移/刷新 data.js 结构（补齐活动日历、活动标签、核心 SKU，不新增快照）：
 *      node update_monitor.mjs --migrate [--dry-run]
 *
 * 外部可选配置（存在即自动合并，优先级高于自动检测，看板中可一键导出）：
 *   - campaigns.json ：淘宝/天猫活动日历（按 id 覆盖/新增；带 deleted: true 表示删除）
 *   - watchlist.json ：核心 SKU 重点关注清单（整体替换）
 *   - monitor_config.json ：店铺名称、店铺 PC 端链接、商品分类关键词（首次使用必填 storeUrl）
 */

import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DATA_JS_PATH = path.join(__dirname, "data.js");
const CAMPAIGNS_JSON_PATH = path.join(__dirname, "campaigns.json");
const WATCHLIST_JSON_PATH = path.join(__dirname, "watchlist.json");
const NOTIFY_CONFIG_PATH = path.join(__dirname, "notify_config.json");
const MONITOR_CONFIG_PATH = path.join(__dirname, "monitor_config.json");
const MONITOR_STATE_PATH = path.join(__dirname, "monitor_state.json");
const MONITOR_CONFIG = (() => {
  try { return JSON.parse(fs.readFileSync(MONITOR_CONFIG_PATH, "utf8").replace(/^\uFEFF/, "")) || {}; } catch { return {}; }
})();
const DEFAULT_STORE = String(MONITOR_CONFIG.storeName || "").trim() || "淘宝/天猫店铺";
const DEFAULT_SOURCE_URL = String(MONITOR_CONFIG.storeUrl || "").trim();
let STORE_LABEL = DEFAULT_STORE;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * 默认活动日历种子（仅在 data.js 尚无 campaigns 时写入）
 * source 说明：
 *   - "页面实测" / "页面自动检测"：来自店铺页面实际可见文案
 *   - "预估"：按往年规律推测，日期与规则均以官方公告为准（不确定）
 */
const DEFAULT_CAMPAIGNS = [
  {
    id: "2026-double11",
    name: "2026 双11 全球狂欢季",
    startDate: "2026-10-15",
    endDate: "2026-11-11",
    startTime: "",
    endTime: "",
    level: "S级大促",
    rules: "待核实（往年为官方立减 + 跨店满减 + 店铺券叠加）",
    note: "历史参考区间，日期为按往年规律预估，不确定",
    source: "预估"
  },
  {
    id: "2026-double12",
    name: "2026 双12 狂欢节",
    startDate: "2026-12-04",
    endDate: "2026-12-14",
    startTime: "2026-12-04 20:00",
    endTime: "2026-12-14 23:59",
    timeConfirmed: true,
    level: "A级活动",
    rules: "官方立减为主（单件直降无需凑单），可叠加店铺券/品类券/跨店满减/前N件优惠",
    note: "官方规则：2026-12-04 20:00 开卖至 2026-12-14 23:59 结束；与双旦礼遇季衔接",
    source: "官方规则（淘宝学习中心）"
  },
  {
    id: "2026-double-dan",
    name: "2026 双旦礼遇季",
    startDate: "2026-12-15",
    endDate: "2026-12-25",
    startTime: "2026-12-15 00:00",
    endTime: "2026-12-25 23:59",
    timeConfirmed: true,
    level: "A级活动",
    rules: "双旦礼遇季衔接双12，主打官方立减、礼赠满减及店铺券叠加",
    note: "官方规则：2026-12-15 00:00 开卖至 2026-12-25 23:59 结束",
    source: "官方规则（淘宝学习中心）"
  },
  {
    id: "2027-newyear",
    name: "2027 年货节",
    startDate: "2027-01-05",
    endDate: "2027-01-20",
    startTime: "",
    endTime: "",
    level: "A级活动",
    rules: "待官方公布（往年主打官方立减/跨店满减）",
    note: "按往年规律预估（开卖通常为晚20:00），具体日期与时刻以官方公告为准，不确定",
    source: "预估"
  },
  {
    id: "2027-women-day",
    name: "2027 三八焕新节",
    startDate: "2027-02-27",
    endDate: "2027-03-08",
    startTime: "",
    endTime: "",
    level: "A级活动",
    rules: "待官方公布（往年主打官方立减/跨店满减）",
    note: "按往年规律预估（开卖通常为晚20:00），具体日期与时刻以官方公告为准，不确定",
    source: "预估"
  },
  {
    id: "2027-618",
    name: "2027 618 年中大促",
    startDate: "2027-05-20",
    endDate: "2027-06-20",
    startTime: "",
    endTime: "",
    level: "S级大促",
    rules: "待官方公布（往年分波次开卖，主打官方立减 + 跨店满减）",
    note: "按往年规律预估（开卖通常为晚20:00），具体日期与时刻以官方公告为准，不确定",
    source: "预估"
  }
];

/** 默认核心 SKU 为空：请在 watchlist.json 中填写，或在看板中点 ★ 后导出 */
const DEFAULT_WATCHLIST = [];

// ───────────────────────── 参数与通用工具 ─────────────────────────

function parseArgs(argv) {
  const args = { input: "", detailVerify: "", date: "", dryRun: false, blocked: false, reason: "", blockType: "", cleanup: false, migrate: false, protectPartial: false, noNotify: false, testNotify: false, noCoin: false, checkCooldown: false, force: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--input" && argv[i + 1]) args.input = argv[++i];
    else if (a === "--detail-verify" && argv[i + 1]) args.detailVerify = argv[++i];
    else if (a === "--date" && argv[i + 1]) args.date = argv[++i];
    else if (a === "--dry-run") args.dryRun = true;
    else if (a === "--blocked") args.blocked = true;
    else if (a === "--reason" && argv[i + 1]) args.reason = argv[++i];
    else if (a === "--cleanup") args.cleanup = true;
    else if (a === "--migrate") args.migrate = true;
    else if (a === "--protect-partial") args.protectPartial = true;
    else if (a === "--no-notify") args.noNotify = true;
    else if (a === "--test-notify") args.testNotify = true;
    else if (a === "--no-coin" || a === "--exclude-coin") args.noCoin = true;
    else if (a === "--block-type" && argv[i + 1]) args.blockType = argv[++i];
    else if (a === "--check-cooldown") args.checkCooldown = true;
    else if (a === "--force") args.force = true;
  }
  return args;
}

const pad = (n) => String(n).padStart(2, "0");

function getDefaultDateLabel() {
  const now = new Date();
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

function parseDateLabel(label) {
  const m = String(label || "").match(/^(\d{4})-(\d{2})-(\d{2})(?:\s+(\d{2}):(\d{2}))?/);
  if (!m) return NaN;
  return new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0)).getTime();
}

const dayKey = (label) => String(label || "").slice(0, 10);

function addDays(dayStr, delta) {
  const ts = parseDateLabel(dayStr);
  if (Number.isNaN(ts)) return dayStr;
  const d = new Date(ts + delta * DAY_MS);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function dayDiff(fromDay, toDay) {
  return Math.round((parseDateLabel(toDay) - parseDateLabel(fromDay)) / DAY_MS);
}

function dateLabelToFilename(dateLabel) {
  const m = String(dateLabel).trim().match(/^(\d{4}-\d{2}-\d{2})(?:\s+(\d{2}):(\d{2}))?$/);
  if (m) {
    return m[2] && m[3] ? `taobao-price-monitor-${m[1]}-${m[2]}${m[3]}.md` : `taobao-price-monitor-${m[1]}.md`;
  }
  const safe = String(dateLabel).replace(/[^\dA-Za-z-]+/g, "-").replace(/^-+|-+$/g, "");
  return `taobao-price-monitor-${safe || "latest"}.md`;
}

const round2 = (n) => Number(Number(n).toFixed(2));

function formatMoney(n) {
  if (typeof n !== "number" || Number.isNaN(n)) return "-";
  return `¥${n.toFixed(2)}`;
}

function formatDiff(d) {
  if (d === null || d === undefined || Number.isNaN(d)) return "新增";
  if (Math.abs(d) < 0.005) return "持平";
  return d > 0 ? `+¥${d.toFixed(2)}` : `-¥${Math.abs(d).toFixed(2)}`;
}

function escapeMd(text) {
  return String(text || "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ").trim();
}

function loadMonitorState() {
  return readJsonSafe(MONITOR_STATE_PATH) || {};
}

function saveMonitorState(patch, dryRun = false) {
  if (dryRun) return;
  const next = { ...loadMonitorState(), ...patch };
  fs.writeFileSync(MONITOR_STATE_PATH, JSON.stringify(next, null, 2) + "\n", "utf8");
}

function evaluateCooldown(force = false) {
  const st = loadMonitorState();
  const now = Date.now();
  const minIntervalMin = Number(MONITOR_CONFIG.minIntervalMinutes ?? 30);
  const blockedCooldownMin = Number(MONITOR_CONFIG.blockedCooldownMinutes ?? 60);

  if (st.lastBlockedAt && blockedCooldownMin > 0) {
    const elapsedMin = (now - new Date(st.lastBlockedAt).getTime()) / 60000;
    if (Number.isFinite(elapsedMin) && elapsedMin >= 0 && elapsedMin < blockedCooldownMin) {
      const waitMinutes = Math.ceil(blockedCooldownMin - elapsedMin);
      const nextAllowedAt = new Date(new Date(st.lastBlockedAt).getTime() + blockedCooldownMin * 60000).toISOString();
      if (!force) {
        return {
          canRun: false,
          cooldownType: "SHIELD_COOLDOWN",
          waitMinutes,
          nextAllowedAt,
          reason: `上次触发淘宝盾/异常（${st.lastBlockReason || "访问受限"}）距今不足 ${blockedCooldownMin} 分钟，为避免加重风控，建议等待约 ${waitMinutes} 分钟或本人手动验证后再加 --force 执行。`
        };
      }
    }
  }
  if (st.lastSuccessAt && minIntervalMin > 0) {
    const elapsedMin = (now - new Date(st.lastSuccessAt).getTime()) / 60000;
    if (Number.isFinite(elapsedMin) && elapsedMin >= 0 && elapsedMin < minIntervalMin) {
      const waitMinutes = Math.ceil(minIntervalMin - elapsedMin);
      const nextAllowedAt = new Date(new Date(st.lastSuccessAt).getTime() + minIntervalMin * 60000).toISOString();
      if (!force) {
        return {
          canRun: false,
          cooldownType: "MIN_INTERVAL",
          waitMinutes,
          nextAllowedAt,
          reason: `距上次成功采集不足 ${minIntervalMin} 分钟（还需约 ${waitMinutes} 分钟），已跳过以降低触发淘宝盾风险；手动补跑可加 --force。`
        };
      }
    }
  }
  return { canRun: true, cooldownType: "NONE", waitMinutes: 0, reason: "冷却检测通过，可执行采集" };
}

function readJsonSafe(filePath) {
  if (!fs.existsSync(filePath)) return null;
  try {
    const raw = fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
    return JSON.parse(raw);
  } catch (err) {
    console.error(`警告：无法解析 ${filePath}，已忽略（${err.message}）`);
    return null;
  }
}

function parseInputJson(filePath) {
  const raw = fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "").trim();
  try {
    return JSON.parse(raw);
  } catch {
    const first = raw.indexOf("{");
    const last = raw.lastIndexOf("}");
    if (first !== -1 && last > first) return JSON.parse(raw.slice(first, last + 1));
    throw new Error(`无法解析输入文件中的 JSON 数据：${filePath}`);
  }
}

// ───────────────────────── 数据读取与活动日历自动同步 ─────────────────────────

function loadExistingData() {
  if (!fs.existsSync(DATA_JS_PATH)) return { reports: [], campaigns: null, watchlist: null };
  const raw = fs.readFileSync(DATA_JS_PATH, "utf8");
  const sandbox = { window: {} };
  vm.runInNewContext(raw, sandbox);
  const data = sandbox.window?.SHOP_MONITOR_DATA || {};
  return {
    reports: Array.isArray(data.reports) ? data.reports : [],
    campaigns: Array.isArray(data.campaigns) ? data.campaigns : null,
    watchlist: Array.isArray(data.watchlist) ? data.watchlist : null
  };
}

function normalizeCampaign(c) {
  return {
    id: String(c.id || `${c.startDate || "unknown"}-${c.name || "活动"}`),
    name: String(c.name || "未命名活动"),
    startDate: dayKey(c.startDate),
    endDate: dayKey(c.endDate || c.startDate),
    startTime: String(c.startTime || ""),
    endTime: String(c.endTime || ""),
    timeText: String(c.timeText || ""),
    timeConfirmed: Boolean(c.timeConfirmed || (c.startTime && c.endTime)),
    level: String(c.level || "日常活动"),
    rules: String(c.rules || ""),
    note: String(c.note || ""),
    source: String(c.source || "手动登记")
  };
}

/** 合并活动日历：data.js 现有（或默认种子） + campaigns.json（手动配置优先级最高） */
function mergeCampaigns(existing) {
  const map = new Map();
  const manualIds = new Set();
  for (const c of existing || DEFAULT_CAMPAIGNS) map.set(String(c.id), normalizeCampaign(c));
  const ext = readJsonSafe(CAMPAIGNS_JSON_PATH);
  const extList = Array.isArray(ext) ? ext : Array.isArray(ext?.campaigns) ? ext.campaigns : [];
  for (const c of extList) {
    if (!c || !c.id) continue;
    const id = String(c.id);
    manualIds.add(id);
    if (c.deleted) map.delete(id);
    else map.set(id, normalizeCampaign(c));
  }
  return {
    campaigns: [...map.values()].sort((a, b) => a.startDate.localeCompare(b.startDate)),
    manualIds
  };
}

/** 从活动文案中提取明确日期（仅在文本包含真实日期或“明天/明晚”时返回，绝不猜测） */
function parseExplicitDateRange(text, refDay) {
  const s = String(text || "");
  const year = Number(refDay.slice(0, 4));
  const toDay = (m, d) => {
    const mm = Number(m);
    const dd = Number(d);
    if (mm < 1 || mm > 12 || dd < 1 || dd > 31) return null;
    // 若跨年（当前11/12月，文案出现1/2月），年份+1
    const curM = Number(refDay.slice(5, 7));
    const y = curM >= 11 && mm <= 2 ? year + 1 : year;
    return `${y}-${pad(mm)}-${pad(dd)}`;
  };

  // 格式1：12月8日-12月12日 / 12.8-12.12 / 12/8~12/12
  let m = s.match(/(\d{1,2})[月./](\d{1,2})日?\s*[-~至到]\s*(?:(\d{1,2})[月./])?(\d{1,2})日?/);
  if (m) {
    const start = toDay(m[1], m[2]);
    const end = toDay(m[3] || m[1], m[4]);
    if (start && end) return { startDate: start, endDate: end >= start ? end : start };
  }
  // 格式2：单日 12月8日 / 12.8
  m = s.match(/(\d{1,2})月(\d{1,2})日/);
  if (m) {
    const d = toDay(m[1], m[2]);
    if (d) return { startDate: d, endDate: d };
  }
  // 格式3：明晚 / 明天
  if (/明晚|明天/.test(s)) {
    const nextDay = addDays(refDay, 1);
    return { startDate: nextDay, endDate: nextDay };
  }
  return null;
}

function formatCampaignWindow(c) {
  if (!c) return "";
  const fmt = (dt) => (dt && dt.length >= 16 ? dt.slice(0, 16) : "");
  const st = fmt(c.startTime);
  const et = fmt(c.endTime);
  if (st && et) return `${st} ~ ${et}`;
  if (st) return `${st} 起`;
  if (et) return `至 ${et}`;
  if (c.startDate && c.endDate) {
    const base = c.startDate === c.endDate ? c.startDate : `${c.startDate} ~ ${c.endDate}`;
    return c.source === "预估" ? `${base}（预估/不确定）` : `${base}（具体时间待确认）`;
  }
  if (c.timeText) return c.timeText;
  return "";
}

function campStartDt(c) {
  if (!c) return "";
  if (c.startTime && c.startTime.length >= 16) return c.startTime.slice(0, 16);
  return c.startDate ? `${c.startDate} 00:00` : "";
}

function campEndDt(c) {
  if (!c) return "";
  if (c.endTime && c.endTime.length >= 16) return c.endTime.slice(0, 16);
  return c.endDate ? `${c.endDate} 23:59` : "";
}

function toRefDateTime(dateLabelOrDay) {
  const s = String(dateLabelOrDay || "").trim();
  if (s.length >= 16 && /^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}/.test(s)) return s.slice(0, 16);
  const d = dayKey(s);
  return d ? `${d} 12:00` : "";
}

function getCampaignStatusAt(c, dateLabelOrDay) {
  const refDt = toRefDateTime(dateLabelOrDay);
  const st = campStartDt(c);
  const et = campEndDt(c);
  if (!refDt || !st || !et) return "未知";
  if (refDt < st) return "未开始";
  if (refDt > et) return "已结束";
  return "进行中";
}

function matchItemCampaigns(item, campaigns, refDateTime) {
  const curDay = dayKey(refDateTime);
  const active = campaigns.filter((c) => getCampaignStatusAt(c, refDateTime) === "进行中");
  const upcoming = campaigns
    .filter((c) => getCampaignStatusAt(c, refDateTime) === "未开始" && dayDiff(curDay, c.startDate) <= 3)
    .sort((a, b) => campStartDt(a).localeCompare(campStartDt(b)));
  const promoText = `${item.activityTag || ""} ${item.platformPromo || ""} ${item.firstOrderPromo || ""}`;
  const matched = [];
  const seen = new Set();
  const push = (c, status) => {
    if (seen.has(c.id)) return;
    seen.add(c.id);
    matched.push({
      id: c.id,
      name: c.name,
      status,
      startTime: c.startTime || "",
      endTime: c.endTime || "",
      timeText: c.timeText || "",
      window: formatCampaignWindow(c),
      source: c.source || ""
    });
  };
  for (const c of active) {
    const key = campaignMatchKey(c.name);
    if (key === "official-discount") {
      if (/官方立减/.test(promoText)) push(c, "进行中");
    } else if (key === "platform-subsidy" || key === "accessory-subsidy") {
      if (/加补|补贴后|百亿补贴|平台补贴/.test(promoText)) push(c, "进行中");
    } else if (key === "cross-shop") {
      if (/跨店满|满\d+减\d+/.test(promoText)) push(c, "进行中");
    } else {
      // 全店大促或店铺级通用活动，同步绑定给全店商品
      push(c, "进行中");
    }
  }
  // 若有 3 天内即将开始（含当天稍晚开卖）的官方或页面实测预告活动，也同步附带预告标签
  for (const c of upcoming) {
    if (c.source === "页面实测" || c.source === "页面自动检测" || /官方/.test(c.source || "")) {
      push(c, "即将开始");
    }
  }
  const activityWindow = matched.length ? matched.map((m) => `${m.name}${m.status === "即将开始" ? "（即将开始）" : ""}（${m.window || "具体时间待确认"}）`).join("；") : "";
  const rawCardActs = Array.isArray(item.cardActivities)
    ? item.cardActivities
    : [
        ...String(item.platformPromo || "").split(/[、,，;；]/).map((s) => s.trim()).filter((s) => s && !/榜/.test(s)),
        ...String(item.firstOrderPromo || "").split(/[；;]/).map((s) => s.trim()).filter(Boolean)
      ];
  const specificActivities = [];
  const actSeen = new Set();
  for (const a of rawCardActs) {
    if (!a || actSeen.has(a)) continue;
    actSeen.add(a);
    specificActivities.push(a);
  }
  for (const lc of matched) {
    const prefix = lc.status === "即将开始" ? `${lc.name}（即将开始）` : lc.name;
    const label = lc.window ? `${prefix}｜${lc.window}` : prefix;
    if (!actSeen.has(label)) {
      actSeen.add(label);
      specificActivities.push(label);
    }
  }
  const activitySummary = specificActivities.length ? specificActivities.join("；") : "无活动日常款";
  return { linkedCampaigns: matched, activityWindow, specificActivities, activitySummary };
}

function campaignMatchKey(name) {
  const s = String(name || "");
  if (/双12|双十二/.test(s)) return "double12";
  if (/双旦|礼遇季/.test(s)) return "double-dan";
  if (/双11|双十一/.test(s)) return "double11";
  if (/年货节/.test(s)) return "newyear";
  if (/三八|38|焕新/.test(s)) return "womenday";
  if (/618/.test(s)) return "618";
  if (/饰品.*加补|品类加补/.test(s)) return "accessory-subsidy";
  if (/官方立减/.test(s)) return "official-discount";
  if (/跨店满减/.test(s)) return "cross-shop";
  if (/平台补贴/.test(s)) return "platform-subsidy";
  return s.toLowerCase().replace(/\s+/g, "");
}

/**
 * 每次采集后自动检测页面活动并更新活动日历
 * 规则：
 *   - 绝不覆盖 campaigns.json 中用户手动维护的条目；
 *   - 若命中已有“预估”大促且页面给出实测日期/规则，自动升级为“页面实测”；
 *   - 若检测到进行中的自动活动，自动新增或将 endDate 顺延至当日；
 *   - 未包含明确日期线索的未来预告不会编造日期。
 */
function autoSyncCampaigns(campaigns, captured, refDateTime, manualIds) {
  const day = dayKey(refDateTime);
  const refDt = toRefDateTime(refDateTime);
  const list = campaigns.map((c) => ({ ...c }));
  const updates = [];
  const detected = Array.isArray(captured?.detectedActivities) ? captured.detectedActivities : [];

  for (const act of detected) {
    if (!act || !act.name) continue;
    const key = campaignMatchKey(act.name);
    const parsedRange = parseExplicitDateRange(act.rawText || act.rules || "", day);
    const actStatus = act.startTime && act.startTime > refDt ? "upcoming" : act.status;

    // 寻找最匹配的现有活动（同类型且时间接近）
    const matched = list.find((c) => {
      if (campaignMatchKey(c.name) !== key) return false;
      if (actStatus === "ongoing") {
        // 覆盖当天，或是昨天刚结束的同款活动（允许顺延）
        return (c.startDate <= day && day <= c.endDate) || c.endDate === addDays(day, -1);
      }
      // 预告类：匹配未来 45 天内同类活动（如“2026 双12”）
      const diff = dayDiff(day, c.startDate);
      return diff >= -2 && diff <= 45;
    });

    if (matched) {
      if (manualIds.has(matched.id)) continue; // 尊重手动配置
      let changed = false;
      const changes = [];

      if (actStatus === "ongoing" && day > matched.endDate && matched.source === "页面自动检测") {
        matched.endDate = day;
        changed = true;
        changes.push(`结束日期顺延至 ${day}`);
      }
      if (parsedRange && matched.source === "预估") {
        matched.startDate = parsedRange.startDate;
        matched.endDate = parsedRange.endDate;
        matched.source = "页面实测";
        changed = true;
        changes.push(`日期升级为页面实测 ${parsedRange.startDate}~${parsedRange.endDate}`);
      }
      if (act.startTime && act.startTime !== matched.startTime) {
        matched.startTime = act.startTime;
        matched.startDate = dayKey(act.startTime) || matched.startDate;
        matched.timeConfirmed = true;
        if (matched.source === "预估") matched.source = "页面实测";
        changed = true;
        changes.push(`开始时间登记为 ${act.startTime}`);
      }
      if (act.endTime && act.endTime !== matched.endTime) {
        matched.endTime = act.endTime;
        matched.endDate = dayKey(act.endTime) || matched.endDate;
        matched.timeConfirmed = true;
        if (matched.source === "预估") matched.source = "页面实测";
        changed = true;
        changes.push(`结束时间登记为 ${act.endTime}`);
      }
      if (act.timeText && act.timeText !== matched.timeText) {
        matched.timeText = act.timeText;
        changed = true;
      }
      if (act.rules && act.rules !== matched.rules && (!matched.rules || /待官方公布|待核实/.test(matched.rules) || matched.source === "页面自动检测")) {
        matched.rules = act.rules;
        if (matched.source === "预估") matched.source = "页面实测";
        changed = true;
        changes.push("更新活动规则");
      }
      if (changed) {
        matched.note = `${day} 页面自动检测更新`;
        updates.push({ action: "updated", name: matched.name, detail: changes.join("；") });
      }
      continue;
    }

    // 未命中现有活动：新增
    if (actStatus === "ongoing") {
      const startDate = (act.startTime && dayKey(act.startTime)) || (parsedRange ? parsedRange.startDate : day);
      const endDate = (act.endTime && dayKey(act.endTime)) || (parsedRange && parsedRange.endDate >= day ? parsedRange.endDate : day);
      const newCamp = normalizeCampaign({
        id: `auto-${startDate}-${key}`,
        name: act.name,
        startDate,
        endDate,
        startTime: act.startTime || "",
        endTime: act.endTime || "",
        timeText: act.timeText || "",
        timeConfirmed: Boolean(act.timeConfirmed),
        level: act.level || "日常活动",
        rules: act.rules || "",
        note: `${day} 页面自动检测新增`,
        source: "页面自动检测"
      });
      list.push(newCamp);
      updates.push({ action: "added", name: newCamp.name, detail: `${formatCampaignWindow(newCamp) || `${newCamp.startDate}~${newCamp.endDate}`}（进行中）` });
    } else if (actStatus === "upcoming" && (parsedRange || act.startTime)) {
      const startDate = (act.startTime && dayKey(act.startTime)) || parsedRange.startDate;
      const endDate = (act.endTime && dayKey(act.endTime)) || (parsedRange ? parsedRange.endDate : startDate);
      const newCamp = normalizeCampaign({
        id: `auto-${startDate}-${key}`,
        name: act.name,
        startDate,
        endDate,
        startTime: act.startTime || "",
        endTime: act.endTime || "",
        timeText: act.timeText || "",
        timeConfirmed: Boolean(act.timeConfirmed),
        level: act.level || "日常活动",
        rules: act.rules || "",
        note: `${day} 页面预告自动检测新增`,
        source: "页面自动检测"
      });
      list.push(newCamp);
      updates.push({ action: "added", name: newCamp.name, detail: `${formatCampaignWindow(newCamp) || `${newCamp.startDate}~${newCamp.endDate}`}（预告）` });
    }
  }

  list.sort((a, b) => a.startDate.localeCompare(b.startDate));
  return { campaigns: list, campaignUpdates: updates };
}

/** 核心 SKU 清单：watchlist.json 存在则整体替换，支持可选 originPrice（人工核实的专柜吊牌原价） */
function mergeWatchlist(existing) {
  const ext = readJsonSafe(WATCHLIST_JSON_PATH);
  const extList = Array.isArray(ext) ? ext : Array.isArray(ext?.watchlist) ? ext.watchlist : null;
  const prevOriginMap = new Map();
  for (const w of existing || []) {
    if (w && w.itemId && typeof w.originPrice === "number" && w.originPrice > 0) {
      prevOriginMap.set(String(w.itemId), round2(w.originPrice));
    }
  }
  const src = extList || existing || DEFAULT_WATCHLIST;
  const seen = new Set();
  const result = [];
  for (const w of src) {
    const itemId = String(typeof w === "string" ? w : w?.itemId || "").trim();
    if (!itemId || seen.has(itemId)) continue;
    seen.add(itemId);
    const rawOrigin = typeof w === "object" && typeof w?.originPrice === "number" && w.originPrice > 0
      ? round2(w.originPrice)
      : prevOriginMap.get(itemId) ?? null;
    result.push({
      itemId,
      note: String(typeof w === "object" && w?.note ? w.note : ""),
      originPrice: rawOrigin
    });
  }
  return result;
}

function campaignsOnDay(campaigns, dateLabelOrDay) {
  return campaigns.filter((c) => getCampaignStatusAt(c, dateLabelOrDay) === "进行中");
}

function sortReportsDesc(reports) {
  return [...reports].sort((a, b) => parseDateLabel(b.date) - parseDateLabel(a.date));
}

// ───────────────────────── 多口径价格与历史统计 ─────────────────────────

function itemNoCoinPrice(it) {
  if (typeof it.noCoinPrice === "number") return it.noCoinPrice;
  if (typeof it.netPrice === "number") return it.netPrice;
  if (typeof it.displayPrice === "number") return round2(it.displayPrice + Number(it.coinDiscount || 0));
  return null;
}

/** 识别明示或店内固定 2% 淘金币核验出的隐藏首单礼金（严禁编造，仅在整数标价且礼金占比<=22%时成立） */
function inferFirstOrderDiscount(it) {
  if (typeof it.firstOrderDiscount === "number" && it.firstOrderDiscount > 0) {
    return round2(it.firstOrderDiscount);
  }
  if (typeof it.displayPrice === "number" && Number(it.coinDiscount || 0) > 0) {
    const coin = Number(it.coinDiscount);
    const rp = Number(it.redPacketDiscount || 0);
    const inferredBase = round2(coin / 0.02);
    const noCoinWithRp = round2(it.displayPrice + coin + rp);
    const gap = round2(inferredBase - noCoinWithRp);
    if (
      inferredBase >= 15 &&
      Math.abs(inferredBase - Math.round(inferredBase)) < 0.02 &&
      gap >= 1 &&
      gap <= 15 &&
      Math.abs(gap - Math.round(gap)) < 0.02 &&
      gap / inferredBase <= 0.22
    ) {
      return Math.round(gap);
    }
  }
  return 0;
}

/** 系统默认主口径：含首单活动价（不排除首单礼金，仅还原淘金币与偶发无门槛限时红包，与用户所见实付价联动） */
function itemActivityPrice(it) {
  if (typeof it.displayPrice === "number") {
    return round2(it.displayPrice + Number(it.coinDiscount || 0) + Number(it.redPacketDiscount || 0));
  }
  if (typeof it.noCoinPrice === "number") return it.noCoinPrice;
  if (typeof it.activityPrice === "number") return it.activityPrice;
  return null;
}

/** 独立拆出口径：排除首单礼金后的商家日常优惠前标价（供单独选择查看） */
function itemBeforeFirstOrderPrice(it) {
  if (typeof it.beforeFirstOrderPrice === "number" && it.beforeFirstOrderPrice > 0) {
    return round2(it.beforeFirstOrderPrice);
  }
  const act = itemActivityPrice(it);
  if (act === null) return null;
  return round2(act + inferFirstOrderDiscount(it));
}

function inferActivityTag(it) {
  if (it.activityTag) return String(it.activityTag);
  const p = String(it.platformPromo || "");
  const f = String(it.firstOrderPromo || "");
  if (/官方立减|跨店满/.test(p)) return "官方立减/跨店";
  if (/平台加补后|补贴后|百亿补贴|聚划算/.test(p)) return "平台补贴/加补";
  if (/品牌新客补贴/.test(p) || f) return "品牌新客/首单";
  return "纯日常无活动";
}

/** itemId -> [{ ts, date, price }]（按主口径 activityPrice 时间升序） */
function buildHistory(reports) {
  const map = new Map();
  for (const r of reports) {
    const ts = parseDateLabel(r.date);
    if (Number.isNaN(ts)) continue;
    for (const it of r.items || []) {
      const price = itemActivityPrice(it);
      if (!it.itemId || price === null) continue;
      const id = String(it.itemId);
      if (!map.has(id)) map.set(id, []);
      map.get(id).push({ ts, date: r.date, price });
    }
  }
  for (const list of map.values()) list.sort((a, b) => a.ts - b.ts);
  return map;
}

function windowStats(points) {
  if (!points.length) return null;
  let min = points[0];
  let max = points[0];
  let sum = 0;
  for (const p of points) {
    if (p.price < min.price) min = p;
    if (p.price > max.price) max = p;
    sum += p.price;
  }
  return { min: min.price, minDate: min.date, max: max.price, maxDate: max.date, avg: round2(sum / points.length), count: points.length };
}

function itemHistoryStats(hist, endTs, currentPrice) {
  const upto = (hist || []).filter((p) => p.ts <= endTs);
  const days = new Set(upto.map((p) => dayKey(p.date))).size;
  const firstTs = upto.length ? upto[0].ts : endTs;
  const spanDays = Math.floor((endTs - firstTs) / DAY_MS) + 1;
  const inWin = (n) => upto.filter((p) => p.ts >= endTs - n * DAY_MS);
  const prevOnly = (n) => inWin(n).filter((p) => p.ts < endTs);

  const sAll = windowStats(upto);
  const s7 = windowStats(inWin(7));
  const s30 = windowStats(inWin(30));
  const p7 = windowStats(prevOnly(7));
  const p30 = windowStats(prevOnly(30));

  const flags = [];
  if (currentPrice !== null && p7 && currentPrice < p7.min) flags.push("创近7天新低");
  if (currentPrice !== null && p30 && currentPrice < p30.min) flags.push("创近30天新低");
  if (currentPrice !== null && p30 && currentPrice > p30.max) flags.push("高于近30天最高");
  if (currentPrice !== null && s30 && s30.max > s30.min && currentPrice <= s30.min && !flags.includes("创近30天新低")) {
    flags.push("处于近30天低位");
  }
  return { days, spanDays, sAll, s7, s30, insufficient7: spanDays < 7, insufficient30: spanDays < 30, flags };
}

/**
 * 计算折扣类型与折数（严禁编造吊牌原价）：
 * 1) 若页面有划线原价或 watchlist 录入了真实专柜原价 -> 按原价算「吊牌折数」；
 * 2) 若列表页无划线原价 -> 按历史最高活动价算「较历史高点折数」，并同时算「叠首单/金币到手折数」。
 */
function calcDiscountInfo(it, histMaxPrice, watchOriginPrice, excludeCoin = false) {
  const parts = [];
  const p = String(it.platformPromo || "");
  if (/官方立减|跨店/.test(p)) parts.push("官方立减/跨店");
  else if (/平台加补|补贴后|百亿补贴|聚划算/.test(p)) parts.push("平台补贴");
  if (Number(it.firstOrderDiscount || 0) > 0) parts.push(`首单-¥${Number(it.firstOrderDiscount).toFixed(0)}`);
  else if (/品牌新客/.test(p) || it.firstOrderPromo) parts.push("新客补贴");
  if (Number(it.redPacketDiscount || 0) > 0) parts.push(`红包-¥${Number(it.redPacketDiscount).toFixed(0)}`);
  if (!excludeCoin && Number(it.coinDiscount || 0) > 0) parts.push(`金币-¥${Number(it.coinDiscount).toFixed(2)}`);
  const discountType = parts.length ? parts.join(" + ") : "日常标价（无额外折扣）";

  const pageOrigin = typeof it.originPrice === "number" && it.originPrice > 0 ? it.originPrice : null;
  const manualOrigin = typeof watchOriginPrice === "number" && watchOriginPrice > 0 ? watchOriginPrice : null;
  const beforeFirst = itemBeforeFirstOrderPrice(it);
  const refOrigin = pageOrigin || manualOrigin;
  const refSource = pageOrigin
    ? "划线原价"
    : manualOrigin
      ? "录入原价"
      : beforeFirst && typeof it.activityPrice === "number" && beforeFirst > it.activityPrice
        ? "优惠前"
        : typeof histMaxPrice === "number" && histMaxPrice > 0
          ? "历史最高"
          : "";
  const basePrice =
    refOrigin ||
    (beforeFirst && typeof it.activityPrice === "number" && beforeFirst > it.activityPrice ? beforeFirst : null) ||
    (typeof histMaxPrice === "number" && histMaxPrice > 0 ? histMaxPrice : null);

  const act = typeof it.activityPrice === "number" ? it.activityPrice : null;
  const disp = excludeCoin ? itemNoCoinPrice(it) : (typeof it.displayPrice === "number" ? it.displayPrice : null);
  const activityFold = basePrice && act !== null && basePrice > 0 ? Number(((act / basePrice) * 10).toFixed(1)) : null;
  const displayFold = basePrice && disp !== null && basePrice > 0 ? Number(((disp / basePrice) * 10).toFixed(1)) : null;
  const stackFold = act && disp !== null && act > 0 ? Number(((disp / act) * 10).toFixed(1)) : null;

  let foldText = "-";
  if (refOrigin && activityFold !== null) {
    foldText = `${activityFold.toFixed(1)}折（${refSource}¥${refOrigin.toFixed(0)}${displayFold !== null && displayFold < activityFold ? `，到手${displayFold.toFixed(1)}折` : ""}）`;
  } else if (basePrice && activityFold !== null && activityFold < 9.95) {
    foldText = `${activityFold.toFixed(1)}折（较${refSource || "历史最高"}¥${basePrice.toFixed(0)}${displayFold !== null && displayFold < activityFold ? `，到手${displayFold.toFixed(1)}折` : ""}）`;
  } else if (stackFold !== null && stackFold < 9.95) {
    foldText = `日常原位（叠金币 ${stackFold.toFixed(1)}折）`;
  } else {
    foldText = "日常原位（无降价折扣）";
  }

  return { discountType, foldText, activityFold, displayFold, stackFold, refPrice: basePrice, refSource };
}

/**
 * 平时静默、价格变动或采集受阻时自动通知（Windows 桌面气泡 + 可选飞书/钉钉/企业微信 Webhook）
 */
async function triggerPriceAlertIfNeeded(payload, opts = {}) {
  if (opts.noNotify) return { sent: false, reason: "已通过 --no-notify 禁用通知" };
  if (opts.dryRun && !opts.testNotify) return { sent: false, reason: "dry-run 试运行模式不弹窗" };

  const cfg = {
    desktopPopup: true,
    onlyOnCoreSkuChange: false,
    webhookEnabled: false,
    webhookUrl: "",
    ...(readJsonSafe(NOTIFY_CONFIG_PATH) || {})
  };

  let shouldAlert = false;
  let title = "";
  let body = "";

  if (payload.mode === "BLOCKED" || payload.mode === "PARTIAL_LOAD" || payload.mode === "VERIFY_FAILED") {
    shouldAlert = true;
    title = `【${STORE_LABEL} 监控待处理】采集或核验受阻`;
    body = `${payload.reason || "遇到登录/滑块验证或图片价格核验未通过"}（未覆盖 data.js）`;
  } else if (payload.mode === "OK") {
    const coreChanges = (payload.watchlistSummary || []).filter((w) => typeof w.priceDiff === "number" && Math.abs(w.priceDiff) >= 0.01);
    const hasAnyChange = (payload.dropsCount || 0) > 0 || (payload.risesCount || 0) > 0;
    shouldAlert = opts.testNotify || (cfg.onlyOnCoreSkuChange ? coreChanges.length > 0 : hasAnyChange);
    if (!shouldAlert) {
      return { sent: false, reason: "全店价格 0 变动，静默归档" };
    }
    title = `【${STORE_LABEL} 价格异动】降${payload.dropsCount}款 / 涨${payload.risesCount}款`;
    const lines = [];
    if (coreChanges.length) {
      lines.push("核心款：" + coreChanges.slice(0, 2).map((c) => `${(c.note || c.title).slice(0, 8)} ¥${c.activityPrice}(${c.priceDiff > 0 ? "+" : ""}${c.priceDiff}, ${c.foldText.split("（")[0]})`).join("；"));
    } else if ((payload.topDrops || []).length) {
      const d = payload.topDrops[0];
      lines.push(`最大降幅：${d.title.slice(0, 10)} ¥${d.activityPrice}(${d.priceDiff}, ${d.foldText.split("（")[0]})`);
    } else if ((payload.topRises || []).length) {
      const r = payload.topRises[0];
      lines.push(`最大涨幅：${r.title.slice(0, 10)} ¥${r.activityPrice}(+${r.priceDiff})`);
    }
    if (payload.newLow30Count > 0) lines.push(`创30天新低 ${payload.newLow30Count} 款`);
    body = lines.join(" | ") || `快照 ${payload.date} 已更新看板`;
  }

  if (!shouldAlert) return { sent: false, reason: "无需告警" };
  const channels = [];

  if (cfg.desktopPopup && process.platform === "win32") {
    try {
      const safeTitle = title.replace(/'/g, "''");
      const safeBody = body.replace(/'/g, "''");
      const psScript = [
        "Add-Type -AssemblyName System.Windows.Forms;",
        "Add-Type -AssemblyName System.Drawing;",
        "$n = New-Object System.Windows.Forms.NotifyIcon;",
        "$n.Icon = [System.Drawing.SystemIcons]::Information;",
        "$n.Visible = $true;",
        `$n.BalloonTipTitle = '${safeTitle}';`,
        `$n.BalloonTipText = '${safeBody}';`,
        "$n.ShowBalloonTip(8000);",
        "Start-Sleep -Seconds 9;",
        "$n.Dispose();"
      ].join(" ");
      const encoded = Buffer.from(psScript, "utf16le").toString("base64");
      const child = spawn("powershell.exe", ["-NoProfile", "-WindowStyle", "Hidden", "-EncodedCommand", encoded], {
        detached: true,
        stdio: "ignore",
        windowsHide: true
      });
      child.unref();
      channels.push("desktopPopup");
    } catch (err) {
      channels.push(`desktopPopupFailed:${err.message}`);
    }
  }

  if (cfg.webhookEnabled && cfg.webhookUrl && /^https?:\/\//i.test(cfg.webhookUrl)) {
    try {
      const url = cfg.webhookUrl.trim();
      const fullText = `${title}\n时间：${payload.date}\n${body}`;
      let reqBody = { text: fullText };
      if (/feishu\.cn|larksuite\.com/i.test(url)) reqBody = { msg_type: "text", content: { text: fullText } };
      else if (/dingtalk\.com|weixin\.qq\.com/i.test(url)) reqBody = { msgtype: "text", text: { content: fullText } };
      await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(reqBody) });
      channels.push("webhook");
    } catch (err) {
      channels.push(`webhookFailed:${err.message}`);
    }
  }

  return { sent: true, channels, title, body };
}

// ───────────────────────── data.js 序列化 ─────────────────────────

function serializeDataJs({ reports, campaigns, watchlist }) {
  const numOrNull = (v) => (typeof v === "number" && !Number.isNaN(v) ? v.toFixed(2) : "null");
  const numOrZero = (v) => (typeof v === "number" && !Number.isNaN(v) ? v.toFixed(2) : "0.00");

  const formatItem = (it) => {
    const noCoin = itemNoCoinPrice(it);
    const actPrice = itemActivityPrice(it);
    const parts = [
      `itemId: ${JSON.stringify(String(it.itemId))}`,
      `imageUrl: ${JSON.stringify(it.imageUrl || "")}`,
      `title: ${JSON.stringify(it.title || "")}`,
      `salesText: ${JSON.stringify(it.salesText || "")}`,
      `displayPrice: ${numOrNull(it.displayPrice)}`,
      `coinDiscount: ${numOrZero(it.coinDiscount)}`,
      `redPacketDiscount: ${numOrZero(it.redPacketDiscount)}`,
      `firstOrderDiscount: ${numOrZero(it.firstOrderDiscount)}`,
      `noCoinPrice: ${numOrNull(noCoin)}`,
      `netPrice: ${numOrNull(noCoin)}`,
      `activityPrice: ${numOrNull(actPrice)}`,
      `originPrice: ${numOrNull(it.originPrice)}`,
      `activityTag: ${JSON.stringify(inferActivityTag(it))}`,
      `rankBadge: ${JSON.stringify(it.rankBadge || "")}`,
      `activityWindow: ${JSON.stringify(it.activityWindow || "")}`,
      `linkedCampaigns: ${JSON.stringify(Array.isArray(it.linkedCampaigns) ? it.linkedCampaigns : [])}`,
      `specificActivities: ${JSON.stringify(Array.isArray(it.specificActivities) ? it.specificActivities : [])}`,
      `activitySummary: ${JSON.stringify(it.activitySummary || "无活动日常款")}`,
      `needsPromoCalc: ${Boolean(it.needsPromoCalc)}`,
      `estimatedPromoPrice: ${numOrNull(it.estimatedPromoPrice)}`,
      `verifiedCheckoutPrice: ${numOrNull(it.verifiedCheckoutPrice)}`,
      `priceSource: ${JSON.stringify(it.priceSource || "列表实测")}`,
      `promoCalcNote: ${JSON.stringify(it.promoCalcNote || "")}`,
      `firstOrderPromo: ${JSON.stringify(it.firstOrderPromo || "")}`,
      `platformPromo: ${JSON.stringify(it.platformPromo || "")}`,
      `priceDiff: ${it.priceDiff === null || it.priceDiff === undefined ? "null" : Number(it.priceDiff).toFixed(2)}`
    ];
    return `        { ${parts.join(", ")} }`;
  };

  const formatReport = (r) =>
    [
      "    {",
      `      date: ${JSON.stringify(r.date)},`,
      `      store: ${JSON.stringify(r.store || DEFAULT_STORE)},`,
      `      sourceUrl: ${JSON.stringify(r.sourceUrl || DEFAULT_SOURCE_URL)},`,
      `      campaignTags: ${JSON.stringify(r.campaignTags || [])},`,
      `      redPacketInfo: ${JSON.stringify(r.redPacketInfo || { detected: false, amount: 0, text: "" })},`,
      "      promos: [",
      (r.promos || [])
        .map((p) => `        { type: ${JSON.stringify(p.type || "")}, detail: ${JSON.stringify(p.detail || "")} }`)
        .join(",\n"),
      "      ],",
      "      items: [",
      (r.items || []).map(formatItem).join(",\n"),
      "      ]",
      "    }"
    ].join("\n");

  return [
    "// 本文件由 update_monitor.mjs 自动生成，请勿手动编辑（活动日历请改 campaigns.json，核心 SKU 请改 watchlist.json）",
    "window.SHOP_MONITOR_DATA = {",
    `  generatedAt: ${JSON.stringify(getDefaultDateLabel())},`,
    `  config: ${JSON.stringify({ storeName: STORE_LABEL, storeUrl: DEFAULT_SOURCE_URL, categoryRules: Array.isArray(MONITOR_CONFIG.categoryRules) ? MONITOR_CONFIG.categoryRules : [] })},`,
    "  watchlist: [",
    watchlist.map((w) => `    ${JSON.stringify(w)}`).join(",\n"),
    "  ],",
    "  campaigns: [",
    campaigns.map((c) => `    ${JSON.stringify(c)}`).join(",\n"),
    "  ],",
    "  reports: [",
    reports.map(formatReport).join(",\n"),
    "  ]",
    "};",
    ""
  ].join("\n");
}

// ───────────────────────── Markdown 日报 ─────────────────────────

function buildBlockedMarkdown(dateLabel, reason) {
  return [
    `# ${STORE_LABEL} 优惠拆解与差价日报（${dateLabel}）【待人工处理】`,
    "",
    "> **执行状态**：【待人工处理】",
    `> **采集时间**：${dateLabel}`,
    `> **目标链接**：\`${DEFAULT_SOURCE_URL || "（未在 monitor_config.json 配置 storeUrl）"}\``,
    "",
    "## 阻塞原因",
    "",
    `- ${reason || "遇到滑块验证、未登录拦截或访问权限受限，已按约束立即停止采集。"}`,
    "- 本次未写入 `data.js`，桌面看板仍保持上一次有效快照不变。",
    "",
    "## 建议处理动作",
    "",
    "1. 在本地 Chrome 中手动登录淘宝/天猫，并由本人手动完成页面上的安全验证（自动化不会尝试绕过验证）。",
    "2. 确认能正常打开目标店铺页后，再重新执行采集流程。",
    ""
  ].join("\n");
}

function campaignOverview(campaigns, dateLabelOrDay) {
  const refDt = toRefDateTime(dateLabelOrDay);
  const current = campaigns.filter((c) => getCampaignStatusAt(c, refDt) === "进行中");
  const upcoming = campaigns.filter((c) => getCampaignStatusAt(c, refDt) === "未开始").sort((a, b) => campStartDt(a).localeCompare(campStartDt(b)));
  const recent = campaigns
    .filter((c) => getCampaignStatusAt(c, refDt) === "已结束")
    .sort((a, b) => campEndDt(b).localeCompare(campEndDt(a)))
    .slice(0, 2);
  return { current, upcoming, recent, next: upcoming[0] || null };
}

function itemPromoText(x) {
  return escapeMd([x.activityTag !== "纯日常无活动" ? `[${x.activityTag}]` : "", x.firstOrderPromo, x.platformPromo].filter(Boolean).join("；") || "-");
}

function buildSuccessMarkdown(ctx) {
  const {
    dateLabel, baselineDate, sourceUrl, promos, redPacketInfo, campaignUpdates,
    items, rises, drops, added, removed, unchangedCount, statsMap, campaigns, watchlist, totalDays, totalSnapshots
  } = ctx;
  const day = dayKey(dateLabel);
  const ov = campaignOverview(campaigns, dateLabel);
  const L = [];

  L.push(`# ${STORE_LABEL} 优惠拆解与差价日报（${dateLabel}）`);
  L.push("");
  L.push(`> **数据来源**：\`${sourceUrl}\`（本地 Chrome 实测）`);
  L.push(`> **对比基准快照**：${baselineDate || "无（首次采集）"}`);
  L.push(`> **累计登记**：${totalDays} 天 / ${totalSnapshots} 次快照（历史统计仅基于已登记的真实快照）`);
  L.push(`> **当日活动阶段**：${ov.current.length ? ov.current.map((c) => `${c.name}｜${formatCampaignWindow(c)}（${c.source}）`).join("；") : "日常（未登记活动）"}`);
  if (redPacketInfo?.detected) {
    L.push(`> **限时红包提示**：页面检测到个人限时红包（${redPacketInfo.amount > 0 ? `¥${redPacketInfo.amount.toFixed(2)} 无门槛，已在主口径中自动剔除还原` : "页面仅显示限时红包标签未明示金额，请留意展示价波动"}）`);
  }
  const excludeCoin = Boolean(ctx.excludeCoin);
  L.push(`> **价格口径说明（默认保留首单礼金，看板支持一键单独切换${excludeCoin ? "；本次已开启 --no-coin 取消淘金币" : ""}）**：`);
  L.push(`> - **实付展示价（\`displayPrice\`）** = ${excludeCoin ? "已取消淘金币抵扣后的实付价（仅保留首单礼金，不含淘金币）" : "页面红字实付到手价（含首单礼金 + 淘金币抵扣，如 `¥45.02`）"}`);
  L.push("> - **含首单活动价（`activityPrice`，日报主口径）** = `页面展示价 + 淘金币抵扣 + 已知无门槛限时红包`（保留首单礼金，如 `¥46.00`）");
  L.push("> - **排除首单标价（`beforeFirstOrderPrice`）** = `含首单活动价 + 首单礼金`（优惠前日常标价，如 `¥49.00`）");
  L.push("> - **差价（`priceDiff`）** = `本次含首单活动价 - 上次含首单活动价`（负数为降价，正数为涨价）");
  if (ctx.verification) {
    const v = ctx.verification;
    L.push(`> **图片与价格核验**：主图有效 **${v.validImageCount}/${v.totalItems}**（补救懒加载 ${v.rescuedImageCount || 0} 款）｜价格专属节点匹配 **${v.priceDomMatchedCount}/${v.totalItems}**（过滤榜单无价干扰卡 ${v.badgeCardsFiltered || 0} 个）｜含首单礼金 **${v.firstOrderCount || 0}** 款`);
  }
  L.push("");

  // 一、汇总
  L.push("## 一、本轮价格变动汇总（按活动价主口径）");
  L.push("");
  L.push(`- 监控商品总数：**${items.length} 款**`);
  L.push(`- 降价商品：**${drops.length} 款** ｜ 涨价商品：**${rises.length} 款** ｜ 持平商品：**${unchangedCount} 款**`);
  L.push(`- 本次新增商品：**${added.length} 款** ｜ 较上次未出现商品：**${removed.length} 款**`);
  const new7 = items.filter((x) => statsMap.get(x.itemId)?.flags.includes("创近7天新低")).length;
  const new30 = items.filter((x) => statsMap.get(x.itemId)?.flags.includes("创近30天新低")).length;
  L.push(`- 创近7天新低：**${new7} 款** ｜ 创近30天新低：**${new30} 款**`);
  L.push("");

  const watchOriginMap = new Map(watchlist.filter((w) => typeof w.originPrice === "number" && w.originPrice > 0).map((w) => [w.itemId, w.originPrice]));
  const changeTable = (title, list) => {
    L.push(title);
    L.push("");
    L.push("| 商品 ID | 商品名称 | 上次活动价 | 本次活动价 | 差价 | 展示价 | 折数（基准） | 折扣类型 | 历史提示 |");
    L.push("| :--- | :--- | :---: | :---: | :---: | :---: | :--- | :--- | :--- |");
    for (const x of list) {
      const st = statsMap.get(x.itemId);
      const disc = calcDiscountInfo(x, st?.sAll?.max, watchOriginMap.get(x.itemId), excludeCoin);
      const shownDisp = excludeCoin ? x.noCoinPrice : x.displayPrice;
      L.push(
        `| \`${x.itemId}\` | ${escapeMd(x.title)} | ${formatMoney(x.prevActivityPrice)} | **${formatMoney(x.activityPrice)}** | **${formatDiff(x.priceDiff)}** | ${formatMoney(shownDisp)} | ${escapeMd(disc.foldText)} | ${escapeMd(disc.discountType)} | ${escapeMd([st?.flags.join("、"), x.diffNote].filter(Boolean).join("；") || "-")} |`
      );
    }
    L.push("");
  };
  if (drops.length) changeTable("### 1. 降价商品清单（重点关注）", drops);
  if (rises.length) changeTable("### 2. 涨价商品清单", rises);
  if (!drops.length && !rises.length) {
    L.push("- 本轮无涨价或降价商品，全部可对比商品活动价保持不变。");
    L.push("");
  }
  if (added.length) {
    L.push("### 3. 本次新增商品");
    L.push("");
    for (const x of added) L.push(`- \`${x.itemId}\` ${escapeMd(x.title)}（活动价 ${formatMoney(x.activityPrice)}）`);
    L.push("");
  }
  if (removed.length) {
    L.push("### 4. 较上次未出现商品");
    L.push("");
    for (const x of removed) L.push(`- \`${x.itemId}\` ${escapeMd(x.title)}（上次活动价 ${formatMoney(x.activityPrice)}）`);
    L.push("");
  }

  // 二、核心 SKU 置顶对比
  L.push("## 二、核心 SKU 置顶对比");
  L.push("");
  if (watchlist.length) {
    L.push("| 商品 ID | 备注 | 商品名称 | 展示价 | 本次活动价 | 较上次 | 折数（基准） | 折扣类型 | 近7天最低/最高 | 提示 |");
    L.push("| :--- | :--- | :--- | :---: | :---: | :---: | :--- | :--- | :---: | :--- |");
    const itemMap = new Map(items.map((x) => [x.itemId, x]));
    for (const w of watchlist) {
      const x = itemMap.get(w.itemId);
      if (!x) {
        L.push(`| \`${w.itemId}\` | ${escapeMd(w.note || "-")} | 本次页面未出现 | - | - | - | - | - | - | 需人工核实是否下架/移出分类 |`);
        continue;
      }
      const st = statsMap.get(x.itemId);
      const disc = calcDiscountInfo(x, st?.sAll?.max, w.originPrice);
      const r7 = st?.s7 ? `${formatMoney(st.s7.min)} / ${formatMoney(st.s7.max)}${st.insufficient7 ? "（不足7天）" : ""}` : "-";
      L.push(
        `| \`${x.itemId}\` | ${escapeMd(w.note || "-")} | ${escapeMd(x.title)} | ${formatMoney(x.displayPrice)} | **${formatMoney(x.activityPrice)}** | ${formatDiff(x.priceDiff)} | ${escapeMd(disc.foldText)} | ${escapeMd(disc.discountType)} | ${r7} | ${escapeMd(st?.flags.join("、") || "-")} |`
      );
    }
  } else {
    L.push("- 尚未设置核心 SKU，可在看板中点击商品行的 ★ 加入，并导出 watchlist.json。");
  }
  L.push("");

  // 三、活动日历与自动检测更新
  L.push("## 三、淘宝/天猫活动日历与自动检测更新");
  L.push("");
  if (campaignUpdates && campaignUpdates.length) {
    L.push(`- **本轮自动更新**：${campaignUpdates.map((u) => `[${u.action === "added" ? "新增" : "更新"}] ${u.name}（${u.detail}）`).join("；")}`);
  } else {
    L.push("- **本轮自动更新**：无新增或变更的活动日历条目。");
  }
  L.push(`- **当前进行中**：${ov.current.length ? ov.current.map((c) => `${c.name}（${formatCampaignWindow(c)}，${c.level}，来源：${c.source}）`).join("；") : "无进行中活动"}`);
  if (ov.next) {
    const dDiff = dayDiff(day, ov.next.startDate);
    const whenTxt = dDiff === 0 && ov.next.startTime ? `今日 ${ov.next.startTime.slice(11, 16)} 开始` : `${formatCampaignWindow(ov.next)}（距今 ${dDiff} 天）`;
    L.push(`- **下一场活动**：${ov.next.name}，${whenTxt}，${ov.next.level}，规则：${ov.next.rules || "待公布"}（来源：${ov.next.source}）`);
  } else {
    L.push("- **下一场活动**：暂无登记，可在看板“活动日历”中新增。");
  }
  if (ov.recent.length) {
    L.push(`- **近期已结束**：${ov.recent.map((c) => `${c.name}（${c.startDate}~${c.endDate}）`).join("；")}`);
  }
  L.push("- 注：来源为“预估”的活动日期按往年规律推测，**不确定**，请以淘宝/天猫官方公告为准。");
  L.push("");

  // 四、页面可见活动规则
  L.push("## 四、页面可见平台优惠与店铺活动规则");
  L.push("");
  if (promos.length) {
    L.push("| 优惠类别 | 页面可见规则 |");
    L.push("| :--- | :--- |");
    for (const p of promos) L.push(`| **${escapeMd(p.type)}** | ${escapeMd(p.detail)} |`);
  } else {
    L.push("- 页面顶部未采集到独立活动规则条（详见各商品明细列）。");
  }
  L.push("");

  // 五、全量明细
  L.push(`## 五、全量商品价格拆解明细（共 ${items.length} 款）`);
  L.push("");
  L.push("| 商品 ID | 商品名称 | 销量 | 展示价 | 活动价（主口径） | 较上次差价 | 折数（基准） | 折扣类型 | 活动/补贴明细 |");
  L.push("| :--- | :--- | :--- | :---: | :---: | :---: | :--- | :--- | :--- |");
  for (const it of items) {
    const st = statsMap.get(it.itemId);
    const disc = calcDiscountInfo(it, st?.sAll?.max, watchOriginMap.get(it.itemId));
    L.push(
      `| \`${it.itemId}\` | ${escapeMd(it.title)} | ${escapeMd(it.salesText || "-")} | ${formatMoney(it.displayPrice)} | **${formatMoney(it.activityPrice)}** | ${formatDiff(it.priceDiff)} | ${escapeMd(disc.foldText)} | ${escapeMd(disc.discountType)} | ${itemPromoText(it)} |`
    );
  }
  L.push("");
  return L.join("\n");
}

// ───────────────────────── 主流程 ─────────────────────────

function countDays(reports) {
  return new Set(reports.map((r) => dayKey(r.date))).size;
}

function writeOutput(obj) {
  console.log(JSON.stringify(obj, null, 2));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const dateLabel = args.date || getDefaultDateLabel();
  const mdFilePath = path.join(__dirname, dateLabelToFilename(dateLabel));

  // 分支 1：拦截模式
  if (args.checkCooldown) {
    const cd = evaluateCooldown(args.force);
    writeOutput({ ok: true, mode: "COOLDOWN_CHECK", ...cd });
    return;
  }

  if (args.blocked) {
    saveMonitorState({ lastBlockedAt: new Date().toISOString(), lastBlockType: args.blockType || "SHIELD_CHALLENGE", lastBlockReason: args.reason || "拦截" }, args.dryRun);
    if (!args.dryRun) fs.writeFileSync(mdFilePath, buildBlockedMarkdown(dateLabel, args.reason), "utf8");
    const out = { ok: true, mode: "BLOCKED", dryRun: args.dryRun, date: dateLabel, markdownPath: mdFilePath, reason: args.reason };
    out.alert = await triggerPriceAlertIfNeeded(out, args);
    writeOutput(out);
    return;
  }

  const existing = loadExistingData();
  const { campaigns: baseCampaigns, manualIds } = mergeCampaigns(existing.campaigns);
  const watchlist = mergeWatchlist(existing.watchlist);

  // 分支 2：仅迁移结构（同步刷新活动日历、快照活动标签及各商品关联活动窗口）
  if (args.migrate) {
    const reports = sortReportsDesc(existing.reports).map((r) => ({
      ...r,
      campaignTags: campaignsOnDay(baseCampaigns, r.date).map((c) => c.name),
      items: Array.isArray(r.items)
        ? r.items.map((it) => ({
            ...it,
            ...matchItemCampaigns(it, baseCampaigns, r.date)
          }))
        : []
    }));
    if (!args.dryRun) fs.writeFileSync(DATA_JS_PATH, serializeDataJs({ reports, campaigns: baseCampaigns, watchlist }), "utf8");
    writeOutput({
      ok: true,
      mode: "MIGRATE",
      dryRun: args.dryRun,
      snapshots: reports.length,
      days: countDays(reports),
      campaigns: baseCampaigns.length,
      watchlist: watchlist.map((w) => w.itemId),
      dataJsPath: DATA_JS_PATH
    });
    return;
  }

  if (!args.input) {
    console.error("错误：请通过 --input <采集结果.json> 指定采集文件，或使用 --blocked / --migrate。");
    process.exit(1);
  }

  const captured = parseInputJson(args.input);
  if (captured.status && captured.status !== "OK") {
    const reason = captured.reason || `采集状态异常：${captured.status}`;
    saveMonitorState({ lastBlockedAt: new Date().toISOString(), lastBlockType: captured.blockType || captured.status, lastBlockReason: reason }, args.dryRun);
    if (!args.dryRun) fs.writeFileSync(mdFilePath, buildBlockedMarkdown(dateLabel, reason), "utf8");
    const out = { ok: true, mode: captured.status, dryRun: args.dryRun, date: dateLabel, markdownPath: mdFilePath, reason };
    out.alert = await triggerPriceAlertIfNeeded(out, args);
    writeOutput(out);
    return;
  }

  // 自动检测页面活动并同步更新活动日历
  const curDay = dayKey(dateLabel);
  const { campaigns, campaignUpdates } = autoSyncCampaigns(baseCampaigns, captured, dateLabel, manualIds);

  // 基准快照：同时间戳之外、时间早于本次的最近一次快照
  const newTs = parseDateLabel(dateLabel);
  const others = sortReportsDesc(existing.reports.filter((r) => r.date !== dateLabel));
  const baselineReport = others.find((r) => parseDateLabel(r.date) < newTs) || null;

  const prevPriceMap = new Map();
  const prevDisplayMap = new Map();
  const prevBeforeFirstMap = new Map();
  for (const prev of baselineReport?.items || []) {
    const p = itemActivityPrice(prev);
    const bf = itemBeforeFirstOrderPrice(prev);
    if (prev.itemId && p !== null) prevPriceMap.set(String(prev.itemId), p);
    if (prev.itemId && typeof prev.displayPrice === "number") prevDisplayMap.set(String(prev.itemId), round2(prev.displayPrice));
    if (prev.itemId && bf !== null) prevBeforeFirstMap.set(String(prev.itemId), bf);
  }

  // 半截加载与图片/价格强校验保护：若开启 --protect-partial 且商品数不足或大面积缺图/缺价，拒绝覆盖 data.js
  const rawItemsList = Array.isArray(captured.items) ? captured.items : [];
  const rawCount = rawItemsList.length;
  const baseCount = baselineReport?.items?.length || 0;
  if (args.protectPartial && baseCount >= 80 && rawCount < Math.floor(baseCount * 0.5)) {
    const reason = `疑似页面半截加载或限流（本次仅采集到 ${rawCount} 款，低于上次基准 ${baseCount} 款的 50%），已阻止覆盖 data.js`;
    if (!args.dryRun) fs.writeFileSync(mdFilePath, buildBlockedMarkdown(dateLabel, reason), "utf8");
    const out = { ok: true, mode: "PARTIAL_LOAD", dryRun: args.dryRun, date: dateLabel, totalItems: rawCount, baselineItems: baseCount, markdownPath: mdFilePath, reason };
    out.alert = await triggerPriceAlertIfNeeded(out, args);
    writeOutput(out);
    return;
  }

  const rawMissingImg = rawItemsList.filter((x) => !x.imageUrl).length;
  const rawMissingPrice = rawItemsList.filter((x) => typeof x.displayPrice !== "number" || !(x.displayPrice > 0)).length;
  if (args.protectPartial && rawCount >= 20 && (rawMissingImg > Math.ceil(rawCount * 0.15) || rawMissingPrice > Math.ceil(rawCount * 0.1))) {
    const reason = `图片与价格核验未通过（共 ${rawCount} 款，缺主图 ${rawMissingImg} 款、缺价格 ${rawMissingPrice} 款），已阻止覆盖 data.js`;
    if (!args.dryRun) fs.writeFileSync(mdFilePath, buildBlockedMarkdown(dateLabel, reason), "utf8");
    const out = { ok: true, mode: "VERIFY_FAILED", dryRun: args.dryRun, date: dateLabel, totalItems: rawCount, missingImageCount: rawMissingImg, missingPriceCount: rawMissingPrice, markdownPath: mdFilePath, reason };
    out.alert = await triggerPriceAlertIfNeeded(out, args);
    writeOutput(out);
    return;
  }

  const detailVerifyMap = new Map();
  if (args.detailVerify) {
    try {
      const dvRaw = fs.existsSync(args.detailVerify)
        ? parseInputJson(args.detailVerify)
        : JSON.parse(args.detailVerify);
      const dvArr = Array.isArray(dvRaw) ? dvRaw : dvRaw && dvRaw.itemId ? [dvRaw] : Object.values(dvRaw || {});
      for (const rec of dvArr) {
        if (rec && rec.itemId && typeof rec.verifiedCheckoutPrice === "number" && rec.verifiedCheckoutPrice > 0) {
          detailVerifyMap.set(String(rec.itemId), rec);
        }
      }
    } catch {
      // 忽略无效的 --detail-verify 传参，不影响主流程
    }
  }

  const normalizedItems = [];
  const rises = [];
  const drops = [];
  const added = [];
  let unchangedCount = 0;
  const currentIdSet = new Set();

  for (const raw of Array.isArray(captured.items) ? captured.items : []) {
    const itemId = String(raw.itemId || "").trim();
    if (!itemId || currentIdSet.has(itemId)) continue;
    currentIdSet.add(itemId);

    const displayPrice = typeof raw.displayPrice === "number" ? round2(raw.displayPrice) : null;
    const coinDiscount = typeof raw.coinDiscount === "number" ? round2(raw.coinDiscount) : 0;
    const redPacketDiscount = typeof raw.redPacketDiscount === "number" ? round2(raw.redPacketDiscount) : 0;
    const firstOrderDiscount = inferFirstOrderDiscount({ ...raw, displayPrice, coinDiscount, redPacketDiscount });
    const noCoinPrice =
      typeof raw.noCoinPrice === "number"
        ? round2(raw.noCoinPrice)
        : displayPrice !== null
          ? round2(displayPrice + coinDiscount)
          : typeof raw.netPrice === "number"
            ? round2(raw.netPrice)
            : null;
    // 默认保留首单礼金（不把首单礼金加回去）
    const activityPrice =
      displayPrice !== null
        ? round2(displayPrice + coinDiscount + redPacketDiscount)
        : noCoinPrice;
    // 排除首单礼金后的优惠前日常标价（供单独选择对比）
    const beforeFirstOrderPrice =
      typeof raw.beforeFirstOrderPrice === "number" && raw.beforeFirstOrderPrice > 0
        ? round2(raw.beforeFirstOrderPrice)
        : activityPrice !== null
          ? round2(activityPrice + firstOrderDiscount)
          : null;
    const originPrice = typeof raw.originPrice === "number" ? round2(raw.originPrice) : null;
    const firstOrderPromo =
      raw.firstOrderPromo ||
      (firstOrderDiscount > 0 ? `首单礼金¥${firstOrderDiscount}` : "");
    const activityTag = inferActivityTag({ ...raw, firstOrderPromo });

    let priceDiff = null;
    let displayPriceDiff = null;
    let prevActivityPrice = null;
    let diffNote = "";
    if (prevDisplayMap.has(itemId) && displayPrice !== null) {
      displayPriceDiff = round2(displayPrice - prevDisplayMap.get(itemId));
    }
    if (prevPriceMap.has(itemId) && activityPrice !== null) {
      prevActivityPrice = prevPriceMap.get(itemId);
      priceDiff = round2(activityPrice - prevActivityPrice);
      const prevBf = prevBeforeFirstMap.get(itemId);
      if (priceDiff !== 0 && typeof prevBf === "number" && beforeFirstOrderPrice !== null) {
        const bfDiff = round2(beforeFirstOrderPrice - prevBf);
        if (Math.abs(bfDiff) < 0.01) {
          diffNote = `优惠前标价保持 ${formatMoney(beforeFirstOrderPrice)} 不变（差价来自首单礼金变动）`;
        }
      }
      const rec = { ...raw, itemId, displayPrice, displayPriceDiff, firstOrderDiscount, firstOrderPromo, noCoinPrice, activityPrice, beforeFirstOrderPrice, prevActivityPrice, priceDiff, activityTag, diffNote };
      if (priceDiff > 0) rises.push(rec);
      else if (priceDiff < 0) drops.push(rec);
      else unchangedCount++;
    } else if (baselineReport) {
      added.push({ ...raw, itemId, displayPrice, firstOrderDiscount, activityPrice, beforeFirstOrderPrice, activityTag });
    }

    normalizedItems.push({
      itemId,
      imageUrl: String(raw.imageUrl || ""),
      title: String(raw.title || ""),
      salesText: String(raw.salesText || ""),
      rawPriceText: String(raw.rawPriceText || ""),
      displayPrice,
      displayPriceDiff,
      coinDiscount,
      redPacketDiscount,
      firstOrderDiscount,
      noCoinPrice,
      netPrice: noCoinPrice,
      activityPrice,
      beforeFirstOrderPrice,
      originPrice,
      activityTag,
      rankBadge: String(raw.rankBadge || ""),
      ...(() => {
        const dv = detailVerifyMap.get(itemId);
        const verifiedCheckoutPrice = dv ? round2(dv.verifiedCheckoutPrice) : (typeof raw.verifiedCheckoutPrice === "number" ? round2(raw.verifiedCheckoutPrice) : null);
        const estimatedPromoPrice = typeof raw.estimatedPromoPrice === "number" ? round2(raw.estimatedPromoPrice) : null;
        const needsPromoCalc = Boolean(raw.needsPromoCalc);
        const priceSource = verifiedCheckoutPrice !== null
          ? String(dv?.priceSource || raw.priceSource || "详情/结算实测")
          : (raw.priceSource || (needsPromoCalc ? "规则推算" : "列表实测"));
        const promoCalcNote = dv?.verifiedDetailNote
          ? String(dv.verifiedDetailNote)
          : String(raw.promoCalcNote || "");
        const effectivePromoPrice = verifiedCheckoutPrice ?? estimatedPromoPrice ?? activityPrice;
        return { needsPromoCalc, estimatedPromoPrice, verifiedCheckoutPrice, effectivePromoPrice, priceSource, promoCalcNote };
      })(),
      ...matchItemCampaigns({ activityTag, firstOrderPromo, platformPromo: raw.platformPromo, cardActivities: raw.cardActivities }, campaigns, dateLabel),
      firstOrderPromo: String(firstOrderPromo || ""),
      platformPromo: String(raw.platformPromo || ""),
      priceDiff
    });
  }

  drops.sort((a, b) => a.priceDiff - b.priceDiff);
  rises.sort((a, b) => b.priceDiff - a.priceDiff);

  const removed = [];
  for (const prev of baselineReport?.items || []) {
    const id = String(prev.itemId || "");
    if (id && !currentIdSet.has(id)) removed.push({ itemId: id, title: prev.title || "", activityPrice: itemActivityPrice(prev) });
  }

  STORE_LABEL = String(MONITOR_CONFIG.storeName || "").trim() || captured.store || DEFAULT_STORE;
  const newReport = {
    date: dateLabel,
    store: STORE_LABEL,
    sourceUrl: captured.url || DEFAULT_SOURCE_URL,
    campaignTags: campaignsOnDay(campaigns, dateLabel).map((c) => c.name),
    redPacketInfo: captured.redPacketInfo || { detected: false, amount: 0, text: "" },
    promos: Array.isArray(captured.promos) ? captured.promos : [],
    items: normalizedItems
  };

  const nextReports = sortReportsDesc([newReport, ...others]).map((r) =>
    r === newReport ? r : { ...r, campaignTags: campaignsOnDay(campaigns, r.date).map((c) => c.name) }
  );

  const history = buildHistory(nextReports);
  const statsMap = new Map();
  for (const it of normalizedItems) statsMap.set(it.itemId, itemHistoryStats(history.get(it.itemId), newTs, it.activityPrice));

  const verification = {
    totalItems: normalizedItems.length,
    validImageCount: normalizedItems.filter((x) => Boolean(x.imageUrl)).length,
    missingImageCount: normalizedItems.filter((x) => !x.imageUrl).length,
    rescuedImageCount: captured.verification?.rescuedImageCount ?? 0,
    validPriceCount: normalizedItems.filter((x) => typeof x.displayPrice === "number" && x.displayPrice > 0).length,
    missingPriceCount: normalizedItems.filter((x) => typeof x.displayPrice !== "number" || !(x.displayPrice > 0)).length,
    priceDomMatchedCount: captured.verification?.priceDomMatchedCount ?? normalizedItems.length,
    badgeCardsFiltered: captured.verification?.badgeCardsFiltered ?? 0,
    firstOrderCount: normalizedItems.filter((x) => x.firstOrderDiscount > 0).length,
    coreSkuCheck: captured.verification?.coreSkuCheck || []
  };

  const mdContent = buildSuccessMarkdown({
    dateLabel,
    baselineDate: baselineReport ? baselineReport.date : "",
    sourceUrl: newReport.sourceUrl,
    promos: newReport.promos,
    redPacketInfo: newReport.redPacketInfo,
    campaignUpdates,
    items: normalizedItems,
    rises,
    drops,
    added,
    removed,
    unchangedCount,
    statsMap,
    campaigns,
    watchlist,
    totalDays: countDays(nextReports),
    totalSnapshots: nextReports.length,
    verification,
    excludeCoin: args.noCoin
  });

  if (!args.dryRun) {
    fs.writeFileSync(DATA_JS_PATH, serializeDataJs({ reports: nextReports, campaigns, watchlist }), "utf8");
    fs.writeFileSync(mdFilePath, mdContent, "utf8");
    saveMonitorState({ lastSuccessAt: new Date().toISOString(), lastSuccessDate: dateLabel, lastBlockType: "", lastBlockReason: "" }, false);
    if (args.cleanup && fs.existsSync(args.input)) fs.unlinkSync(args.input);
  }

  const ov = campaignOverview(campaigns, dateLabel);
  const itemById = new Map(normalizedItems.map((x) => [x.itemId, x]));
  const watchOriginMap = new Map(watchlist.filter((w) => typeof w.originPrice === "number" && w.originPrice > 0).map((w) => [w.itemId, w.originPrice]));
  const briefChange = (x) => {
    const st = statsMap.get(x.itemId);
    const disc = calcDiscountInfo(x, st?.sAll?.max, watchOriginMap.get(x.itemId), args.noCoin);
    return {
      itemId: x.itemId,
      title: x.title.slice(0, 36),
      hasImage: Boolean(x.imageUrl),
      rawPriceText: x.rawPriceText || "",
      displayPrice: args.noCoin ? x.noCoinPrice : x.displayPrice,
      displayPriceDiff: x.displayPriceDiff,
      firstOrderDiscount: x.firstOrderDiscount,
      coinDiscount: args.noCoin ? 0 : x.coinDiscount,
      ...(args.noCoin ? { rawCoinDiscount: x.coinDiscount } : {}),
      prevActivityPrice: x.prevActivityPrice,
      activityPrice: x.activityPrice,
      beforeFirstOrderPrice: x.beforeFirstOrderPrice,
      priceDiff: x.priceDiff,
      discountType: disc.discountType,
      foldText: disc.foldText,
      activityWindow: x.activityWindow || "",
      specificActivities: x.specificActivities || [],
      activitySummary: x.activitySummary || "无活动日常款",
      priceSource: x.priceSource || "列表实测",
      estimatedPromoPrice: x.estimatedPromoPrice ?? null,
      verifiedCheckoutPrice: x.verifiedCheckoutPrice ?? null,
      promoCalcNote: x.promoCalcNote || "",
      flags: st?.flags || [],
      ...(x.diffNote ? { diffNote: x.diffNote } : {})
    };
  };
  const watchlistSummary = watchlist.map((w) => {
    const x = itemById.get(w.itemId);
    if (!x) return { itemId: w.itemId, note: w.note, missing: true };
    const st = statsMap.get(x.itemId);
    const disc = calcDiscountInfo(x, st?.sAll?.max, w.originPrice, args.noCoin);
    return {
      itemId: x.itemId,
      note: w.note,
      title: x.title.slice(0, 32),
      hasImage: Boolean(x.imageUrl),
      rawPriceText: x.rawPriceText || "",
      originPrice: w.originPrice ?? x.originPrice ?? null,
      displayPrice: args.noCoin ? x.noCoinPrice : x.displayPrice,
      displayPriceDiff: x.displayPriceDiff,
      firstOrderDiscount: x.firstOrderDiscount,
      coinDiscount: args.noCoin ? 0 : x.coinDiscount,
      ...(args.noCoin ? { rawCoinDiscount: x.coinDiscount } : {}),
      activityPrice: x.activityPrice,
      beforeFirstOrderPrice: x.beforeFirstOrderPrice,
      priceDiff: x.priceDiff,
      discountType: disc.discountType,
      foldText: disc.foldText,
      range7: st?.s7 ? `${formatMoney(st.s7.min)}~${formatMoney(st.s7.max)}${st.insufficient7 ? "(不足7天)" : ""}` : "-",
      range30: st?.s30 ? `最低${formatMoney(st.s30.min)}/均${formatMoney(st.s30.avg)}${st.insufficient30 ? "(不足30天)" : ""}` : "-",
      activityWindow: x.activityWindow || "",
      specificActivities: x.specificActivities || [],
      activitySummary: x.activitySummary || "无活动日常款",
      priceSource: x.priceSource || "列表实测",
      estimatedPromoPrice: x.estimatedPromoPrice ?? null,
      verifiedCheckoutPrice: x.verifiedCheckoutPrice ?? null,
      promoCalcNote: x.promoCalcNote || "",
      rankBadge: x.rankBadge || "",
      flags: st?.flags || []
    };
  });

  const summaryOut = {
    ok: true,
    mode: "OK",
    dryRun: args.dryRun,
    excludeCoin: args.noCoin,
    date: dateLabel,
    baselineDate: baselineReport ? baselineReport.date : null,
    totalItems: normalizedItems.length,
    risesCount: rises.length,
    dropsCount: drops.length,
    unchangedCount,
    addedCount: added.length,
    removedCount: removed.length,
    newLow7Count: normalizedItems.filter((x) => statsMap.get(x.itemId)?.flags.includes("创近7天新低")).length,
    newLow30Count: normalizedItems.filter((x) => statsMap.get(x.itemId)?.flags.includes("创近30天新低")).length,
    totalDays: countDays(nextReports),
    totalSnapshots: nextReports.length,
    verification,
    promoVerifySummary: {
      fallbackMode: MONITOR_CONFIG.promoFallback?.mode || "hybrid",
      needsPromoCalcCount: normalizedItems.filter((x) => Boolean(x.needsPromoCalc)).length,
      estimatedCount: normalizedItems.filter((x) => x.priceSource === "规则推算").length,
      verifiedCoreCount: normalizedItems.filter((x) => /详情|结算/.test(x.priceSource || "")).length,
      coreNeedsVerifyIds: captured.verification?.coreNeedsVerifyIds || []
    },
    redPacketInfo: newReport.redPacketInfo,
    promos: newReport.promos,
    campaignUpdates,
    currentCampaigns: ov.current.map((c) => ({ id: c.id, name: c.name, startDate: c.startDate, endDate: c.endDate, startTime: c.startTime || "", endTime: c.endTime || "", timeText: c.timeText || "", window: formatCampaignWindow(c), level: c.level, rules: c.rules, source: c.source })),
    campaignSyncSummary: (() => {
      const watchSet = new Set(watchlist.map((w) => String(w.itemId)));
      const map = new Map();
      for (const it of normalizedItems) {
        for (const lc of it.linkedCampaigns || []) {
          if (!map.has(lc.id)) map.set(lc.id, { ...lc, itemCount: 0, coreSkuCount: 0 });
          const rec = map.get(lc.id);
          rec.itemCount += 1;
          if (watchSet.has(it.itemId)) rec.coreSkuCount += 1;
        }
      }
      return [...map.values()];
    })(),
    nextCampaign: ov.next
      ? {
          id: ov.next.id,
          name: ov.next.name,
          startDate: ov.next.startDate,
          endDate: ov.next.endDate,
          startTime: ov.next.startTime || "",
          endTime: ov.next.endTime || "",
          window: formatCampaignWindow(ov.next),
          daysUntil: dayDiff(curDay, ov.next.startDate),
          level: ov.next.level,
          rules: ov.next.rules,
          source: ov.next.source
        }
      : null,
    topDrops: drops.slice(0, 8).map(briefChange),
    topRises: rises.slice(0, 8).map(briefChange),
    watchlistSummary,
    dataJsPath: DATA_JS_PATH,
    markdownPath: mdFilePath
  };
  summaryOut.alert = await triggerPriceAlertIfNeeded(summaryOut, args);
  writeOutput(summaryOut);
}

main();
