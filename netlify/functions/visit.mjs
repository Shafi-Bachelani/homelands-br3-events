// The visitor counter. The app sends one small note each time a screen is opened:
// POST { page, event, via, member, newPage, newDay }
// The country, region and city come from Netlify's reading of the connection (context.geo). The IP
// address itself is never stored or passed on, and nothing about the person is sent: no name, no ID.
// Only running totals are kept (supabase/add-visitor-counter.sql).
import { json, db } from "../lib/square.mjs";

const BOT = /bot|crawl|spider|slurp|preview|headless|lighthouse|facebookexternalhit|embedly|monitor/i;
const PAGE = /^[a-z]{1,20}$/;
const EVENT = /^[0-9a-f-]{36}$/i;
const clean = (s, n) => String(s || "").replace(/[^\p{L}\p{N} .'()-]/gu, "").slice(0, n);

export default async (req, context) => {
  if (req.method !== "POST") return json({ error: "Use POST." }, 405);
  if (!process.env.SUPABASE_SECRET_KEY) return new Response(null, { status: 204 });
  if (BOT.test(req.headers.get("user-agent") || "")) return new Response(null, { status: 204 });
  const b = await req.json().catch(() => ({}));
  if (!PAGE.test(b.page || "")) return json({ error: "Bad page." }, 400);
  const geo = context?.geo || {};
  try {
    await db("rpc/count_visit", {
      method: "POST",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify({
        p_page: b.page,
        p_event: b.page === "event" && EVENT.test(b.event || "") ? b.event.toLowerCase() : "",
        p_via: b.via === "link" ? "link" : "app",
        p_member: b.member === true,
        p_country: /^[A-Z]{2}$/.test(geo.country?.code || "") ? geo.country.code : "",
        p_region: clean(geo.subdivision?.name, 60),
        p_city: clean(geo.city, 60),
        p_new_page: b.newPage === true,
        p_new_day: b.newDay === true,
      }),
    });
  } catch {
    // Not set up yet (SQL not run) or the database is busy: counting is never worth an error on someone's phone.
  }
  return new Response(null, { status: 204 });
};
