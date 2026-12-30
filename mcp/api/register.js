// POST /register   Dynamic Client Registration (RFC 7591). Every client is public (PKCE, no secret).
import { BodyTooLarge, CORS, empty, json, readText } from "../lib/http.js";
import { validRedirectUri } from "../lib/oauth.js";
import { rpc, RpcError } from "../lib/rpc.js";

export async function POST(request) {
  let body;
  try { body = JSON.parse(await readText(request, 16_384)); }
  catch (e) { return json(e instanceof BodyTooLarge ? 413 : 400, { error: "invalid_client_metadata", error_description: "send JSON" }, CORS); }
  const uris = body && Array.isArray(body.redirect_uris) ? body.redirect_uris : null;
  if (!uris || uris.length === 0 || uris.length > 10 || !uris.every(validRedirectUri)) {
    return json(400, { error: "invalid_redirect_uri", error_description: "redirect_uris must be https, or http on localhost" }, CORS);
  }
  const grants = body.grant_types ?? ["authorization_code", "refresh_token"];
  if (!Array.isArray(grants) || grants.some((g) => !["authorization_code", "refresh_token"].includes(g))) {
    return json(400, { error: "invalid_client_metadata", error_description: "only authorization_code and refresh_token" }, CORS);
  }
  const name = typeof body.client_name === "string" ? body.client_name.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 80) : "";
  let clientId;
  try { clientId = await rpc("oauth_register_client", { p_client_name: name || "AI agent", p_redirect_uris: uris }); }
  catch (e) {
    if (e instanceof RpcError && /too many/.test(e.message)) return json(429, { error: "temporarily_unavailable" }, CORS);
    if (e instanceof RpcError && /redirect/.test(e.message)) return json(400, { error: "invalid_redirect_uri" }, CORS);
    throw e;
  }
  return json(201, {
    client_id: clientId,
    client_id_issued_at: Math.floor(Date.now() / 1000),
    client_name: name || "AI agent",
    redirect_uris: uris,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  }, CORS);
}

export const OPTIONS = () => empty(204, CORS);
