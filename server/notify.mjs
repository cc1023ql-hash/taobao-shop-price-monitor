import fs from "node:fs";
import path from "node:path";

const CONFIG_PATH = path.join(import.meta.dirname, "..", "data", "notify_config.json");

export function loadNotifyConfig() {
  try {
    if (fs.existsSync(CONFIG_PATH)) {
      return JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
    }
  } catch {
    // 忽略格式错误
  }
  return { enabled: false, webhookUrl: "", type: "feishu" };
}

/**
 * 发送 Webhook 通知（支持飞书 / 钉钉 / 企业微信文本消息）
 */
export async function sendAlert({ title, lines }) {
  const cfg = loadNotifyConfig();
  if (!cfg.enabled || !cfg.webhookUrl) {
    return { sent: false, reason: "未启用或未配置 Webhook" };
  }

  const text = `【淘宝价格雷达】${title}\n${lines.join("\n")}`;
  let body;
  if (cfg.type === "dingtalk" || cfg.type === "wecom") {
    body = JSON.stringify({ msgtype: "text", text: { content: text } });
  } else {
    // 默认飞书
    body = JSON.stringify({ msg_type: "text", content: { text } });
  }

  try {
    const res = await fetch(cfg.webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    });
    return { sent: res.ok, status: res.status };
  } catch (err) {
    return { sent: false, reason: String(err?.message || err) };
  }
}
