import { createHash } from "node:crypto";
import { rpc } from "./rpc.js";

export class OAuthError extends Error {
  constructor(code, description) { super(description || code); this.code = code; this.description = description; }
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** https anywhere, or http on this computer only (Claude Code signs in through localhost). */
export function validRedirectUri(value) {
  if (typeof value !== "string" || value.length > 500) return false;
  let u;
  try { u = new URL(value); } catch { return false; }
  if (u.hash || u.username || u.password) return false;
  if (u.protocol === "https:") return true;
  return u.protocol === "http:" && LOOPBACK.has(u.hostname);
}

/** Exact match, except that a localhost address may use any port (RFC 8252). */
export function redirectMatches(registered, given) {
  if (registered.includes(given)) return true;
  let g;
  try { g = new URL(given); } catch { return false; }
  if (g.protocol !== "http:" || !LOOPBACK.has(g.hostname)) return false;
  return registered.some((r) => {
    try {
      const u = new URL(r);
      return u.protocol === "http:" && u.hostname === g.hostname && u.pathname === g.pathname && u.search === g.search;
    } catch { return false; }
  });
}

/** PKCE S256: base64url(sha256(verifier)). Null when the verifier isn't valid. */
export function s256(verifier) {
  if (typeof verifier !== "string" || !/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier)) return null;
  return createHash("sha256").update(verifier).digest("base64url");
}

// ---- Clients ------------------------------------------------------------------------

/** Who is asking: a client that registered here (DCR) or a Client ID Metadata Document. */
export async function resolveClient(clientId, { fetchImpl = fetch } = {}) {
  if (typeof clientId !== "string" || clientId.length === 0 || clientId.length > 500) return null;
  if (clientId.startsWith("https://")) return fetchMetadataDocument(clientId, fetchImpl);
  if (!/^rl_[0-9a-f]{32}$/.test(clientId)) return null;
  const rows = await rpc("oauth_get_client", { p_client_id: clientId });
  if (!Array.isArray(rows) || rows.length === 0) return null;
  return { clientId, name: rows[0].client_name, redirectUris: rows[0].redirect_uris, host: null };
}

/** Rejects addresses that point back inside a network, so the server can't be used to probe one. */
export function safeMetadataUrl(value) {
  let u;
  try { u = new URL(value); } catch { return null; }
  if (u.protocol !== "https:" || u.username || u.password || u.hash || u.port) return null;
  if (u.pathname === "/" || u.pathname === "") return null;
  const h = u.hostname.toLowerCase();
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal")) return null;
  if (/^[0-9.]+$/.test(h) || h.startsWith("[") || !h.includes(".")) return null;  // no IP addresses
  return u;
}

async function fetchMetadataDocument(clientId, fetchImpl) {
  const u = safeMetadataUrl(clientId);
  if (!u) return null;
  let res;
  try {
    res = await fetchImpl(u.toString(), {
      headers: { accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
  } catch { return null; }
  if (!res.ok) return null;
  const text = await res.text();
  if (text.length > 65_536) return null;
  let doc;
  try { doc = JSON.parse(text); } catch { return null; }
  if (!doc || doc.client_id !== clientId || !Array.isArray(doc.redirect_uris)) return null;
  const redirectUris = doc.redirect_uris.filter(validRedirectUri).slice(0, 10);
  if (redirectUris.length === 0) return null;
  const name = typeof doc.client_name === "string" && doc.client_name.trim() ? doc.client_name.trim().slice(0, 80) : u.hostname;
  return { clientId, name, redirectUris, host: u.hostname };
}

/** A short, friendly name for the sign-in page: claude.ai rather than a long id. */
export function shownName(client, redirectUri) {
  const host = (() => { try { return new URL(redirectUri).hostname; } catch { return ""; } })();
  return { name: client.name, goesTo: LOOPBACK.has(host) ? "an app on this computer" : host };
}
