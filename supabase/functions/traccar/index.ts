// Supabase Edge Function "traccar": receives live positions from Traccar Client and saves them
// against the team whose code is the phone's "Device identifier".
// Accepts both Traccar Client formats: the classic OsmAnd one (id, lat, lon, speed in knots, as
// query or form fields) and the newer JSON one (device_id + location.coords, speed in m/s).
// Deploy it in Supabase → Edge Functions → Deploy a new function → Via editor, named "traccar",
// with "Enforce JWT verification" turned OFF (Traccar can't send a sign-in).
import { createClient } from "jsr:@supabase/supabase-js@2";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const num = (v: unknown) => (v === null || v === undefined || v === "" || isNaN(Number(v)) ? null : Number(v));

async function save(code: unknown, lat: unknown, lng: unknown, mph: number | null, acc: unknown, batt: unknown, at: unknown) {
  if (!code || num(lat) === null || num(lng) === null) return false;
  let when: string | null = null;
  const t = num(at);
  if (t !== null) when = new Date(t < 1e12 ? t * 1000 : t).toISOString();
  else if (typeof at === "string" && at) when = new Date(at).toISOString();
  let b = num(batt);
  if (b !== null && b <= 1) b = Math.round(b * 100);
  const { data, error } = await sb.rpc("race_traccar", {
    p_code: String(code), p_lat: num(lat), p_lng: num(lng), p_speed_mph: mph, p_acc: num(acc), p_batt: b, p_at: when,
  });
  if (error) console.error(error.message);
  return !!data;
}

Deno.serve(async (req) => {
  const url = new URL(req.url);
  const p: Record<string, unknown> = Object.fromEntries(url.searchParams);
  try {
    if (req.method === "POST") {
      const type = req.headers.get("content-type") || "";
      const text = await req.text();
      if (type.includes("json") || text.trim().startsWith("{") || text.trim().startsWith("[")) {
        const body = JSON.parse(text);
        const list = Array.isArray(body) ? body : Array.isArray(body.location) ? body.location.map((l: unknown) => ({ ...body, location: l })) : [body];
        for (const one of list) {
          const loc = one.location || one, c = loc.coords || loc;
          const ms = num(c.speed);
          await save(one.device_id || one.id || p.id, c.latitude ?? c.lat, c.longitude ?? c.lon, ms !== null && ms >= 0 ? ms * 2.23694 : null,
            c.accuracy, loc.battery?.level ?? one.batt, loc.timestamp ?? one.timestamp);
        }
        return new Response("ok");
      }
      if (text) for (const [k, v] of new URLSearchParams(text)) p[k] = v;
    }
    const kn = num(p.speed);
    await save(p.id ?? p.deviceid, p.lat, p.lon ?? p.lng, kn !== null && kn >= 0 ? kn * 1.15078 : null, p.accuracy, p.batt, p.timestamp);
    return new Response("ok");
  } catch (e) {
    console.error(String(e));
    return new Response("bad request", { status: 400 });
  }
});
