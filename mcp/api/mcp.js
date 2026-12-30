// POST /mcp   the MCP endpoint (Streamable HTTP, JSON answers, no sessions).
// Every request needs a Ridealong access token; without one the agent is sent to sign in.
import { prmUrl } from "../lib/config.js";
import { BodyTooLarge, CORS, empty, json, readText } from "../lib/http.js";
import { rpc, RpcError } from "../lib/rpc.js";
import { TOOLS, TokenGone, callTool } from "../lib/tools.js";

const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];
const MAX_BODY = 4_000_000;

function needsSignIn(error) {
  const parts = [`resource_metadata="${prmUrl()}"`, `scope="preview"`];
  if (error) parts.unshift(`error="${error}"`);
  return json(401, { error: error || "unauthorized" }, { ...CORS, "www-authenticate": `Bearer ${parts.join(", ")}` });
}

function bearer(request) {
  const m = /^Bearer\s+([A-Za-z0-9._~+/-]+=*)$/i.exec(request.headers.get("authorization") || "");
  return m ? m[1] : null;
}

const ok = (id, result) => ({ jsonrpc: "2.0", id, result });
const err = (id, code, message) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

async function handle(msg, token) {
  if (!msg || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return err(msg?.id, -32600, "Invalid request");
  const isNotification = msg.id === undefined;
  if (isNotification) return null;
  const params = msg.params || {};
  switch (msg.method) {
    case "initialize": {
      const asked = params.protocolVersion;
      return ok(msg.id, {
        protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "ridealong", title: "Ridealong", version: "0.3.0" },
        instructions: "Ridealong shows things on the user's car screen while the car is parked. " +
          "Use show_preview when the user asks to see something you made (a logo, a page, a mockup) in the car.",
      });
    }
    case "ping":
      return ok(msg.id, {});
    case "tools/list":
      return ok(msg.id, { tools: TOOLS });
    case "tools/call":
      return ok(msg.id, await callTool(params.name, params.arguments, token));
    default:
      return err(msg.id, -32601, `Method not found: ${msg.method}`);
  }
}

export async function POST(request) {
  const token = bearer(request);
  if (!token) return needsSignIn();
  let good;
  try { good = await rpc("oauth_check_access", { p_access_token: token }); }
  catch (e) { if (e instanceof RpcError) return json(503, err(null, -32603, "Ridealong is unavailable"), CORS); throw e; }
  if (good !== true) return needsSignIn("invalid_token");

  let body;
  try { body = JSON.parse(await readText(request, MAX_BODY)); }
  catch (e) { return json(e instanceof BodyTooLarge ? 413 : 400, err(null, -32700, "Parse error"), CORS); }

  try {
    if (Array.isArray(body)) {
      const out = (await Promise.all(body.map((m) => handle(m, token)))).filter(Boolean);
      return out.length ? json(200, out, CORS) : empty(202, CORS);
    }
    const out = await handle(body, token);
    return out ? json(200, out, CORS) : empty(202, CORS);
  } catch (e) {
    if (e instanceof RpcError && e.status === 401) return needsSignIn("invalid_token");
    if (e instanceof TokenGone) return needsSignIn("invalid_token");
    throw e;
  }
}

// No server-sent event stream and no sessions to end.
export const GET = () => json(405, { error: "method_not_allowed" }, { ...CORS, allow: "POST" });
export const DELETE = () => json(405, { error: "method_not_allowed" }, { ...CORS, allow: "POST" });
export const OPTIONS = () => empty(204, CORS);
