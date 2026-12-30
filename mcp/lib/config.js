export class ConfigError extends Error {}

/** The public https address of this server, with no trailing slash. */
export function baseUrl(env = process.env) {
  const raw = (env.BASE_URL || "").trim().replace(/\/+$/, "");
  let u;
  try { u = new URL(raw); } catch { throw new ConfigError("BASE_URL must be set"); }
  if (u.protocol !== "https:" || u.pathname !== "/" || u.search || u.hash) {
    throw new ConfigError("BASE_URL must be an https origin such as https://ridealong.vercel.app");
  }
  return u.origin;
}

/** The MCP endpoint, which is also the OAuth resource name. */
export const resourceUrl = (env = process.env) => `${baseUrl(env)}/mcp`;
export const prmUrl = (env = process.env) => `${baseUrl(env)}/.well-known/oauth-protected-resource/mcp`;
