// POST /token   authorization_code (with PKCE) and refresh_token grants.
import { resourceUrl } from "../lib/config.js";
import { CORS, empty, json, readParams } from "../lib/http.js";
import { s256 } from "../lib/oauth.js";
import { rpc, RpcError } from "../lib/rpc.js";

const fail = (status, error, error_description) =>
  json(status, error_description ? { error, error_description } : { error }, CORS);

export async function POST(request) {
  let p;
  try { p = await readParams(request); } catch { return fail(400, "invalid_request", "send a form-encoded body"); }
  const str = (k) => (typeof p[k] === "string" ? p[k] : "");
  const clientId = str("client_id");
  if (!clientId) return fail(400, "invalid_request", "client_id is required");
  const resource = str("resource");
  if (resource && resource !== resourceUrl()) return fail(400, "invalid_target");

  let rows;
  try {
    if (p.grant_type === "authorization_code") {
      const challenge = s256(str("code_verifier"));
      if (!challenge || !str("code") || !str("redirect_uri")) return fail(400, "invalid_request");
      rows = await rpc("oauth_exchange_code", {
        p_code: str("code"), p_client_id: clientId, p_redirect_uri: str("redirect_uri"),
        p_challenge: challenge, p_resource: resource || null,
      });
    } else if (p.grant_type === "refresh_token") {
      if (!str("refresh_token")) return fail(400, "invalid_request");
      rows = await rpc("oauth_refresh", { p_refresh_token: str("refresh_token"), p_client_id: clientId });
    } else {
      return fail(400, "unsupported_grant_type");
    }
  } catch (e) {
    if (e instanceof RpcError) return fail(503, "temporarily_unavailable");
    throw e;
  }
  if (!Array.isArray(rows) || rows.length === 0) return fail(400, "invalid_grant");
  const t = rows[0];
  return json(200, {
    access_token: t.access_token,
    token_type: "Bearer",
    expires_in: t.expires_in,
    refresh_token: t.refresh_token,
    scope: "preview",
  }, CORS);
}

export const OPTIONS = () => empty(204, CORS);
