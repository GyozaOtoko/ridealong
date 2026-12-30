// GET /.well-known/oauth-protected-resource[/mcp]   tells agents where to sign in
// GET /.well-known/oauth-authorization-server       describes the sign-in
import { baseUrl, resourceUrl } from "../lib/config.js";
import { CORS, empty, json } from "../lib/http.js";

export function GET(request) {
  const which = new URL(request.url).searchParams.get("doc");
  const base = baseUrl();
  if (which === "resource") {
    return json(200, {
      resource: resourceUrl(),
      authorization_servers: [base],
      scopes_supported: ["preview"],
      bearer_methods_supported: ["header"],
      resource_name: "Ridealong",
    }, CORS);
  }
  if (which === "server") {
    return json(200, {
      issuer: base,
      authorization_endpoint: `${base}/authorize`,
      token_endpoint: `${base}/token`,
      registration_endpoint: `${base}/register`,
      response_types_supported: ["code"],
      response_modes_supported: ["query"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      scopes_supported: ["preview"],
      authorization_response_iss_parameter_supported: true,
      client_id_metadata_document_supported: true,
    }, CORS);
  }
  return json(404, { error: "not_found" });
}

export const OPTIONS = () => empty(204, CORS);
