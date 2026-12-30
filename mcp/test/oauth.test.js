import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { GET as wellKnown } from "../api/well-known.js";
import { POST as register } from "../api/register.js";
import { GET as authGet, POST as authPost } from "../api/authorize.js";
import { POST as token } from "../api/token.js";
import { POST as mcp, GET as mcpGet } from "../api/mcp.js";
import { setRpcForTests, RpcError } from "../lib/rpc.js";
import { redirectMatches, resolveClient, safeMetadataUrl, s256, validRedirectUri } from "../lib/oauth.js";

const BASE = "https://ridealong.test";
const CB = "https://claude.ai/api/mcp/auth_callback";
const CID = "rl_" + "a".repeat(32);
const VERIFIER = "v".repeat(50);
const CHALLENGE = createHash("sha256").update(VERIFIER).digest("base64url");
const GOOD_TOKEN = "t".repeat(64);
let calls, clientName;

beforeEach(() => {
  process.env.BASE_URL = BASE;
  calls = [];
  clientName = "Claude";
  setRpcForTests(async (fn, args) => {
    calls.push({ fn, args });
    switch (fn) {
      case "oauth_get_client": return args.p_client_id === CID ? [{ client_name: clientName, redirect_uris: [CB, "http://localhost:3000/cb"] }] : [];
      case "oauth_register_client": return CID;
      case "oauth_link_with_code": return args.p_pairing_code.replace(/\s/g, "") === "ABCD2345" ? "auth-code-1" : null;
      case "oauth_exchange_code": return args.p_code === "auth-code-1" && args.p_challenge === CHALLENGE
        ? [{ access_token: GOOD_TOKEN, refresh_token: "r".repeat(64), expires_in: 3600 }] : [];
      case "oauth_refresh": return args.p_refresh_token === "r".repeat(64) ? [{ access_token: "n".repeat(64), refresh_token: "s".repeat(64), expires_in: 3600 }] : [];
      case "oauth_check_access": return args.p_access_token === GOOD_TOKEN;
      default: throw new Error("unexpected rpc " + fn);
    }
  });
});

const req = (path, init = {}) => new Request(BASE + path, init);
const authQuery = (over = {}) => "?" + new URLSearchParams({
  response_type: "code", client_id: CID, redirect_uri: CB, code_challenge: CHALLENGE,
  code_challenge_method: "S256", state: "xyz", resource: BASE + "/mcp", ...over,
});
const form = (obj) => ({ method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(obj).toString() });

test("metadata points agents to the sign-in", async () => {
  const prm = await (await wellKnown(req("/api/well-known?doc=resource"))).json();
  assert.equal(prm.resource, BASE + "/mcp");
  assert.deepEqual(prm.authorization_servers, [BASE]);
  const as = await (await wellKnown(req("/api/well-known?doc=server"))).json();
  assert.equal(as.issuer, BASE);
  assert.deepEqual(as.code_challenge_methods_supported, ["S256"]);
  assert.equal(as.client_id_metadata_document_supported, true);
  assert.equal(as.registration_endpoint, BASE + "/register");
});

test("the MCP endpoint asks for sign-in without a good token", async () => {
  const none = await mcp(req("/mcp", { method: "POST", body: "{}" }));
  assert.equal(none.status, 401);
  assert.match(none.headers.get("www-authenticate"), /resource_metadata="https:\/\/ridealong\.test\/\.well-known\/oauth-protected-resource\/mcp"/);
  const bad = await mcp(req("/mcp", { method: "POST", headers: { authorization: "Bearer nope" }, body: "{}" }));
  assert.equal(bad.status, 401);
  assert.match(bad.headers.get("www-authenticate"), /error="invalid_token"/);
  assert.equal((await mcpGet()).status, 405);
});

test("initialize and ping work with a good token", async () => {
  const call = (body) => mcp(req("/mcp", { method: "POST", headers: { authorization: `Bearer ${GOOD_TOKEN}`, "content-type": "application/json" }, body: JSON.stringify(body) }));
  const init = await (await call({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } })).json();
  assert.equal(init.result.protocolVersion, "2025-06-18");
  assert.equal(init.result.serverInfo.name, "ridealong");
  assert.equal((await call({ jsonrpc: "2.0", method: "notifications/initialized" })).status, 202);
  assert.deepEqual((await (await call({ jsonrpc: "2.0", id: 2, method: "ping" })).json()).result, {});
  const unknown = await (await call({ jsonrpc: "2.0", id: 3, method: "nope" })).json();
  assert.equal(unknown.error.code, -32601);
});

test("registration takes https or localhost addresses only", async () => {
  const good = await register(req("/register", { method: "POST", body: JSON.stringify({ client_name: "Claude", redirect_uris: [CB] }) }));
  assert.equal(good.status, 201);
  const body = await good.json();
  assert.equal(body.client_id, CID);
  assert.equal(body.token_endpoint_auth_method, "none");
  for (const uri of ["http://evil.example/cb", "javascript:alert(1)", "https://x.example/cb#frag", "https://u:p@x.example/"]) {
    const bad = await register(req("/register", { method: "POST", body: JSON.stringify({ redirect_uris: [uri] }) }));
    assert.equal(bad.status, 400, uri);
  }
});

test("the sign-in page refuses unknown agents and unknown return addresses without redirecting", async () => {
  const unknown = await authGet(req("/authorize" + authQuery({ client_id: "rl_" + "b".repeat(32) })));
  assert.equal(unknown.status, 400);
  assert.equal(unknown.headers.get("location"), null);
  const wrongCb = await authGet(req("/authorize" + authQuery({ redirect_uri: "https://evil.example/cb" })));
  assert.equal(wrongCb.status, 400);
  assert.equal(wrongCb.headers.get("location"), null);
});

test("the sign-in page sends errors back when the request itself is wrong", async () => {
  const noPkce = await authGet(req("/authorize" + authQuery({ code_challenge: "" })));
  assert.equal(noPkce.status, 302);
  const loc = new URL(noPkce.headers.get("location"));
  assert.equal(loc.searchParams.get("error"), "invalid_request");
  assert.equal(loc.searchParams.get("state"), "xyz");
  const plain = await authGet(req("/authorize" + authQuery({ code_challenge_method: "plain" })));
  assert.equal(new URL(plain.headers.get("location")).searchParams.get("error"), "invalid_request");
  const target = await authGet(req("/authorize" + authQuery({ resource: "https://other.example/mcp" })));
  assert.equal(new URL(target.headers.get("location")).searchParams.get("error"), "invalid_target");
});

test("the sign-in page shows the agent's name safely and can't be framed", async () => {
  clientName = '<script>alert(1)</script>';
  const res = await authGet(req("/authorize" + authQuery()));
  assert.equal(res.status, 200);
  const page = await res.text();
  assert.ok(!page.includes("<script>alert"));
  assert.ok(page.includes("&lt;script&gt;"));
  assert.match(res.headers.get("content-security-policy"), /frame-ancestors 'none'/);
  assert.match(res.headers.get("content-security-policy"), /form-action 'self' https:\/\/claude\.ai/);
  assert.equal(res.headers.get("x-frame-options"), "DENY");
  assert.match(page, /name="pairing_code"/);
  assert.ok(!/<script/i.test(page));
});

test("a wrong code shows the page again; the right code goes back with an authorization code", async () => {
  const params = Object.fromEntries(new URLSearchParams(authQuery().slice(1)));
  const wrong = await authPost(req("/authorize", form({ ...params, pairing_code: "ZZZZZZZZ", action: "link" })));
  assert.equal(wrong.status, 400);
  assert.match(await wrong.text(), /didn&#39;t work|didn't work/);
  const right = await authPost(req("/authorize", form({ ...params, pairing_code: "ABCD 2345", action: "link" })));
  assert.equal(right.status, 303);
  const loc = new URL(right.headers.get("location"));
  assert.equal(loc.origin + loc.pathname, CB);
  assert.equal(loc.searchParams.get("code"), "auth-code-1");
  assert.equal(loc.searchParams.get("state"), "xyz");
  assert.equal(loc.searchParams.get("iss"), BASE);
  const link = calls.find((c) => c.fn === "oauth_link_with_code" && c.args.p_pairing_code === "ABCD 2345");
  assert.equal(link.args.p_client_name, "Claude");
  assert.equal(link.args.p_code_challenge, CHALLENGE);
});

test("cancel goes back with access_denied, and too many wrong codes are refused", async () => {
  const params = Object.fromEntries(new URLSearchParams(authQuery().slice(1)));
  const cancel = await authPost(req("/authorize", form({ ...params, action: "cancel" })));
  assert.equal(new URL(cancel.headers.get("location")).searchParams.get("error"), "access_denied");
  setRpcForTests(async (fn) => {
    if (fn === "oauth_get_client") return [{ client_name: "Claude", redirect_uris: [CB] }];
    throw new RpcError(400, "too many attempts");
  });
  const limited = await authPost(req("/authorize", form({ ...params, pairing_code: "ABCD2345", action: "link" })));
  assert.equal(limited.status, 429);
});

test("token: PKCE is checked, bad grants get invalid_grant, refresh works", async () => {
  const exchange = (over = {}) => token(req("/token", form({
    grant_type: "authorization_code", code: "auth-code-1", redirect_uri: CB, client_id: CID, code_verifier: VERIFIER, ...over,
  })));
  const good = await exchange();
  assert.equal(good.status, 200);
  assert.equal(good.headers.get("cache-control"), "no-store");
  const t = await good.json();
  assert.equal(t.token_type, "Bearer");
  assert.equal(t.access_token, GOOD_TOKEN);
  assert.equal((await (await exchange({ code_verifier: "w".repeat(50) })).json()).error, "invalid_grant");
  assert.equal((await (await exchange({ code_verifier: "short" })).json()).error, "invalid_request");
  assert.equal((await (await exchange({ resource: "https://other.example/mcp" })).json()).error, "invalid_target");
  const refresh = await (await token(req("/token", form({ grant_type: "refresh_token", refresh_token: "r".repeat(64), client_id: CID })))).json();
  assert.equal(refresh.access_token, "n".repeat(64));
  const reused = await token(req("/token", form({ grant_type: "refresh_token", refresh_token: "x".repeat(64), client_id: CID })));
  assert.equal(reused.status, 400);
  assert.equal((await reused.json()).error, "invalid_grant");
  assert.equal((await (await token(req("/token", form({ grant_type: "password", client_id: CID })))).json()).error, "unsupported_grant_type");
});

test("redirect and PKCE helpers", () => {
  assert.ok(validRedirectUri(CB));
  assert.ok(validRedirectUri("http://localhost:51234/callback"));
  assert.ok(validRedirectUri("http://127.0.0.1:9/cb"));
  assert.ok(!validRedirectUri("http://example.com/cb"));
  assert.ok(redirectMatches(["http://localhost:3000/cb"], "http://localhost:61000/cb"));
  assert.ok(!redirectMatches(["http://localhost:3000/cb"], "http://localhost:61000/other"));
  assert.ok(!redirectMatches([CB], "https://claude.ai/api/mcp/auth_callback/x"));
  assert.equal(s256(VERIFIER), CHALLENGE);
  assert.equal(s256("bad verifier with spaces and long enough to pass length check"), null);
});

test("client metadata documents: fetched safely and checked", async () => {
  for (const bad of ["http://x.example/c.json", "https://localhost/c.json", "https://10.0.0.1/c.json",
                     "https://[::1]/c.json", "https://x.example/", "https://x.example:8443/c.json", "https://intranet/c.json"]) {
    assert.equal(safeMetadataUrl(bad), null, bad);
  }
  const id = "https://claude.ai/oauth/mcp-oauth-client-metadata";
  const doc = { client_id: id, client_name: "Claude", redirect_uris: [CB, "http://evil.example/cb"] };
  const fakeFetch = async (url, init) => {
    assert.equal(init.redirect, "error");
    return new Response(JSON.stringify(doc), { status: 200 });
  };
  const c = await resolveClient(id, { fetchImpl: fakeFetch });
  assert.equal(c.name, "Claude");
  assert.deepEqual(c.redirectUris, [CB]);
  const mismatch = await resolveClient(id, { fetchImpl: async () => new Response(JSON.stringify({ ...doc, client_id: "https://other.example/x" })) });
  assert.equal(mismatch, null);
});
