// Jotform calls this when someone sends the membership application, so the app knows
// they applied (and doesn't remove them after 24 hours) and the admin can read their answers.
// Set up in Jotform: Settings → Integrations → Webhooks → https://<site>/.netlify/functions/jotform-webhook
// Event application forms (e.g. the Speed Chess Tournament) use the same webhook: the app opens the form
// with the booking code (AA-XXXXXX) filled in, and the answers are saved on that booking for the admin.
import { json, db } from "../lib/square.mjs";
import { addToEntrantsSheet } from "../lib/entrants-sheet.mjs";
import { swingId, swingReady, checkSwingId } from "../lib/swingvote.mjs";

const FORM_IDS = ["262877635236064", "262877268047066"]; // current form, then the first one
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async (req) => {
  if (req.method !== "POST") return json({ error: "Use POST." }, 405);
  if (!process.env.SUPABASE_SECRET_KEY) return json({ error: "Not set up." }, 503);
  const form = await req.formData().catch(() => null);
  if (!form) return json({ error: "Unknown form." }, 400);
  let raw = {};
  try { raw = JSON.parse(form.get("rawRequest") || "{}"); } catch {}

  // An event application: one of the answers is the booking code the app filled in.
  const bookingCode = Object.values(raw).map((v) => String(v ?? "").trim().toUpperCase()).find((v) => /^AA-[A-Z0-9]{6}$/.test(v));
  if (!FORM_IDS.includes(String(form.get("formID")))) {
    if (!bookingCode) return json({ ok: true, note: "No booking code on this application." });
    // This event's own vetting questions come in as hidden fields vetA to vetE (the app fills them in),
    // and the answer boxes are labelled {vetA} to {vetE}: put the questions back in place of those labels.
    const vet = {};
    for (const [k, v] of Object.entries(raw)) { const m = /(?:^|_)vet([A-E])$/i.exec(k); if (m && v) vet[m[1].toUpperCase()] = String(v); }
    const answers = String(form.get("pretty") || "").split(/, (?=[A-Za-z{][^:,]{0,200}:)/)
      .filter((l) => !l.includes(bookingCode) && !/^vet[A-E]:/i.test(l))
      .map((l) => l.replace(/\{vet([A-E])\}/gi, (x, L) => vet[L.toUpperCase()] || `Vetting question ${L.toUpperCase()}`))
      .join("\n");
    // The Big Debate: their SwingVote ID (a field named or labelled SwingVote, or an answer like SV-4821).
    const swingKey = Object.keys(raw).find((k) => /swing/i.test(k));
    const sv = swingId(swingKey && raw[swingKey]) || swingId(Object.values(raw).map((v) => String(v ?? "")).find((v) => /^\s*SV\s*-?\s*\d{4,6}\s*$/i.test(v)));
    let rows;
    try {
      rows = await db(`bookings?code=eq.${encodeURIComponent(bookingCode)}&status=in.(pending,booked,waitlist)`, {
        method: "PATCH",
        body: JSON.stringify({ application: answers.slice(0, 8000), application_at: new Date().toISOString() }),
      });
    } catch (e) {
      return json({ error: e.message }, 500); // Jotform retries later
    }
    // Check it on SwingVote now, so the admin sees whose it is. A problem here never loses the application.
    if (sv && rows?.[0]?.id) {
      try {
        if (swingReady()) await checkSwingId(rows[0].id, sv);
        else await db(`bookings?id=eq.${rows[0].id}`, { method: "PATCH", body: JSON.stringify({ swing_id: sv }) });
      } catch (e) { console.error("SwingVote:", e.message); }
    }
    // Also a row in the Google Sheet of all entrants. A problem there never loses the application.
    try {
      await addToEntrantsSheet(String(form.get("submissionID") || raw.submission_id || ""), bookingCode);
      return json({ ok: true });
    } catch (e) {
      console.error("Entrants sheet:", e.message);
      return json({ ok: true, note: `Entrants sheet not updated: ${e.message}` });
    }
  }
  const idKey = Object.keys(raw).find((k) => /_memberId$/i.test(k));
  const memberId = String((idKey && raw[idKey]) || "").trim();
  if (!UUID.test(memberId)) return json({ ok: true, note: "No member id on this submission." });

  // One answer per line, without the hidden fields.
  const answers = String(form.get("pretty") || "")
    .split(/, (?=[A-Za-z][^:,]{0,60}:)/)
    .filter((line) => !/^(member ?id|email):/i.test(line))
    .join("\n");
  try {
    const waiting = await db(`profiles?id=eq.${memberId}&approved=eq.false&select=id`);
    if (!waiting.length) return json({ ok: true, note: "Not waiting for approval." });
    await db("applications?on_conflict=user_id", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify({ user_id: memberId, submitted_at: new Date().toISOString(), answers }),
    });
    return json({ ok: true });
  } catch (e) {
    return json({ error: e.message }, 500); // Jotform retries later
  }
};
