// GET  /authorize   the sign-in page: asks only for the pairing code shown on the phone
// POST /authorize   checks the code and sends the agent back with an authorization code
import { baseUrl, resourceUrl } from "../lib/config.js";
import { escapeHtml, html, readParams, redirect } from "../lib/http.js";
import { redirectMatches, resolveClient, shownName } from "../lib/oauth.js";
import { rpc, RpcError } from "../lib/rpc.js";

const FIELDS = ["response_type", "client_id", "redirect_uri", "code_challenge", "code_challenge_method", "state", "scope", "resource"];

function backTo(redirectUri, params) {
  const u = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) if (v != null && v !== "") u.searchParams.set(k, v);
  u.searchParams.set("iss", baseUrl());
  return u.toString();
}

/** Checks the request. Problems with the client or its address get a page, never a redirect. */
async function check(q) {
  const client = await resolveClient(q.client_id);
  if (!client) return { page: errorPage("This sign-in link isn't from an agent Ridealong knows. Start again from your AI agent's connector settings.") };
  if (!q.redirect_uri || !redirectMatches(client.redirectUris, q.redirect_uri)) {
    return { page: errorPage("This sign-in link has an address Ridealong doesn't recognise for this agent. Start again from your AI agent.") };
  }
  const bounce = (error, error_description) =>
    ({ redirect: backTo(q.redirect_uri, { error, error_description, state: q.state }) });
  if (q.response_type !== "code") return bounce("unsupported_response_type");
  if (!q.code_challenge || q.code_challenge_method !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(q.code_challenge)) {
    return bounce("invalid_request", "PKCE with S256 is required");
  }
  if (q.resource && q.resource !== resourceUrl()) return bounce("invalid_target");
  return { client };
}

function pick(source) {
  const q = {};
  for (const k of FIELDS) q[k] = typeof source[k] === "string" ? source[k] : (source.get?.(k) ?? "");
  return q;
}

function headersFor(redirectUri) {
  // Chrome applies form-action to the redirect after a form, so the agent's address must be allowed.
  const origin = new URL(redirectUri).origin;
  return {
    "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; form-action 'self' ${origin}; frame-ancestors 'none'; base-uri 'none'`,
  };
}

export async function GET(request) {
  const q = pick(new URL(request.url).searchParams);
  const r = await check(q);
  if (r.page) return r.page;
  if (r.redirect) return redirect(r.redirect);
  return html(200, signInPage(r.client, q), headersFor(q.redirect_uri));
}

export async function POST(request) {
  let form;
  try { form = await readParams(request, 8192); } catch { return errorPage("Something went wrong. Start again from your AI agent."); }
  const q = pick(form);
  const r = await check(q);
  if (r.page) return r.page;
  if (r.redirect) return redirect(r.redirect, 303);
  if (form.action === "cancel") return redirect(backTo(q.redirect_uri, { error: "access_denied", state: q.state }), 303);

  const code = typeof form.pairing_code === "string" ? form.pairing_code : "";
  let authCode;
  try {
    authCode = await rpc("oauth_link_with_code", {
      p_pairing_code: code, p_client_id: q.client_id, p_client_name: r.client.name,
      p_redirect_uri: q.redirect_uri, p_code_challenge: q.code_challenge, p_resource: q.resource || null,
    });
  } catch (e) {
    if (e instanceof RpcError && /too many/.test(e.message)) {
      return html(429, signInPage(r.client, q, "Too many wrong codes were tried. Wait 10 minutes, then make a new code on your phone."), headersFor(q.redirect_uri));
    }
    if (e instanceof RpcError) {
      return html(503, signInPage(r.client, q, "Ridealong can't check codes right now. Try again in a minute."), headersFor(q.redirect_uri));
    }
    throw e;
  }
  if (!authCode) {
    return html(400, signInPage(r.client, q, "That code didn't work. Each code works once, for 10 minutes. Make a new one on your phone and try again."), headersFor(q.redirect_uri));
  }
  return redirect(backTo(q.redirect_uri, { code: authCode, state: q.state }), 303);
}

// ---- Pages ------------------------------------------------------------------------------

const STYLE = `
  :root { color-scheme: light dark; }
  body { margin: 0; font: 17px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
         display: grid; place-items: center; min-height: 100vh; background: Canvas; color: CanvasText; }
  main { max-width: 26rem; padding: 2rem 1.5rem; }
  h1 { font-size: 1.5rem; margin: 0 0 .75rem; }
  p { margin: 0 0 1rem; }
  .muted { opacity: .75; font-size: .95rem; }
  .error { border-left: 4px solid #d93025; padding: .5rem .75rem; margin: 0 0 1rem; background: color-mix(in srgb, #d93025 10%, Canvas); }
  label { display: block; font-weight: 600; margin: 0 0 .4rem; }
  input[type=text] { width: 100%; box-sizing: border-box; font: 600 1.6rem/1 ui-monospace, SFMono-Regular, Menlo, monospace;
         letter-spacing: .15em; text-transform: uppercase; padding: .6rem .75rem; border-radius: .5rem;
         border: 1px solid color-mix(in srgb, CanvasText 30%, Canvas); background: Canvas; color: CanvasText; }
  .buttons { display: flex; gap: .75rem; margin-top: 1rem; }
  button { font: inherit; font-weight: 600; padding: .65rem 1.2rem; border-radius: .5rem; border: 0; cursor: pointer; }
  button.primary { background: #1a73e8; color: #fff; }
  button.secondary { background: transparent; color: inherit; border: 1px solid color-mix(in srgb, CanvasText 30%, Canvas); }
`;

function frame(title, body) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="no-referrer">
<title>${escapeHtml(title)}</title><style>${STYLE}</style></head><body><main>${body}</main></body></html>`;
}

function errorPage(message) {
  return html(400, frame("Ridealong", `<h1>Can't sign in</h1><p>${escapeHtml(message)}</p>`),
    { "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'" });
}

function signInPage(client, q, error) {
  const { name, goesTo } = shownName(client, q.redirect_uri);
  const hidden = FIELDS.map((k) => `<input type="hidden" name="${k}" value="${escapeHtml(q[k])}">`).join("");
  return frame("Link Ridealong", `
<h1>Link ${escapeHtml(name)} to Ridealong</h1>
<p>${escapeHtml(name)} wants to show previews on your Ridealong car screen. You'll go back to ${escapeHtml(goesTo)} after this.</p>
${error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : ""}
<form method="post" action="/authorize" autocomplete="off">
  ${hidden}
  <label for="pairing_code">Pairing code</label>
  <input id="pairing_code" name="pairing_code" type="text" inputmode="text" autocapitalize="characters"
         spellcheck="false" maxlength="12" required autofocus placeholder="XXXX XXXX">
  <p class="muted">Open Ridealong on your phone and tap <strong>Show a pairing code</strong>.</p>
  <div class="buttons">
    <button class="primary" type="submit" name="action" value="link">Link</button>
    <button class="secondary" type="submit" name="action" value="cancel" formnovalidate>Cancel</button>
  </div>
</form>
<p class="muted">Only link agents you started yourself. You can unlink any agent on your phone.</p>`);
}
