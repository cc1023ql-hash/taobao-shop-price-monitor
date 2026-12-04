const DEFAULT_API_BASE = "http://127.0.0.1:18900";

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === "SYNC_SNAPSHOT") {
    chrome.storage.local.get(["apiBase"], async (cfg) => {
      const base = cfg.apiBase || DEFAULT_API_BASE;
      try {
        const res = await fetch(`${base}/api/sync`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(msg.payload),
        });
        const data = await res.json();
        sendResponse(data);
      } catch (err) {
        sendResponse({ ok: false, error: String(err?.message || err) });
      }
    });
    return true;
  }
});
