// Talking to SwingVote (debate.ourhomelands.co.uk) for The Big Debate. Used by functions/swingvote.mjs
// and the Jotform webhook. Settings: SWINGVOTE_URL, SWINGVOTE_ANON_KEY, SWINGVOTE_KEY (see swingvote.mjs).
import { db } from "./square.mjs";

export const swingReady = () => !!(process.env.SWINGVOTE_URL && process.env.SWINGVOTE_ANON_KEY && process.env.SWINGVOTE_KEY);

export async function swing(fn, args) {
  const res = await fetch(`${process.env.SWINGVOTE_URL.replace(/\/+$/, "")}/rest/v1/rpc/${fn}`, {
    method: "POST",
    // A new sb_publishable_ key goes in apikey only; an older anon key (eyJ...) goes in both.
    headers: { apikey: process.env.SWINGVOTE_ANON_KEY, "Content-Type": "application/json", ...(process.env.SWINGVOTE_ANON_KEY.startsWith("eyJ") ? { Authorization: `Bearer ${process.env.SWINGVOTE_ANON_KEY}` } : {}) },
    body: JSON.stringify({ p_key: process.env.SWINGVOTE_KEY, ...args }),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(body?.message || `SwingVote error ${res.status}`);
  return body;
}

// "sv4821", "SV 4821" and "4821" all mean SV-4821 (SwingVote reads them the same way).
export const swingId = (s) => { const d = String(s || "").toUpperCase().replace(/^\s*S\s*V\s*-?\s*/, "").replace(/[^0-9]/g, ""); return /^\d{4,6}$/.test(d) ? `SV-${d}` : null; };

// Looks the ID up on SwingVote and saves the answer on the booking. Also used by the Jotform webhook.
export async function checkSwingId(bookingId, id) {
  const r = await swing("events_app_lookup", { p_code: id });
  await db(`bookings?id=eq.${bookingId}`, { method: "PATCH", body: JSON.stringify({ swing_id: r.code || id, swing_found: !!r.found, swing_name: r.found ? r.name : null, swing_checked_at: new Date().toISOString() }) });
  return r;
}

