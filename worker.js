// Cloudflare Worker: password login + private Gemini proxy.
// Secrets (never in the app): GEMINI_KEY, APP_PASSWORD, TOKEN_SECRET
// Plain variable: ALLOWED_ORIGIN = https://abhiseon123-crypto.github.io

const enc = new TextEncoder();
const MODEL = "gemini-flash-latest";
const SESSION_DAYS = 30;
const MAX_BODY = 10_000_000; // bytes, enough for a phone photo

const b64 = (buf) =>
  btoa(String.fromCharCode(...new Uint8Array(buf)))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function sign(secret, msg) {
  const key = await crypto.subtle.importKey(
    "raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64(await crypto.subtle.sign("HMAC", key, enc.encode(msg)));
}

function same(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

async function validToken(header, secret) {
  const t = (header || "").replace(/^Bearer /, "");
  const [exp, sig] = t.split(".");
  if (!exp || !sig || Number(exp) < Date.now()) return false;
  return same(sig, await sign(secret, exp));
}

export default {
  async fetch(req, env) {
    const cors = {
      "Access-Control-Allow-Origin": env.ALLOWED_ORIGIN,
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      Vary: "Origin",
    };
    const out = (obj, status = 200) =>
      new Response(JSON.stringify(obj), {
        status, headers: { ...cors, "Content-Type": "application/json" } });

    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (req.method !== "POST") return out({ error: "method not allowed" }, 405);

    const path = new URL(req.url).pathname;
    const raw = await req.text();
    if (raw.length > MAX_BODY) return out({ error: "too large" }, 413);
    let body;
    try { body = JSON.parse(raw); } catch { return out({ error: "bad json" }, 400); }

    if (path === "/login") {
      const given = await sign(env.TOKEN_SECRET, String(body.password ?? ""));
      const real = await sign(env.TOKEN_SECRET, env.APP_PASSWORD);
      if (!same(given, real)) {
        await new Promise((r) => setTimeout(r, 1000)); // slow down guessing
        return out({ error: "wrong password" }, 401);
      }
      const exp = String(Date.now() + SESSION_DAYS * 864e5);
      return out({ token: `${exp}.${await sign(env.TOKEN_SECRET, exp)}` });
    }

    if (path === "/ai") {
      if (!(await validToken(req.headers.get("Authorization"), env.TOKEN_SECRET)))
        return out({ error: "unauthorized" }, 401);
      if (!Array.isArray(body.parts) || body.parts.length === 0 || body.parts.length > 4)
        return out({ error: "bad request" }, 400);

      const g = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_KEY },
          body: JSON.stringify({
            contents: [{ parts: body.parts }],
            generationConfig: { responseMimeType: "application/json" },
          }),
        });
      return new Response(await g.text(), {
        status: g.status, headers: { ...cors, "Content-Type": "application/json" } });
    }

    return out({ error: "not found" }, 404);
  },
};
