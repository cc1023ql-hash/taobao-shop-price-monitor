const API_BASE = "http://127.0.0.1:18900";

async function checkHealth() {
  const el = document.getElementById("health");
  try {
    const res = await fetch(`${API_BASE}/api/health`);
    if (res.ok) {
      el.className = "status ok";
      el.textContent = "✅ 本地数据与熔断服务运行中 (18900)";
      return;
    }
  } catch {
    // 忽略
  }
  el.className = "status err";
  el.textContent = "❌ 本地服务未启动，请先运行 start.bat";
}

document.getElementById("open-board").onclick = () => {
  chrome.tabs.create({ url: `${API_BASE}/` });
};

checkHealth();
