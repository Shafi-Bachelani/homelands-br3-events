// The link to SwingVote (debate.ourhomelands.co.uk) for The Big Debate.
// POST { action: "check", booking, id? } (admin): is the booking's SwingVote ID real, and whose is it?
//   With id, the admin is adding or correcting the ID first.
// POST { action: "admit", code } (signed in): after a ticket is checked in at the door, puts that person
//   "in the room" on SwingVote. Only works for a ticket that has been checked in.
// Settings (Netlify environment variables, never in this repo):
//   SWINGVOTE_URL       SwingVote's Supabase Project URL
//   SWINGVOTE_ANON_KEY  SwingVote's public (anon) key
//   SWINGVOTE_KEY       the key shown when 0025_big_debate_room.sql was run in SwingVote's Supabase
import { json, db, SUPABASE_URL } from "../lib/square.mjs";
import { swing, swingId, checkSwingId, swingReady as ready } from "../lib/swingvote.mjs";

async function signedIn(req) {
  const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!token) return null;
  const res = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: process.env.SUPABASE_SECRET_KEY, Authorization: `Bearer ${token}` } });
  const user = res.ok ? await res.json().catch(() => null) : null;
  if (!user?.id) return null;
  const [p] = (await db(`profiles?id=eq.${user.id}&select=id,role`)) || [];
  return p || null;
}

export default async (req) => {
  if (req.method !== "POST") return json({ error: "Use POST." }, 405);
  if (!process.env.SUPABASE_SECRET_KEY) return json({ error: "Not set up." }, 503);
  const body = await req.json().catch(() => ({}));
  try {
    const user = await signedIn(req);
    if (!user) return json({ error: "Please sign in." }, 401);
    if (body.action === "check") {
      if (user.role !== "admin") return json({ error: "Only the admin can check SwingVote IDs." }, 403);
      if (!ready()) return json({ error: "SwingVote isn't connected yet (Netlify settings)." }, 503);
      const [b] = (await db(`bookings?id=eq.${encodeURIComponent(body.booking)}&select=id,swing_id`)) || [];
      if (!b) return json({ error: "Booking not found." }, 404);
      const id = body.id !== undefined ? swingId(body.id) : b.swing_id;
      if (!id) return json({ error: "A SwingVote ID looks like SV-4821." }, 400);
      return json(await checkSwingId(b.id, id));
    }
    if (body.action === "admit") {
      const code = String(body.code || "").trim().toUpperCase();
      const [b] = (await db(`bookings?code=eq.${encodeURIComponent(code)}&select=id,code,checked_in,swing_id,events(swing_room)`)) || [];
      if (!b?.events?.swing_room) return json({ skip: true });
      if (!b.checked_in) return json({ ok: false, reason: "not checked in" });
      if (!ready()) return json({ ok: false, reason: "SwingVote isn't connected yet" });
      if (!b.swing_id) return json({ ok: false, reason: "no SwingVote ID on their application" });
      const r = await swing("events_app_admit", { p_room: b.events.swing_room, p_code: b.swing_id, p_ref: b.code });
      if (r.ok) await db(`bookings?id=eq.${b.id}`, { method: "PATCH", body: JSON.stringify({ swing_admitted_at: new Date().toISOString() }) });
      return json(r);
    }
    return json({ error: "Unknown action." }, 400);
  } catch (e) {
    return json({ error: e.message }, 500);
  }
};
