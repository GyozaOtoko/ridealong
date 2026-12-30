import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { POST as mcp } from "../api/mcp.js";
import { setRpcForTests, RpcError } from "../lib/rpc.js";
import { buildPush, InputError } from "../lib/preview.js";

const TOKEN = "t".repeat(64);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]).toString("base64");
let pushes, tokenGood;

beforeEach(() => {
  process.env.BASE_URL = "https://ridealong.test";
  pushes = [];
  tokenGood = true;
  setRpcForTests(async (fn, args) => {
    if (fn === "oauth_check_access") return args.p_access_token === TOKEN;
    if (fn === "push_preview") {
      if (!tokenGood) throw new RpcError(401, "invalid_token");
      pushes.push(args);
      return [{ version: "v1", expires_at: "2026-12-24T07:00:00Z" }];
    }
    throw new Error("unexpected " + fn);
  });
});

const rpcCall = async (method, params) => {
  const res = await mcp(new Request("https://ridealong.test/mcp", {
    method: "POST",
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 7, method, params }),
  }));
  return { status: res.status, headers: res.headers, body: res.status === 200 ? await res.json() : null };
};

test("tools/list offers show_preview", async () => {
  const { body } = await rpcCall("tools/list", {});
  assert.equal(body.result.tools.length, 1);
  const t = body.result.tools[0];
  assert.equal(t.name, "show_preview");
  assert.deepEqual(t.inputSchema.properties.type.enum, ["html", "image", "link"]);
  assert.equal(t.annotations.readOnlyHint, false);
});

test("show_preview sends an html page to this agent's phone", async () => {
  const { body } = await rpcCall("tools/call", { name: "show_preview", arguments: { type: "html", title: "Logo, option 2", html: "<svg></svg>" } });
  assert.equal(body.result.isError, undefined);
  assert.match(body.result.content[0].text, /Showing "Logo, option 2" on Ridealong/);
  assert.equal(pushes[0].p_access_token, TOKEN);
  assert.equal(pushes[0].p_type, "html");
  assert.equal(pushes[0].p_html, "<svg></svg>");
  assert.equal(pushes[0].p_ttl_seconds, 3600);
});

test("show_preview takes images and links", async () => {
  await rpcCall("tools/call", { name: "show_preview", arguments: { type: "image", image_base64: "data:image/png;base64," + PNG, minutes: 5 } });
  assert.equal(pushes[0].p_mime, "image/png");
  assert.equal(pushes[0].p_data, PNG);
  assert.equal(pushes[0].p_ttl_seconds, 300);
  await rpcCall("tools/call", { name: "show_preview", arguments: { type: "link", url: "https://example.com/page" } });
  assert.equal(pushes[1].p_url, "https://example.com/page");
});

test("bad arguments come back as a tool error the agent can fix", async () => {
  for (const args of [{ type: "link", url: "http://example.com" }, { type: "image", image_base64: "aGVsbG8=" },
                      { type: "html", html: "" }, { type: "video" }, { type: "html", html: "x", minutes: 0 }]) {
    const { body } = await rpcCall("tools/call", { name: "show_preview", arguments: args });
    assert.equal(body.result.isError, true, JSON.stringify(args));
    assert.match(body.result.content[0].text, /^Not shown:/);
  }
  assert.equal(pushes.length, 0);
});

test("a token that was unlinked mid-call asks the agent to sign in again", async () => {
  tokenGood = false;
  const { status, headers } = await rpcCall("tools/call", { name: "show_preview", arguments: { type: "html", html: "<p>x</p>" } });
  assert.equal(status, 401);
  assert.match(headers.get("www-authenticate"), /invalid_token/);
});

test("preview checks", () => {
  assert.throws(() => buildPush({ type: "link", url: "https://u:p@example.com/" }), InputError);
  assert.equal(buildPush({ type: "html", html: "x", title: "a\nb" }).p_title, "a b");
  assert.equal(buildPush({ type: "html", html: "x", title: "t".repeat(200) }).p_title.length, 120);
});
