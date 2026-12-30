// Checks a show_preview call before it reaches the database.
export const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
export const MAX_IMAGE_BYTES = 2_500_000;   // keeps requests under Vercel's 4.5 MB body limit
export const MAX_HTML_CHARS = 1_000_000;
export const MAX_TITLE_CHARS = 120;

export class InputError extends Error {}

function cleanTitle(title) {
  if (title == null) return "";
  if (typeof title !== "string") throw new InputError("title must be text");
  return title.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, MAX_TITLE_CHARS);
}

function minutesFrom(v) {
  if (v == null) return 60;
  const m = Number(v);
  if (!Number.isInteger(m) || m < 1 || m > 1440) throw new InputError("minutes must be a whole number from 1 to 1440");
  return m;
}

function looksLike(mime, b) {
  if (mime === "image/png") return b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
  if (mime === "image/jpeg") return b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
  if (mime === "image/webp") return b.length > 12 && b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP";
  return false;
}

/** Turns tool arguments into push_preview's arguments. Throws InputError with a message the agent can act on. */
export function buildPush(args) {
  if (!args || typeof args !== "object" || Array.isArray(args)) throw new InputError("arguments must be an object");
  const title = cleanTitle(args.title);
  const ttl = minutesFrom(args.minutes) * 60;
  const base = { p_type: args.type, p_title: title, p_mime: null, p_data: null, p_html: null, p_url: null, p_ttl_seconds: ttl };
  switch (args.type) {
    case "image": {
      const mime = args.mime || "image/png";
      if (!IMAGE_TYPES.has(mime)) throw new InputError("mime must be image/png, image/jpeg or image/webp");
      const data = typeof args.image_base64 === "string" ? args.image_base64.replace(/^data:[^,]*,/, "").replace(/\s+/g, "") : "";
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(data)) throw new InputError("image_base64 must be base64");
      const bytes = Buffer.from(data, "base64");
      if (bytes.length === 0) throw new InputError("the image is empty");
      if (bytes.length > MAX_IMAGE_BYTES) throw new InputError(`the image is larger than ${MAX_IMAGE_BYTES} bytes`);
      if (!looksLike(mime, bytes)) throw new InputError(`the image bytes aren't ${mime}`);
      return { ...base, p_mime: mime, p_data: data };
    }
    case "html": {
      if (typeof args.html !== "string" || args.html.length === 0) throw new InputError("html must be a non-empty page");
      if (args.html.length > MAX_HTML_CHARS) throw new InputError(`html is longer than ${MAX_HTML_CHARS} characters`);
      return { ...base, p_html: args.html };
    }
    case "link": {
      let u;
      try { u = new URL(args.url); } catch { throw new InputError("url is not a valid address"); }
      if (u.protocol !== "https:") throw new InputError("url must start with https://");
      if (u.username || u.password) throw new InputError("url must not contain a user name or password");
      return { ...base, p_url: u.toString() };
    }
    default:
      throw new InputError('type must be "image", "html" or "link"');
  }
}
