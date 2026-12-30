// Run: node --test test/   (Node 20+, no dependencies)
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { createViewer, sealedPage, HTML_SANDBOX } = require("../app/src/main/assets/viewer.js");

const cfg = { supabaseUrl: "https://proj.supabase.co/", supabaseKey: "sb_publishable_x",
  deviceId: "dev-1", deviceSecret: "s".repeat(64), channelKey: "abc" };

function harness(responses) {
  const timers = []; const renders = []; const calls = []; const sockets = [];
  class FakeSocket {
    constructor(url) { this.url = url; this.readyState = 0; this.sent = []; sockets.push(this); }
    send(s) { this.sent.push(JSON.parse(s)); }
    close() { this.readyState = 3; this.onclose && this.onclose(); }
    open() { this.readyState = 1; this.onopen(); }
    deliver(m) { this.onmessage({ data: JSON.stringify(m) }); }
  }
  const fetch = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    const r = responses.shift() ?? { status: 200, body: [] };
    return { ok: r.status < 300, status: r.status, json: async () => r.body, text: async () => JSON.stringify(r.body) };
  };
  const viewer = createViewer({
    config: cfg, fetch, WebSocket: FakeSocket,
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length - 1; },
    clearTimeout: (id) => { if (timers[id]) timers[id].fn = () => {}; },
    render: (r) => renders.push(r),
  });
  return { viewer, timers, renders, calls, sockets };
}
const flush = () => new Promise((r) => setImmediate(r));
const preview = (v) => ({ version: v, type: "html", title: "Logo", html: "<p>x</p>", created_at: "2026-12-24T05:00:00Z" });

test("asks for the preview with this phone's id and secret", async () => {
  const h = harness([{ status: 200, body: [preview("v1")] }]);
  h.viewer.start(); await flush();
  assert.equal(h.calls[0].url, "https://proj.supabase.co/rest/v1/rpc/get_latest_preview");
  assert.equal(h.calls[0].init.headers.apikey, "sb_publishable_x");
  assert.deepEqual(h.calls[0].body, { p_device_id: "dev-1", p_secret: cfg.deviceSecret, p_since: null });
  assert.equal(h.renders.at(-1).kind, "preview");
  assert.equal(h.viewer.version, "v1");
});

test("shows the welcome card when nothing has been sent", async () => {
  const h = harness([{ status: 200, body: [] }]);
  h.viewer.start(); await flush();
  assert.equal(h.renders.at(-1).kind, "welcome");
});

test("joins the phone's own channel and fetches on a new version", async () => {
  const h = harness([{ status: 200, body: [preview("v1")] }, { status: 200, body: [] }, { status: 200, body: [preview("v2")] }]);
  h.viewer.start(); await flush();
  const s = h.sockets[0];
  assert.match(s.url, /^wss:\/\/proj\.supabase\.co\/realtime\/v1\/websocket\?apikey=sb_publishable_x&vsn=1\.0\.0$/);
  s.open(); await flush();
  assert.equal(s.sent[0].event, "phx_join");
  assert.equal(s.sent[0].topic, "realtime:ridealong:abc");
  assert.equal(s.sent[0].payload.config.private, false);
  s.deliver({ topic: "realtime:ridealong:abc", event: "broadcast", payload: { event: "preview", payload: { version: "v2" } } });
  await flush();
  assert.equal(h.calls.at(-1).body.p_since, "v1");
  assert.equal(h.viewer.version, "v2");
});

test("ignores other channels and repeats of the current version", async () => {
  const h = harness([{ status: 200, body: [preview("v1")] }, { status: 200, body: [] }]);
  h.viewer.start(); await flush();
  h.sockets[0].open(); await flush();
  const before = h.calls.length;
  h.sockets[0].deliver({ topic: "realtime:ridealong:other", event: "broadcast", payload: { event: "preview", payload: { version: "x" } } });
  h.sockets[0].deliver({ topic: "realtime:ridealong:abc", event: "broadcast", payload: { event: "preview", payload: { version: "v1" } } });
  await flush();
  assert.equal(h.calls.length, before);
});

test("reconnects with a growing wait after the socket drops", async () => {
  const h = harness([]);
  h.viewer.start(); await flush();
  h.sockets[0].close();
  const waits = h.timers.filter((t) => t.ms !== 60000).map((t) => t.ms);
  assert.deepEqual(waits, [1000]);
  h.timers.at(-1).fn();
  assert.equal(h.sockets.length, 2);
  h.sockets[1].close();
  assert.equal(h.timers.at(-1).ms, 2000);
});

test("tells the driver when the phone isn't set up", async () => {
  const h = harness([{ status: 400, body: { message: "unknown device" } }]);
  h.viewer.start(); await flush();
  assert.match(h.renders.at(-1).text, /isn't set up/);
});

test("keeps a slow 60-second check as a backup", async () => {
  const h = harness([]);
  h.viewer.start(); await flush();
  assert.ok(h.timers.some((t) => t.ms === 60000));
});

test("takes a preview off the screen when it expires", async () => {
  const p = { ...preview("v1"), expires_at: "2099-01-01T00:00:00Z" };
  const h = harness([{ status: 200, body: [p] }]);
  h.viewer.start(); await flush();
  const t = h.timers.find((x) => x.ms > 0 && x.ms !== 60000 && x.ms !== 1000);
  assert.ok(t, "an expiry timer was set");
  t.fn();
  assert.equal(h.renders.at(-1).kind, "welcome");
});

test("runs html previews in a sealed frame", () => {
  assert.equal(HTML_SANDBOX, "allow-scripts"); // never with allow-same-origin
  const page = sealedPage("<!doctype html><html><head><script>x()</script></head></html>");
  assert.ok(page.startsWith('<!doctype html><meta http-equiv="Content-Security-Policy"'));
  assert.ok(page.indexOf("Content-Security-Policy") < page.indexOf("<script>"));
  const policy = page.match(/content="([^"]*)"/)[1];
  assert.match(policy, /default-src 'none'/);
  assert.doesNotMatch(policy, /connect-src|frame-src|unsafe-eval|script-src[^;]*https/);
});
