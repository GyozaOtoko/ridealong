// Ridealong car viewer. Runs inside the app's own web view; the app fills in
// window.RIDEALONG = { supabaseUrl, supabaseKey, deviceId, deviceSecret, channelKey }.
// New previews are announced over Supabase Realtime (only a version number is sent),
// then fetched with this phone's secret. A slow check every 60 s covers a dropped socket.
(function (root) {
  "use strict";

  function createViewer(opts) {
    const cfg = opts.config;
    const doFetch = opts.fetch;
    const Socket = opts.WebSocket;
    const later = opts.setTimeout;
    const cancel = opts.clearTimeout;
    const render = opts.render;        // render({kind: 'preview'|'status', ...})
    const base = cfg.supabaseUrl.replace(/\/+$/, "");
    let version = null;
    let socket = null;
    let heartbeat = null;
    let backoff = 1000;
    let ref = 0;
    let stopped = false;
    let inFlight = false;
    let again = false;
    let expiryTimer = null;

    // Take a preview off the screen when it expires, even if nothing new arrives.
    function scheduleExpiry(p) {
      if (expiryTimer !== null) { cancel(expiryTimer); expiryTimer = null; }
      const ms = Date.parse(p.expires_at) - (opts.now ? opts.now() : Date.now());
      if (!Number.isFinite(ms)) return;
      const shown = p.version;
      expiryTimer = later(() => {
        expiryTimer = null;
        if (version === shown) render({ kind: "welcome" });
      }, Math.max(0, ms));
    }

    async function fetchLatest() {
      if (inFlight) { again = true; return; }
      inFlight = true;
      try {
        const res = await doFetch(`${base}/rest/v1/rpc/get_latest_preview`, {
          method: "POST",
          headers: { apikey: cfg.supabaseKey, "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({ p_device_id: cfg.deviceId, p_secret: cfg.deviceSecret, p_since: version }),
          cache: "no-store",
          credentials: "omit",
          referrerPolicy: "no-referrer",
        });
        if (!res.ok) {
          const text = await res.text();
          if (/unknown device/i.test(text)) render({ kind: "status", text: "This phone isn't set up yet. Open Ridealong on your phone first." });
          else if (version === null) render({ kind: "status", text: "Can't reach Ridealong right now. Retrying…" });
          return;
        }
        const rows = await res.json();
        if (Array.isArray(rows) && rows.length > 0) {
          version = rows[0].version;
          render({ kind: "preview", preview: rows[0] });
          scheduleExpiry(rows[0]);
        } else if (version === null) {
          render({ kind: "welcome" });
        }
      } catch (e) {
        if (version === null) render({ kind: "status", text: "Can't reach Ridealong right now. Retrying…" });
      } finally {
        inFlight = false;
        if (again) { again = false; fetchLatest(); }
      }
    }

    function send(msg) {
      if (socket && socket.readyState === 1) socket.send(JSON.stringify(msg));
    }

    function connect() {
      if (stopped) return;
      const wsBase = base.replace(/^http/, "ws");
      const url = `${wsBase}/realtime/v1/websocket?apikey=${encodeURIComponent(cfg.supabaseKey)}&vsn=1.0.0`;
      socket = new Socket(url);
      const topic = `realtime:ridealong:${cfg.channelKey}`;
      socket.onopen = () => {
        backoff = 1000;
        send({ topic, event: "phx_join", ref: String(++ref),
               payload: { config: { broadcast: { self: false, ack: false }, presence: { key: "" }, private: false } } });
        heartbeat = setIntervalSafe(() => send({ topic: "phoenix", event: "heartbeat", payload: {}, ref: String(++ref) }), 25000);
        fetchLatest(); // catch anything sent while we were away
      };
      socket.onmessage = (ev) => {
        let msg;
        try { msg = JSON.parse(ev.data); } catch { return; }
        if (msg && msg.topic === topic && msg.event === "broadcast" &&
            msg.payload && msg.payload.event === "preview") {
          const v = msg.payload.payload && msg.payload.payload.version;
          if (v && v !== version) fetchLatest();
        }
      };
      socket.onclose = () => {
        stopHeartbeat();
        if (stopped) return;
        later(connect, backoff);
        backoff = Math.min(backoff * 2, 30000);
      };
      socket.onerror = () => { try { socket.close(); } catch {} };
    }

    // setInterval built from setTimeout so tests can drive time.
    function setIntervalSafe(fn, ms) {
      const h = { id: null };
      const tick = () => { fn(); h.id = later(tick, ms); };
      h.id = later(tick, ms);
      return h;
    }
    function stopHeartbeat() { if (heartbeat) { cancel(heartbeat.id); heartbeat = null; } }

    let poller = null;
    return {
      start() {
        render({ kind: "status", text: "Loading…" });
        fetchLatest();
        connect();
        poller = setIntervalSafe(fetchLatest, 60000);
      },
      stop() {
        stopped = true;
        stopHeartbeat();
        if (poller) cancel(poller.id);
        if (socket) try { socket.close(); } catch {}
      },
      get version() { return version; },
    };
  }

  // HTML previews may run their own scripts, but in a sealed frame: "allow-scripts" without
  // "allow-same-origin" keeps them away from this page and its device secret, and the policy
  // below blocks network requests, outside scripts and nested frames. It must come first in
  // the page, so nothing in the preview can run before it. Never add "allow-same-origin".
  const HTML_SANDBOX = "allow-scripts";
  const HTML_POLICY = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; " +
    "img-src blob: data: https:; font-src data: https:; media-src blob: data:; base-uri 'none'; form-action 'none'";
  function sealedPage(html) {
    return `<!doctype html><meta http-equiv="Content-Security-Policy" content="${HTML_POLICY}">${html}`;
  }

  root.createRidealongViewer = createViewer;
  if (typeof module !== "undefined") module.exports = { createViewer, sealedPage, HTML_SANDBOX };

  // ---- Page glue (skipped under tests) ----
  if (typeof document === "undefined" || !root.RIDEALONG) return;
  const stage = document.getElementById("stage");
  const bar = document.getElementById("bar");
  const titleEl = document.getElementById("title");
  const ageEl = document.getElementById("age");
  let objectUrl = null;
  let createdAt = null;
  // Set after a preview froze the viewer: show that one without scripts, so it can't do it again.
  let stillNext = root.RIDEALONG.still === true;
  let stillVersion = null;

  function status(text) {
    bar.hidden = true;
    const p = document.createElement("p");
    p.className = "status";
    p.textContent = text;
    stage.replaceChildren(p);
  }
  function welcome() {
    bar.hidden = true;
    const box = document.createElement("div");
    box.className = "welcome";
    const h = document.createElement("h1"); h.textContent = "Ridealong is ready";
    const p = document.createElement("p"); p.textContent = "Ask your AI agent to show you something. It will appear here when you're parked.";
    box.append(h, p);
    stage.replaceChildren(box);
  }
  function toBlob(data, mime) {
    const bin = atob(data); const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: mime });
  }
  function show(p) {
    if (objectUrl) { URL.revokeObjectURL(objectUrl); objectUrl = null; }
    if (stillNext) { stillNext = false; stillVersion = p.version; }
    const still = p.version === stillVersion;
    let node;
    if (p.type === "image" && p.data) {
      objectUrl = URL.createObjectURL(toBlob(p.data, p.mime || "image/png"));
      node = document.createElement("img"); node.alt = p.title || "Preview"; node.src = objectUrl;
    } else if (p.type === "html" && p.html) {
      node = document.createElement("iframe"); node.setAttribute("sandbox", still ? "" : HTML_SANDBOX);
      node.srcdoc = sealedPage(p.html);
    } else if (p.type === "link" && still) {
      status("This page stopped responding, so it was closed."); return;
    } else if (p.type === "link" && /^https:\/\//.test(p.url || "")) {
      node = document.createElement("iframe");
      node.setAttribute("sandbox", "allow-scripts allow-same-origin");
      node.referrerPolicy = "no-referrer"; node.src = p.url;
    } else { status("This preview can't be shown."); return; }
    stage.replaceChildren(node);
    titleEl.textContent = (p.title || "") + (still && p.type === "html" ? " (still view: it stopped responding)" : "");
    createdAt = new Date(p.created_at);
    bar.hidden = false;
    tick();
  }
  function tick() {
    if (!createdAt) { ageEl.textContent = ""; return; }
    const mins = Math.max(0, Math.round((Date.now() - createdAt.getTime()) / 60000));
    ageEl.textContent = mins === 0 ? "just now" : `${mins} min ago`;
  }
  setInterval(tick, 30000);

  const viewer = createViewer({
    config: root.RIDEALONG,
    fetch: root.fetch.bind(root),
    WebSocket: root.WebSocket,
    setTimeout: root.setTimeout.bind(root),
    clearTimeout: root.clearTimeout.bind(root),
    render: (r) => (r.kind === "preview" ? show(r.preview) : r.kind === "welcome" ? welcome() : status(r.text)),
  });
  viewer.start();
  root.RIDEALONG = undefined; // the secret now lives only inside the viewer
})(typeof window !== "undefined" ? window : globalThis);
