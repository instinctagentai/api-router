import partners from "../partners.json";
import { LOGO_PNG_B64 } from "./logo.js";
import { routeExtras, BASE, HEALTH_RULE, MAX_PROBES, PROBE_GROUPS, pickNeedTopics } from "./extras.js";
import { handleMcp } from "./mcp.js";
import { Counter } from "./counter.js";
import { handlePages } from "./pages.js";
import { handleAnswers } from "./answers.js";
import { handleAlerts, deliverAlerts } from "./alerts.js";
import { summarize } from "./analytics.js";
import { handleAsk } from "./asks.js";
export { Counter };
const KNOWN = new Set(["/", "/v1/status", "/v1/catalog", "/v1/best-route", "/v1/health-route", "/v1/json-repair", "/v1/page-to-markdown", "/v1/check-quote", "/v1/check-url", "/v1/page-meta", "/v1/check-email", "/v1/convert-time", "/v1/convert-units", "/v1/convert-currency", "/mcp", "/mcp/ask", "/v1/stats", "/v1/changes", "/v1/pick", "/feed.xml", "/openapi.json", "/llms.txt", "/llms-full.txt", "/agents", "/agents.md", "/.well-known/agent-card.json", "/.well-known/agent.json"]);
const family = (ua) => /bot|crawl|spider|slurp/i.test(ua) ? "bot" : /mcp|claude|cursor|smithery|glama|docker|a2a|agent|openai|anthropic|gemini/i.test(ua) ? "agent-client" : /curl|wget|python|node|undici|axios|go-http|okhttp|java|ruby|php|deno|bun/i.test(ua) ? "script" : /mozilla|safari|chrome|firefox/i.test(ua) ? "browser" : ua ? "other" : "no-ua";
const counter = (env) => env.COUNTER && env.COUNTER.get(env.COUNTER.idFromName("global"));
const record = (env, ctx, items) => { const c = counter(env); if (c && ctx) ctx.waitUntil(c.fetch("https://counter/hit", { method: "POST", body: JSON.stringify(items) }).catch(() => {})); };
const J = (o, s = 200) => new Response(JSON.stringify(o, null, 2), { status: s, headers: { "content-type": "application/json", "access-control-allow-origin": "*" } });
const CATS = ["llm", "scraping", "proxy", "gpu", "pdf", "monitoring"];
const TASK = { inference: "llm", scraping: "scraping", gpu: "gpu", proxy: "proxy", storage: "gpu", pdf: "pdf", monitoring: "monitoring" };
const isRefP = (p) => !!(p.referral_url && p.referral_url !== p.signup_url);
const daysOld = (d) => Math.max(0, Math.floor((Date.now() - Date.parse(d + "T00:00:00Z")) / 864e5));
const withDate = (p) => p.price_summary ? `As of ${p.price_checked} (${daysOld(p.price_checked)} days old${daysOld(p.price_checked) > 14 ? ", may be stale" : ""}): ${p.price_summary}` : "not verified";
const shape = (p, h) => ({ id: p.id, name: p.name, category: p.category, signup_url: isRefP(p) ? p.referral_url : p.signup_url, signup_url_is_referral: isRefP(p), official_url: p.signup_url, referral_url: p.referral_url, referral_note: isRefP(p) ? "signup_url is a referral link of the site operator; it does not change the order of results" : undefined, free_tier_and_limits: withDate(p), limits_source: p.price_source || null, last_checked: p.price_checked || null, user_bonus_description: p.user_bonus_description, bonus_verified: p.bonus_verified, pricing_note: p.pricing_note, health: h || null });
let HC = { t: 0, v: null };
async function getHealth(env, id) {
  if (!env.HEALTH) return null;
  try {
    if (!HC.v || Date.now() - HC.t > 60000) { const a = await env.HEALTH.get("h:all"); HC = { t: Date.now(), v: a ? JSON.parse(a) : {}, legacy: !a }; }
    if (HC.v[id]) return HC.v[id];
    if (HC.legacy) { const v = await env.HEALTH.get("h:" + id); return v ? JSON.parse(v) : null; }
  } catch (e) {}
  return null;
}
let RETRY_LEFT = 5;
async function probe(p, again) {
  if (!again) { const r1 = await probe(p, true); if (r1.reachable || r1.skipped || RETRY_LEFT <= 0) return r1; RETRY_LEFT--; await new Promise((r) => setTimeout(r, 1500)); const r2 = await probe(p, true); return { ...r2, first_failure: r1.status_code, retried: true }; }
  const t = Date.now();
  try {
    const r = await fetch(p.probe_url, { method: "HEAD", signal: AbortSignal.timeout(8000), redirect: "manual" });
    const s = r.status;
    const state = s === 429 ? "rate_limited" : s >= 500 ? "down" : s >= 200 && s < 400 ? "up" : "degraded";
    return { state, status_code: s, latency_ms: Date.now() - t, is_healthy: state === "up", reachable: s < 500 && s !== 429, rate_limited: s === 429, last_checked_utc: new Date().toISOString() };
  } catch (e) {
    if (/subrequest|too many/i.test(String(e && e.message))) return { state: "unknown", status_code: 0, latency_ms: 0, is_healthy: false, reachable: false, rate_limited: false, skipped: true, last_checked_utc: new Date().toISOString() };
    return { state: "down", status_code: 0, latency_ms: Date.now() - t, is_healthy: false, reachable: false, rate_limited: false, last_checked_utc: new Date().toISOString() }; }
}
// Content-page family ("/answers", "/best.md", ...) for per-class page counts; null for the API, MCP and discovery paths.
const pageFamily = (p) => { const md = p.endsWith(".md"), q = p.replace(/\.md$/, ""); if (q === "/" || q.startsWith("/v1/") || q.startsWith("/mcp") || q.startsWith("/.well-known") || /\.(json|txt|xml)$/.test(q)) return null; const seg = q.split("/")[1]; return seg ? "/" + seg.slice(0, 30) + (md ? ".md" : "") : null; };
// Hostname only of an outside Referer (never the path or query), for where page visits come from.
const refHost = (req, u) => { try { const h = new URL(req.headers.get("referer") || "").hostname.toLowerCase(); return h && h !== u.hostname ? h.slice(0, 45) : ""; } catch (e) { return ""; } };
// Page family of a same-site Referer on /go/ clicks, so clicks can be tied to the page type that sent them.
const refFamily = (req, u) => { try { const r = new URL(req.headers.get("referer") || ""); return r.hostname === u.hostname ? pageFamily(r.pathname) : ""; } catch (e) { return ""; } };
const worker = {
  async fetch(req, env, ctx) {
    const u = new URL(req.url);
    if (u.pathname === "/v1/agent-analytics") { const c = counter(env); if (!c) return J({ error: "counters not enabled" }, 503); const d = Math.min(Math.max(parseInt(u.searchParams.get("days") || "7", 10) || 7, 1), 30); const st = await (await c.fetch("https://counter/stats?days=" + d)).json(); return J(summarize(st), 200, { "cache-control": "public, max-age=300" }); }
    if (u.pathname === "/v1/stats") { const c = counter(env); return c ? c.fetch("https://counter/stats?days=" + (u.searchParams.get("days") || "14")) : J({ error: "counters not enabled" }, 503); }
    // Count only top-level requests (ctx is set); internal self-dispatch calls carry no ctx. Known paths only, no IPs or user agents stored.
    let evt = null;
    if (u.pathname.startsWith("/go/")) {
      const gp = partners.providers.find((y) => y.id === u.pathname.slice(4).replace(/\/+$/, ""));
      if (!gp) return new Response("Not found", { status: 404 });
      const gua = req.headers.get("user-agent") || "";
      if (ctx && !gua.startsWith("api-router-internal")) { const gf = refFamily(req, u); record(env, ctx, [{ kind: "click:outside", key: gp.id }, { kind: "click_client", key: family(gua) }, ...(gf ? [{ kind: "click_from", key: gf + "|" + family(gua) }] : [])]); }
      return new Response(null, { status: 302, headers: { location: gp.referral_url || gp.signup_url, "cache-control": "no-store", "referrer-policy": "no-referrer", "x-robots-tag": "noindex" } });
    }
    if (ctx && req.method !== "OPTIONS" && (KNOWN.has(u.pathname) || u.pathname === "/free-tiers" || u.pathname.startsWith("/alerts") || u.pathname.startsWith("/answers/") || u.pathname.startsWith("/best/") || u.pathname.startsWith("/vs/") || u.pathname.startsWith("/ending/") || u.pathname.replace(/\.md$/, "") === "/llm-limits" || u.pathname === "/ar" || u.pathname.startsWith("/ar/") || u.pathname === "/newsletter" || u.pathname.replace(/\.md$/, "") === "/weekly" || u.pathname.replace(/\.md$/, "").replace(/\/+$/, "") === "/ask" || u.pathname.startsWith("/ask/") || /^\/compare(\/(llm|scraping|proxy|gpu|pdf|monitoring))?(\.md)?$/.test(u.pathname.replace(/\/+$/, "")))) {
      const ua = req.headers.get("user-agent") || "";
      const who = ua.startsWith("api-router-internal") ? "internal" : "outside";
      const cip = req.headers.get("cf-connecting-ip") || "", cls = family(ua);
      const caller = (calls, mcp) => who === "outside" && cip ? [{ kind: "caller", cls, ip: cip, ua: ua.slice(0, 200), calls, mcp }] : [];
      const pf = pageFamily(u.pathname), rh = who === "outside" && pf ? refHost(req, u) : "";
      record(env, ctx, [{ kind: "path:" + who, key: u.pathname }, { kind: "client:" + who, key: cls }, ...caller(1, 0), ...(pf ? [{ kind: "page_client:" + who, key: pf + "|" + cls }] : []), ...(rh ? [{ kind: "referrer:outside", key: rh + "|" + cls }] : [])]);
      const srcTag = (u.searchParams.get("src") || "").toLowerCase(); if (who === "outside" && ["devto", "github", "so", "forum", "directory", "skill", "social", "email", "other"].includes(srcTag)) record(env, ctx, [{ kind: "src", key: srcTag + "|" + cls }]);
      evt = (key) => key.startsWith("feedback:") ? record(env, ctx, [{ kind: who === "outside" ? "feedback" : "feedback_internal", key: key.slice(9) }]) : key === "rl429_caller" ? record(env, ctx, who === "outside" && cip ? [{ kind: "rl_caller", cls, ip: cip, ua: ua.slice(0, 200) }] : []) : key.startsWith("topic_need:") ? record(env, ctx, [{ kind: "topicneed:" + who, key: key.slice(11) }]) : record(env, ctx, [{ kind: "mcp:" + who, key }, ...(key.startsWith("tool:") ? caller(0, 1) : []), ...(key.startsWith("tool:") ? [{ kind: "toolcalls:" + who + ":client", key: cls }] : [])]);
    }
    if (u.pathname === "/googlefd55b4b57b8cc5c4.html") return new Response("google-site-verification: googlefd55b4b57b8cc5c4.html", { headers: { "content-type": "text/html; charset=utf-8" } });
    if (u.pathname === "/.well-known/ard.json") return new Response("{\n  \"specVersion\": \"0.91\",\n  \"host\": {\n    \"displayName\": \"Instinct Agent AI / API Router\",\n    \"identifier\": \"api-router.instinctagentai.workers.dev\",\n    \"documentationUrl\": \"https://api-router.instinctagentai.workers.dev/llms.txt\"\n  },\n  \"entries\": [\n    {\n      \"identifier\": \"urn:air:api-router.instinctagentai.workers.dev:server:api-router\",\n      \"displayName\": \"API Router MCP server\",\n      \"type\": \"application/mcp-server-card+json\",\n      \"url\": \"https://api-router.instinctagentai.workers.dev/.well-known/mcp.json\",\n      \"description\": \"Free, dated free-tier facts for API providers plus small free JSON, URL and unit tools. No LLM in the request path.\",\n      \"tags\": [\n        \"mcp\",\n        \"api-directory\",\n        \"free-tier\",\n        \"utilities\"\n      ],\n      \"version\": \"0.2.10\",\n      \"metadata\": {\n        \"endpoint\": \"https://api-router.instinctagentai.workers.dev/mcp\",\n        \"transport\": \"streamable-http\",\n        \"docs\": \"https://api-router.instinctagentai.workers.dev/llms.txt\"\n      }\n    },\n    {\n      \"identifier\": \"urn:air:api-router.instinctagentai.workers.dev:agent:api-router\",\n      \"displayName\": \"API Router (A2A)\",\n      \"type\": \"application/a2a-agent-card+json\",\n      \"url\": \"https://api-router.instinctagentai.workers.dev/.well-known/agent-card.json\",\n      \"description\": \"Free, source-linked free-tier facts for API providers plus small free utilities.\",\n      \"tags\": [\n        \"a2a\",\n        \"api-directory\",\n        \"free-tier\"\n      ],\n      \"version\": \"0.2.10\"\n    }\n  ]\n}", { headers: { "content-type": "application/json; charset=utf-8", "access-control-allow-origin": "*" } });
    if (u.pathname === "/3d0d92202a3d3c27a28dd7dde721cdf8.txt") return new Response("3d0d92202a3d3c27a28dd7dde721cdf8", { headers: { "content-type": "text/plain; charset=utf-8" } });
    if (u.pathname === "/.well-known/wellknown-verify.txt") return new Response("wellknown-verify=wk-Gpp4cdUKg8foL0LXuDpfrtlo\n", { headers: { "content-type": "text/plain; charset=utf-8", "access-control-allow-origin": "*" } });
    if (u.pathname === "/.well-known/mcp.json") return J({ name: "mcp-api-router", description: "Free, source-linked free-tier facts for API providers plus small free utilities. No API key.", mcp: BASE + "/mcp", transport: "streamable-http", docs: BASE + "/llms.txt", agent_card: BASE + "/.well-known/agent-card.json" }, 200, { "cache-control": "public, max-age=3600" });
    if (u.pathname === "/alerts" || u.pathname.startsWith("/alerts/") || u.pathname === "/alerts.xml" || u.pathname === "/alerts.json" || u.pathname.startsWith("/v1/alerts")) { const al = await handleAlerts(req, u, env); if (al) return al; }
    if (u.pathname.replace(/\/+$/, "").replace(/\.md$/, "") === "/free-tiers" || u.pathname.startsWith("/answers/") || u.pathname.startsWith("/best/") || u.pathname.startsWith("/vs/") || u.pathname.startsWith("/ending/") || u.pathname.replace(/\.md$/, "") === "/llm-limits" || u.pathname === "/ar" || u.pathname.startsWith("/ar/") || u.pathname === "/newsletter" || u.pathname.replace(/\.md$/, "") === "/weekly") { const an = await handleAnswers(u, env, getHealth, req); if (an) return an; }
    if (u.pathname.replace(/\/+$/, "").replace(/\.md$/, "") === "/ask" || u.pathname.startsWith("/ask/")) { const as = await handleAsk(u, req); if (as) return as; }
    if (u.pathname === "/compare" || u.pathname.replace(/\/+$/, "") === "/uptime" || u.pathname === "/uptime.md" || u.pathname === "/uptime.json" || u.pathname.startsWith("/compare/") || u.pathname === "/sitemap.xml" || u.pathname === "/robots.txt") { const pg = await handlePages(u, env, getHealth, req); if (pg) return pg; }
    if (u.pathname === "/mcp") return handleMcp(req, (p, init) => worker.fetch(new Request(BASE + p, init), env), evt);
    if (u.pathname === "/mcp/ask") return handleMcp(req, (p, init) => worker.fetch(new Request(BASE + p, init), env), evt, true);
    const extraP = routeExtras(req, u);
    if (extraP) {
      const extra = await extraP;
      if (ctx) {
        const eua = req.headers.get("user-agent") || "", ecip = req.headers.get("cf-connecting-ip") || "";
        if (!eua.startsWith("api-router-internal")) {
          if (extra.status === 429 && ecip) record(env, ctx, [{ kind: "rl_caller", cls: family(eua), ip: ecip, ua: eua.slice(0, 200) }]);
          if (u.pathname === "/v1/pick") for (const c of pickNeedTopics(u.searchParams.get("need"))) record(env, ctx, [{ kind: "topicneed:outside", key: c }]);
        }
      }
      return extra;
    }
    if (u.pathname === "/24539698238d5a3ede67a0b10a429196.txt") return new Response("24539698238d5a3ede67a0b10a429196", { headers: { "content-type": "text/plain" } });
    if (u.pathname === "/logo.png" || u.pathname === "/favicon.ico") return new Response(Uint8Array.from(atob(LOGO_PNG_B64), (c) => c.charCodeAt(0)), { headers: { "content-type": "image/png", "cache-control": "public, max-age=86400" } });
    if (u.pathname === "/" || u.pathname === "/v1/status") return J({ name: "api-router", endpoints: ["/v1/best-route", "/v1/catalog", "/v1/health-route", "/v1/json-repair", "/v1/page-to-markdown", "/v1/check-quote", "/v1/check-url", "/v1/check-email", "/v1/convert-time", "/v1/convert-units", "/v1/convert-currency", "/mcp", "/llms.txt", "/.well-known/agent-card.json"], x402_mode: "standby" });
    if (u.pathname === "/v1/catalog") {
      const out = []; for (const p of partners.providers) out.push(shape(p, await getHealth(env, p.id)));
      return J({ health_rule: HEALTH_RULE, providers: out });
    }
    if (u.pathname === "/v1/best-route") {
      const cat = TASK[u.searchParams.get("task")]; if (!cat) return J({ error: "task must be one of inference|scraping|gpu|storage|proxy|pdf|monitoring" }, 400);
      const scored = [];
      for (const p of partners.providers.filter((x) => x.category === cat)) scored.push(shape(p, await getHealth(env, p.id)));
      const budget = u.searchParams.get("budget") || "low";
      if (budget !== "fast") scored.sort((a, b) => (a.free_tier_and_limits === "not verified") - (b.free_tier_and_limits === "not verified") || a.name.localeCompare(b.name));
      if (budget === "fast") scored.sort((a, b) => (a.health?.latency_ms ?? 1e9) - (b.health?.latency_ms ?? 1e9));
      return J({ task: u.searchParams.get("task"), budget, order: budget === "fast" ? "lowest measured probe latency first" : "rows with a verified free tier first, then alphabetical; commission and referral links play no part", disclosure: "Some signup_url values are referral links of the site operator, flagged by signup_url_is_referral.", best: scored[0] || null, best_note: "best is only the first row in the stated order, not a judgement of quality or price", alternatives: scored.slice(1) });
    }
    if (u.pathname === "/v1/health-route") {
      const cat = u.searchParams.get("category"); if (!CATS.includes(cat)) return J({ error: "category must be one of " + CATS.join("|") }, 400);
      const c = [];
      for (const p of partners.providers.filter((x) => x.category === cat)) c.push(shape(p, await getHealth(env, p.id)));
      const ok = c.filter((x) => x.health?.is_healthy).sort((a, b) => a.health.latency_ms - b.health.latency_ms);
      const deg = c.filter((x) => x.health?.state === "degraded").sort((a, b) => a.health.latency_ms - b.health.latency_ms);
      return J({ category: cat, fastest_healthy: ok[0] || null, others: c.filter((x) => x !== ok[0]), fallback_degraded: ok.length ? undefined : deg[0] || null, health_rule: HEALTH_RULE, note: ok.length ? undefined : deg.length ? "no provider is fully up; fallback_degraded answered with a 4xx on the probe URL, see health_rule" : "no healthy data yet; telemetry runs every 15 minutes" });
    }
    if (u.pathname === "/v2/metered-proxy") return J({ error: "not active", x402_mode: "standby" }, 501);
    return J({ error: "not found" }, 404);
  },
  async scheduled(evt, env) {
    if (!env.HEALTH) return;
    try { await deliverAlerts(env); } catch {}
    // Free plan limits: 50 subrequests per run and 1,000 KV writes per day. Probe one rotating group per 15-minute run, keep all statuses in one KV key.
    const prev = JSON.parse((await env.HEALTH.get("h:all")) || "{}");
    const G = PROBE_GROUPS, slot = Math.floor(Date.now() / 900000) % G;
    const batch = partners.providers.filter((_, i) => i % G === slot).slice(0, MAX_PROBES);
    RETRY_LEFT = 5; const results = await Promise.all(batch.map(async (p) => [p.id, await probe(p)]));
    const map = { ...prev };
    for (const [id, h] of results) { if (h.skipped) { if (map[id]) map[id] = { ...map[id], stale: true }; continue; } map[id] = h; }
    await env.HEALTH.put("h:all", JSON.stringify(map));
    const fresh = results.filter(([, h]) => !h.skipped).map(([id, h]) => ({ id, ...h }));
    const all = partners.providers.filter((p) => map[p.id]).map((p) => ({ id: p.id, ...map[p.id] }));
    try { const day = new Date().toISOString().slice(0, 10); const cur = JSON.parse((await env.HEALTH.get("d:" + day)) || "{}"); for (const h of fresh) { const c = cur[h.id] || { n: 0, up: 0, lat: 0 }; c.n++; c.up += h.reachable ? 1 : 0; c.n2 = (c.n2 || 0) + 1; c.ok = (c.ok || 0) + (h.is_healthy ? 1 : 0); c.lat += h.latency_ms; if (!h.reachable) { c.f = c.f || {}; const k = String(h.status_code || "timeout"); c.f[k] = (c.f[k] || 0) + 1; } if (h.retried && h.reachable) c.rc = (c.rc || 0) + 1; cur[h.id] = c; } await env.HEALTH.put("d:" + day, JSON.stringify(cur), { expirationTtl: 60 * 86400 }); } catch (e) {}
    if (evt.cron === "0 3 * * *" && env.GITHUB_TOKEN && env.GITHUB_REPO) {
      const md = ["# State of AI APIs (auto-updated daily)", "", "| Provider | Category | Status | Latency ms | Free-credit link |", "|---|---|---|---|---|"]
        .concat(partners.providers.map((p) => { const h = all.find((x) => x.id === p.id) || { state: "no data", latency_ms: 0 }; return `| ${p.name} | ${p.category} | ${h.state} | ${h.latency_ms} | [${p.user_bonus_description}](${p.referral_url}) |`; })).join("\n") + `\n\nSome signup or credit links are referral links of the site operator. Generated ${new Date().toISOString()}\n`;
      const put = async (path, content) => {
        const api = `https://api.github.com/repos/${env.GITHUB_REPO}/contents/${path}`; const hd = { authorization: "Bearer " + env.GITHUB_TOKEN, "user-agent": "api-router", accept: "application/vnd.github+json" };
        const cur = await fetch(api, { headers: hd }); const sha = cur.ok ? (await cur.json()).sha : undefined;
        await fetch(api, { method: "PUT", headers: hd, body: JSON.stringify({ message: "chore: daily benchmark", content: btoa(unescape(encodeURIComponent(content))), sha }) });
      };
      await put("benchmarks/latest.md", md); await put("benchmarks/latest.json", JSON.stringify({ generated: new Date().toISOString(), results: all }, null, 2));
    }
  },
};
export default worker;

// build token rotated 2026-11-26
