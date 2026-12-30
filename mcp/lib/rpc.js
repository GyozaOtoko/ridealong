// Calls the Ridealong functions in Supabase with the publishable key. The key only lets
// callers run those functions, and each one checks its own secret (code or token).
import { ConfigError } from "./config.js";

export class RpcError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

let override = null;
export const setRpcForTests = (fn) => { override = fn; };

export function rpc(fn, args, env = process.env) {
  if (override) return override(fn, args);
  const base = (env.SUPABASE_URL || "").trim().replace(/\/+$/, "");
  const key = (env.SUPABASE_KEY || "").trim();
  if (!base.startsWith("https://") || !key) throw new ConfigError("SUPABASE_URL and SUPABASE_KEY must be set");
  return call(base, key, fn, args);
}

async function call(base, key, fn, args) {
  const res = await fetch(`${base}/rest/v1/rpc/${fn}`, {
    method: "POST",
    headers: { apikey: key, "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(8000),
  });
  const text = await res.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (!res.ok) throw new RpcError(res.status, (body && body.message) || `rpc ${fn} failed (${res.status})`);
  return body;
}
