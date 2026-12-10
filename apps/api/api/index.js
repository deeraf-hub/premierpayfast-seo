// Vercel serverless function: every request is routed here (see vercel.json) and handed
// to the Fastify app built from dist/ by `npm run build`.
import { waitUntil } from "@vercel/functions";
import { setBackgroundHook } from "../dist/core/background.js";
import { getServerlessApp } from "../dist/serverless.js";

// Keep the function alive for crawls and syncs that finish after the response is sent.
setBackgroundHook((work) => waitUntil(work));

export default async function handler(req, res) {
  try {
    const app = await getServerlessApp();
    app.server.emit("request", req, res);
  } catch (err) {
    console.error("[api] startup failed:", err);
    res.statusCode = 503;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ error: { code: "startup_failed", message: "The API could not start. Check the function logs." } }));
  }
}
