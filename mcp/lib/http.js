const BASE_HEADERS = {
  "cache-control": "no-store",
  "pragma": "no-cache",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-robots-tag": "noindex, nofollow",
};
export const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, content-type, mcp-protocol-version, mcp-session-id",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-expose-headers": "www-authenticate, mcp-session-id",
};

export function json(status, body, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...BASE_HEADERS, "content-type": "application/json; charset=utf-8", ...extra },
  });
}
export function empty(status, extra = {}) {
  return new Response(null, { status, headers: { ...BASE_HEADERS, ...extra } });
}
export function html(status, body, extra = {}) {
  return new Response(body, {
    status,
    headers: { ...BASE_HEADERS, "content-type": "text/html; charset=utf-8", "x-frame-options": "DENY", ...extra },
  });
}
export function redirect(location, status = 302) {
  return new Response(null, { status, headers: { ...BASE_HEADERS, location } });
}

/** Reads a small request body as text, refusing anything over `max` bytes. */
export async function readText(request, max) {
  const len = Number(request.headers.get("content-length") || 0);
  if (len > max) throw new BodyTooLarge();
  const text = await request.text();
  if (Buffer.byteLength(text) > max) throw new BodyTooLarge();
  return text;
}
export class BodyTooLarge extends Error {}

/** Form (application/x-www-form-urlencoded) or JSON body, as a plain object of strings. */
export async function readParams(request, max = 16_384) {
  const type = (request.headers.get("content-type") || "").toLowerCase();
  const text = await readText(request, max);
  if (type.includes("application/json")) {
    const obj = JSON.parse(text || "{}");
    return obj && typeof obj === "object" && !Array.isArray(obj) ? obj : {};
  }
  return Object.fromEntries(new URLSearchParams(text));
}

export const escapeHtml = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
