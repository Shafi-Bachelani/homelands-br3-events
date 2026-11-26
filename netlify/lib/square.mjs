// Shared helpers for card payments: talks to Square and to the database with the server-only key.
// Settings live in Netlify environment variables, never in this repo:
//   SQUARE_ACCESS_TOKEN   from the Square developer app (Sandbox token while testing)
//   SQUARE_ENVIRONMENT    "sandbox" (default) or "production"
//   SQUARE_LOCATION_ID    optional; the first active Square location is used if missing
//   SUPABASE_SECRET_KEY   Supabase secret (service_role) key, so payments can be recorded
//   SQUARE_WEBHOOK_SIGNATURE_KEY  optional, from the Square webhook subscription

export const SUPABASE_URL = process.env.SUPABASE_URL || "https://nacooqfqrnfbmrtiqlxt.supabase.co";
const SQUARE_HOST = process.env.SQUARE_ENVIRONMENT === "production" ? "https://connect.squareup.com" : "https://connect.squareupsandbox.com";
const SQUARE_VERSION = "2024-10-17";

export const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export function missingSettings() {
  return ["SQUARE_ACCESS_TOKEN", "SUPABASE_SECRET_KEY"].filter((k) => !process.env[k]);
}

export async function square(path, init = {}) {
  const res = await fetch(SQUARE_HOST + path, {
    ...init,
    headers: { Authorization: `Bearer ${process.env.SQUARE_ACCESS_TOKEN}`, "Square-Version": SQUARE_VERSION, "Content-Type": "application/json" },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.errors?.[0]?.detail || `Square error ${res.status}`);
  return body;
}

let locationId = process.env.SQUARE_LOCATION_ID;
export async function getLocationId() {
  if (locationId) return locationId;
  const { locations = [] } = await square("/v2/locations");
  const loc = locations.find((l) => l.status === "ACTIVE" && l.currency === "GBP") || locations.find((l) => l.status === "ACTIVE");
  if (!loc) throw new Error("No active Square location found.");
  return (locationId = loc.id);
}

export async function db(path, init = {}) {
  const key = process.env.SUPABASE_SECRET_KEY;
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: key, "Content-Type": "application/json", Prefer: "return=representation",
      ...(key?.startsWith("eyJ") ? { Authorization: `Bearer ${key}` } : {}), // older service_role keys need this too
      ...(init.headers || {}),
    },
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(body?.message || `Database error ${res.status}`);
  return body;
}

export const BOOKING_FIELDS = "id,code,user_id,intro_cover,amount,credit_used,paid,method,status,charge,display_name,booked_by,pitch_link,created_at,square_order_id,card_fee,topup,topup_method,topup_fee,events(title,day,time,kind)";
export async function bookingBy(field, value) {
  const rows = await db(`bookings?${field}=eq.${encodeURIComponent(value)}&select=${BOOKING_FIELDS}`);
  return rows?.[0] || null;
}

// Records a completed Square payment against its booking. Safe to call more than once.
export async function recordPayment(booking, payment) {
  if (!payment || payment.status !== "COMPLETED") return false;
  const fee = (payment.processing_fee || []).reduce((t, f) => t + Number(f.amount_money?.amount || 0), 0) / 100;
  // A kitty top-up paid with the QR: the place was already paid, so only the top-up is recorded.
  if (["link", "card"].includes(booking.topup_method) && Number(booking.topup) > 0 && booking.paid) {
    if (booking.topup_method === "card" && !(fee > 0)) return true;
    await db(`bookings?id=eq.${booking.id}`, { method: "PATCH", body: JSON.stringify({ topup_method: "card", ...(fee > 0 ? { topup_fee: fee } : {}) }) });
    return true;
  }
  // New member offer: one £1 first game per bank card. A card that already had it on another account
  // gets its £1 back, and the place goes back to the full price.
  if (Number(booking.intro_cover) > 0 && !booking.paid) {
    const refused = await introCardCheck(booking, payment);
    if (refused) return refused;
  }
  const update = { paid: true, method: "card" };
  if (fee > 0) update.card_fee = fee;
  // Events: anything paid over the ticket price is the extra contribution chosen in the app,
  // kept on the booking so the event accounts can show it.
  const extra = booking.events?.kind === "event" ? Math.round((Number(payment.amount_money?.amount || 0) / 100 - due(booking)) * 100) / 100 : 0;
  if (extra > 0) update.extra = extra;
  if (booking.paid && booking.method === "card" && !(fee > 0)) return true;
  await db(`bookings?id=eq.${booking.id}`, { method: "PATCH", body: JSON.stringify(update) });
  return true;
}

// ---------- New member offer: one per bank card ----------
// Square gives every card a fingerprint that stays the same on each payment. A £1 first game paid with a
// card that already paid for someone else's £1 first game is refunded, and the place goes back to full price.
// Returns "intro-refused" when that happens, otherwise null (and keeps the card's fingerprint on the booking).
// Everything here is skipped quietly until add-intro-card-check.sql has been run.
const cardOf = (payment) => payment?.card_details?.card?.fingerprint || "";
async function introCardCheck(booking, payment) {
  const fp = cardOf(payment);
  if (!fp) return null; // not a card payment, or Square didn't say
  try {
    await backfillIntroCards();
    const earlier = await db(`bookings?card_fingerprint=eq.${encodeURIComponent(fp)}&intro_cover=gt.0&paid=eq.true&id=neq.${booking.id}&select=id,user_id,display_name,events(day)`);
    const other = (earlier || []).find((b) => b.user_id !== booking.user_id);
    if (!other) {
      await db(`bookings?id=eq.${booking.id}`, { method: "PATCH", body: JSON.stringify({ card_fingerprint: fp }) });
      return null;
    }
    const when = other.events?.day ? ` on ${new Date(`${other.events.day}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Europe/London" })}` : "";
    const note = `Same card as ${other.display_name}'s £1 first game${when}`;
    const pence = Number((payment.total_money || payment.amount_money)?.amount || 0);
    try {
      await square("/v2/refunds", { method: "POST", body: JSON.stringify({
        idempotency_key: `intro-${payment.id}`.slice(0, 45), payment_id: payment.id,
        amount_money: { amount: pence, currency: "GBP" }, reason: "New member offer already used with this card",
      }) });
    } catch (e) {
      // Couldn't refund (e.g. Square permissions): keep the payment, and flag it for the admin to sort out.
      await db(`bookings?id=eq.${booking.id}`, { method: "PATCH", body: JSON.stringify({ card_fingerprint: fp, intro_clash: `${note}. Not refunded automatically: ${e.message}` }) });
      return null;
    }
    // Full price again, unpaid, with no checkout attached. Only if this checkout is still the booking's one.
    await db(`bookings?id=eq.${booking.id}&square_order_id=eq.${encodeURIComponent(payment.order_id || "")}`, { method: "PATCH", body: JSON.stringify({
      amount: Number(booking.amount) + Number(booking.intro_cover), intro_cover: 0, paid: false, square_order_id: null,
      card_fingerprint: fp, intro_refused: true, intro_clash: `${note}. £${(pence / 100).toFixed(2)} refunded, full price now due`,
    }) });
    return "intro-refused";
  } catch (e) {
    console.error("New member card check:", e.message);
    return null; // never lose a payment over this check
  }
}
// The £1 first games paid by card before this check existed: fetch their cards from Square once.
async function backfillIntroCards() {
  const todo = await db("bookings?intro_cover=gt.0&paid=eq.true&method=eq.card&card_fingerprint=is.null&square_order_id=not.is.null&select=id,square_order_id&limit=40");
  for (const b of todo || []) {
    let fp = "";
    try {
      const { order } = await square(`/v2/orders/${b.square_order_id}`);
      const pid = order?.tenders?.find((t) => t.payment_id)?.payment_id;
      if (pid) fp = cardOf((await square(`/v2/payments/${pid}`)).payment);
    } catch {}
    await db(`bookings?id=eq.${b.id}`, { method: "PATCH", body: JSON.stringify({ card_fingerprint: fp || "-" }) });
  }
}

// Asks Square whether this booking's checkout has been paid, and records it if so.
export async function confirmBooking(booking) {
  if (!booking.square_order_id) return settled(booking);
  const { order } = await square(`/v2/orders/${booking.square_order_id}`);
  const paymentId = order?.tenders?.find((t) => t.payment_id)?.payment_id;
  if (!paymentId) return settled(booking);
  const { payment } = await square(`/v2/payments/${paymentId}`);
  const paid = await recordPayment(booking, payment);
  if (paid === "intro-refused") { await applyPayment(payment, null).catch(() => {}); return false; }
  await applyPayment(payment, booking).catch(() => {}); // for the Square check
  return paid || settled(booking);
}
// Paid in full: a kitty top-up sent as a QR isn't paid until Square confirms it.
export const settled = (booking) => booking.paid && booking.topup_method !== "link";
// What's left to pay by card: the QR top-up, or the place less any credit put towards it.
export const due = (booking) => (booking.paid && booking.topup_method === "link" ? Number(booking.topup) : Number(booking.amount) - Number(booking.credit_used || 0));

// A friend's booking is shown as "Guest (Member)". Returns both names, or null for anyone else's booking.
export async function guestNames(booking) {
  // someone added at the pitch and sent a payment link by the organisers
  if (!booking.booked_by && booking.pitch_link) return { guest: booking.display_name, member: "the organisers" };
  if (!booking.booked_by) return null;
  const rows = await db(`profiles?id=eq.${booking.booked_by}&select=name`);
  const member = rows?.[0]?.name || (booking.display_name.match(/\(([^)]*)\)\s*$/) || [])[1] || "";
  const suffix = ` (${member})`;
  const guest = booking.display_name.endsWith(suffix) ? booking.display_name.slice(0, -suffix.length) : booking.display_name;
  return { guest, member };
}

// ---------- Square check: every payment, with what Square kept ----------

const pounds = (m) => Number(m?.amount || 0) / 100;
const feeOf = (payment) => (payment.processing_fee || []).reduce((t, f) => t + Number(f.amount_money?.amount || 0), 0) / 100;

// Which Square orders belong to a subscription. Cached in square_sub_orders, so Square is only
// asked about invoices the app hasn't seen yet.
export async function subscriptionLabel(orderId) {
  if (!orderId) return null;
  const hit = await db(`square_sub_orders?order_id=eq.${encodeURIComponent(orderId)}&select=label`);
  if (hit?.length) return hit[0].label;
  const known = new Set(((await db("square_sub_orders?select=invoice_id")) || []).map((r) => r.invoice_id));
  const subs = [];
  let cursor;
  do {
    const r = await square("/v2/subscriptions/search", { method: "POST", body: JSON.stringify({ cursor, limit: 100, query: { filter: { location_ids: [await getLocationId()] } } }) });
    subs.push(...(r.subscriptions || []));
    cursor = r.cursor;
  } while (cursor);
  let found = null;
  for (const s of subs) {
    const fresh = (s.invoice_ids || []).filter((id) => !known.has(id));
    if (!fresh.length) continue;
    let who = "";
    if (s.customer_id) {
      const { customer: c } = await square(`/v2/customers/${s.customer_id}`).catch(() => ({}));
      who = [c?.given_name, c?.family_name].filter(Boolean).join(" ") || c?.company_name || "";
    }
    const label = `Family Events subscription${who ? ` (${who})` : ""}`;
    const rows = [];
    for (const id of fresh) {
      const { invoice } = await square(`/v2/invoices/${id}`).catch(() => ({}));
      if (!invoice?.order_id) continue;
      rows.push({ order_id: invoice.order_id, invoice_id: id, subscription_id: s.id, label });
      if (invoice.order_id === orderId) found = label;
    }
    if (rows.length) await db("square_sub_orders", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify(rows) });
  }
  return found;
}

// The Family Events subscriptions (Individual, Concessionary and Family) are Square items with "Subscription"
// in their name. A payment for one of them goes into the Family Events fund, however it was taken.
// Returns a label such as "Family Subscription (Name)", or null.
export async function familyItemLabel(payment) {
  if (!payment?.order_id) return null;
  const { order } = await square(`/v2/orders/${payment.order_id}`).catch(() => ({}));
  const item = (order?.line_items || []).find((li) => /subscription/i.test(`${li.name || ""} ${li.variation_name || ""}`));
  if (!item) return null;
  const name = /subscription/i.test(item.name || "") ? item.name : `${item.name || ""} ${item.variation_name || ""}`.trim();
  const who = await customerName(payment.customer_id || order.customer_id);
  return `${name}${who ? ` (${who})` : ""}`;
}
async function customerName(id) {
  if (!id) return "";
  const { customer: c } = await square(`/v2/customers/${id}`).catch(() => ({}));
  return [c?.given_name, c?.family_name].filter(Boolean).join(" ") || c?.company_name || "";
}

// Keeps the app's copy of a Square payment up to date. Subscription payments go into the
// Family Events fund (the database does that, once per payment, and again only for changes).
export async function applyPayment(payment, booking) {
  if (!payment?.id) return null;
  const sub = booking ? null : (await familyItemLabel(payment)) || (await subscriptionLabel(payment.order_id));
  const row = {
    id: payment.id,
    paid_at: payment.created_at,
    status: payment.status,
    gross: pounds(payment.total_money || payment.amount_money),
    fee: feeOf(payment),
    refunded: pounds(payment.refunded_money),
    order_id: payment.order_id || null,
    note: payment.note || "",
    source: payment.source_type || "",
    kind: booking ? "booking" : sub ? "subscription" : "other",
    booking_id: booking?.id || null,
    label: booking ? booking.display_name : sub || payment.note || "",
  };
  return db("rpc/apply_square_payment", { method: "POST", body: JSON.stringify({ p: row }) });
}

// The signed-in person, from the token the app sends. Only organisers and the admin get through.
export async function doorUser(req) {
  const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!token) return null;
  const res = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: process.env.SUPABASE_SECRET_KEY, Authorization: `Bearer ${token}` } });
  if (!res.ok) return null;
  const user = await res.json().catch(() => null);
  if (!user?.id) return null;
  const rows = await db(`profiles?id=eq.${user.id}&select=id,role`);
  return ["organiser", "admin"].includes(rows?.[0]?.role) ? rows[0] : null;
}

// Copies a period's Square payments into the app: marks bookings paid, and files every payment for the
// Square check (Family Events subscriptions go into their fund). Used by Sync from Square and the weekly pull.
export async function syncPayments(from, to) {
  const begin = new Date(`${from}T00:00:00Z`); begin.setUTCHours(begin.getUTCHours() - 1); // UK summer time starts an hour earlier
  const end = new Date(`${to}T23:59:59Z`);
  const payments = [];
  let cursor;
  do {
    const qs = new URLSearchParams({ begin_time: begin.toISOString(), end_time: end.toISOString(), location_id: await getLocationId(), sort_order: "ASC", limit: "100" });
    if (cursor) qs.set("cursor", cursor);
    const r = await square(`/v2/payments?${qs}`);
    payments.push(...(r.payments || []));
    cursor = r.cursor;
  } while (cursor && payments.length < 1000);

  // What the app already has, so unchanged payments are skipped.
  const ids = payments.map((p) => p.id);
  const have = new Map();
  for (let i = 0; i < ids.length; i += 100) {
    const rows = await db(`square_payments?id=in.(${ids.slice(i, i + 100).map(encodeURIComponent).join(",")})&select=id,status,fee,refunded,kind`);
    (rows || []).forEach((r) => have.set(r.id, r));
  }
  const orders = [...new Set(payments.map((p) => p.order_id).filter(Boolean))];
  const bookings = new Map();
  for (let i = 0; i < orders.length; i += 100) {
    const rows = await db(`bookings?square_order_id=in.(${orders.slice(i, i + 100).map(encodeURIComponent).join(",")})&select=${BOOKING_FIELDS}`);
    (rows || []).forEach((b) => bookings.set(b.square_order_id, b));
  }

  let updated = 0, family = 0;
  for (const p of payments) {
    const b = p.order_id ? bookings.get(p.order_id) : null;
    const h = have.get(p.id);
    const fee = feeOf(p);
    // Payments not matched yet are looked at again, in case they're a Family Events subscription.
    const same = h && h.kind !== "other" && h.status === p.status && Number(h.fee) === fee && Number(h.refunded) === pounds(p.refunded_money) && (h.kind === "booking") === !!b;
    if (same) continue;
    const refused = b ? (await recordPayment(b, p)) === "intro-refused" : false;
    const row = await applyPayment(p, refused ? null : b);
    const kept = Array.isArray(row) ? row[0] : row;
    if (kept?.kind === "subscription" && h?.kind !== "subscription") family++;
    if (!h || !(h.status === p.status && Number(h.fee) === fee && h.kind === kept?.kind)) updated++;
  }
  return { checked: payments.length, updated, family };
}
