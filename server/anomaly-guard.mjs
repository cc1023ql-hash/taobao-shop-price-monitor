/**
 * 淘宝/天猫异常价熔断引擎（Anomaly Guard）
 * 目的：在登录态失效、风控降级（只展示原价）、页面未完全加载或接口/DOM 冲突时，
 * 拦截异常快照，标记为 SUSPECT_PRICE 或 BLOCKED，绝不污染历史价格主库。
 */

const round2 = (n) => (Number.isFinite(Number(n)) ? Number(Number(n).toFixed(2)) : null);

/**
 * 评估本次采集快照的健康度与异常情况
 * @param {object} payload 插件上传的原始快照
 * @param {Array<object>} prevValidRecords 上一次有效快照的价格记录（按 item_id）
 * @param {number} avgValidCount 该店历史有效快照的平均商品数
 */
export function evaluateSnapshotHealth(payload, prevValidRecords = [], avgValidCount = 0) {
  const diagnostics = {
    checks: [],
    itemCount: Array.isArray(payload.items) ? payload.items.length : 0,
    prevValidCount: prevValidRecords.length,
    avgValidCount: Math.round(avgValidCount),
    apiMatchedCount: 0,
    domConflictCount: 0,
    jumpUpCount: 0,
    jumpDownCount: 0,
    sameRatioJumpCount: 0,
    promoDisappearedCount: 0,
  };

  // 1. 显式风控 / 登录失效拦截
  if (payload.status === "BLOCKED" || payload.blockType) {
    return {
      status: "BLOCKED",
      healthScore: 0,
      reason: payload.reason || `检测到风控或登录拦截（${payload.blockType || "SHIELD"}）`,
      diagnostics,
    };
  }

  const items = Array.isArray(payload.items) ? payload.items : [];
  if (items.length === 0) {
    return {
      status: "SUSPECT_PRICE",
      healthScore: 10,
      reason: "未采集到任何商品数据，可能是页面未加载完成或已触发静默风控",
      diagnostics,
    };
  }

  let healthScore = 100;
  const reasons = [];

  // 2. 完整性检查：商品数骤降至历史均值的 70% 以下（仅在历史均值 >= 10 时启用）
  if (avgValidCount >= 10 && items.length < avgValidCount * 0.7) {
    healthScore -= 45;
    const msg = `商品数骤降（本次 ${items.length} 款，历史均值 ${Math.round(avgValidCount)} 款），疑似未翻页完全或被限流`;
    reasons.push(msg);
    diagnostics.checks.push({ name: "completeness", passed: false, detail: msg });
  } else {
    diagnostics.checks.push({ name: "completeness", passed: true, detail: `商品数正常（${items.length} 款）` });
  }

  // 3. API 与 DOM 交叉核验统计
  let zeroOrInvalidPriceCount = 0;
  for (const item of items) {
    const apiP = round2(item.apiPrice);
    const domP = round2(item.domPrice);
    const finalP = round2(item.finalPrice ?? item.domPrice ?? item.apiPrice);

    if (apiP !== null) diagnostics.apiMatchedCount += 1;
    if (!finalP || finalP <= 0) zeroOrInvalidPriceCount += 1;

    if (apiP !== null && domP !== null) {
      const diff = Math.abs(apiP - domP);
      const maxP = Math.max(apiP, domP, 1);
      if (diff > 0.5 && diff / maxP > 0.03) {
        diagnostics.domConflictCount += 1;
      }
    }
  }

  if (zeroOrInvalidPriceCount > items.length * 0.2) {
    healthScore -= 35;
    const msg = `超过 20% 商品缺失有效价格（${zeroOrInvalidPriceCount}/${items.length}），疑似 DOM 结构变化或价格未水合`;
    reasons.push(msg);
    diagnostics.checks.push({ name: "valid_price_ratio", passed: false, detail: msg });
  }

  if (items.length >= 5 && diagnostics.domConflictCount > items.length * 0.25) {
    healthScore -= 30;
    const msg = `接口价与页面渲染价大面积冲突（${diagnostics.domConflictCount}/${items.length} 款），疑似异步优惠未加载或页面异常`;
    reasons.push(msg);
    diagnostics.checks.push({ name: "api_dom_consistency", passed: false, detail: msg });
  } else {
    diagnostics.checks.push({
      name: "api_dom_consistency",
      passed: true,
      detail: `接口命中 ${diagnostics.apiMatchedCount} 款，冲突 ${diagnostics.domConflictCount} 款`,
    });
  }

  // 4. 群体性异常跳变检测（典型淘宝未登录/风控降级症状：全店同时失去优惠、集体回退原价）
  if (prevValidRecords.length >= 5) {
    const prevMap = new Map(prevValidRecords.map((r) => [String(r.item_id), r]));
    let compared = 0;
    const ratioBuckets = new Map();

    for (const item of items) {
      const prev = prevMap.get(String(item.itemId));
      const currPrice = round2(item.finalPrice ?? item.domPrice ?? item.apiPrice);
      if (!prev || !prev.final_price || !currPrice) continue;

      compared += 1;
      const ratio = (currPrice - prev.final_price) / prev.final_price;
      if (ratio > 0.08) {
        diagnostics.jumpUpCount += 1;
        // 统计相似涨价比例桶（精确到 5%），识别全店统一丢券/丢立减
        const bucket = Math.round(ratio * 20) * 5;
        ratioBuckets.set(bucket, (ratioBuckets.get(bucket) || 0) + 1);
      } else if (ratio < -0.08) {
        diagnostics.jumpDownCount += 1;
      }

      if (prev.activity_summary && !item.activitySummary) {
        diagnostics.promoDisappearedCount += 1;
      }
    }

    if (compared >= 5) {
      const upRate = diagnostics.jumpUpCount / compared;
      const maxSameBucket = Math.max(0, ...ratioBuckets.values());
      diagnostics.sameRatioJumpCount = maxSameBucket;
      const promoDropRate = diagnostics.promoDisappearedCount / compared;

      if (upRate >= 0.35 && (maxSameBucket / compared >= 0.25 || promoDropRate >= 0.35)) {
        healthScore -= 50;
        const msg = `触发群体异常涨价熔断：${diagnostics.jumpUpCount}/${compared} 款商品同时涨价且活动标签大面积消失，高度疑似未登录或风控降级回退原价`;
        reasons.push(msg);
        diagnostics.checks.push({ name: "collective_price_anomaly", passed: false, detail: msg });
      } else {
        diagnostics.checks.push({ name: "collective_price_anomaly", passed: true, detail: "未发现群体性风控回退原价特征" });
      }
    }
  }

  const finalStatus = healthScore < 65 ? "SUSPECT_PRICE" : "VALID";
  return {
    status: finalStatus,
    healthScore: Math.max(0, healthScore),
    reason: reasons.length > 0 ? reasons.join("；") : "全部核验通过",
    diagnostics,
  };
}
