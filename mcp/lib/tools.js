// The connector's one tool: show_preview.
import { buildPush, InputError } from "./preview.js";
import { rpc, RpcError } from "./rpc.js";

export const TOOLS = [{
  name: "show_preview",
  title: "Show on Ridealong",
  description:
    "Show something on the user's Ridealong car screen (Android Auto). It appears when the car is parked, " +
    "and replaces whatever was there. Use it when the user asks to see what you made, like a logo, a page or a mockup.\n" +
    "- type \"html\": a whole page in `html`. Best for logos, mockups, artifacts and anything you draw (inline SVG works). " +
    "Inline scripts run, so buttons, animations and canvas work. Put everything in this one page: no outside scripts " +
    "or stylesheets (inline any library), no network requests, no localStorage or cookies, no eval. Use big text and touch " +
    "targets, and make it readable even if scripts don't run (older app versions don't run them).\n" +
    "- type \"image\": a PNG, JPEG or WebP in `image_base64`, up to 2.5 MB.\n" +
    "- type \"link\": an https address in `url`. Some sites refuse to show inside another app, claude.ai artifacts included: " +
    "send an artifact's own page as html instead.",
  inputSchema: {
    type: "object",
    properties: {
      type: { type: "string", enum: ["html", "image", "link"], description: "What kind of preview." },
      title: { type: "string", maxLength: 120, description: "A short line shown above the preview." },
      html: { type: "string", description: "For type html: a complete, self-contained HTML page." },
      image_base64: { type: "string", description: "For type image: the image as base64." },
      mime: { type: "string", enum: ["image/png", "image/jpeg", "image/webp"], description: "For type image. Default image/png." },
      url: { type: "string", description: "For type link: an https address." },
      minutes: { type: "integer", minimum: 1, maximum: 1440, description: "How long to keep it. Default 60." },
    },
    required: ["type"],
    additionalProperties: false,
  },
  annotations: { title: "Show on Ridealong", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
}];

const text = (t, isError = false) => ({ ...(isError ? { isError: true } : {}), content: [{ type: "text", text: t }] });

export async function callTool(name, args, token) {
  if (name !== "show_preview") return text(`Unknown tool: ${name}`, true);
  let push;
  try { push = buildPush(args); }
  catch (e) { if (e instanceof InputError) return text(`Not shown: ${e.message}.`, true); throw e; }
  try {
    await rpc("push_preview", { p_access_token: token, ...push });
  } catch (e) {
    if (e instanceof RpcError && /invalid_token/.test(e.message)) throw new TokenGone();
    if (e instanceof RpcError) return text("Not shown: Ridealong couldn't save it. Try again in a minute.", true);
    throw e;
  }
  const label = push.p_title ? `"${push.p_title}"` : "the preview";
  const minutes = push.p_ttl_seconds / 60;
  return text(`Showing ${label} on Ridealong. The user sees it on the car screen when parked, for the next ${minutes === 60 ? "hour" : `${minutes} minutes`}.`);
}

export class TokenGone extends Error {}
