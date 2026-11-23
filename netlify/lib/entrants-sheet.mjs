// Adds each event application to one Google Sheet of all entrants (every event except football),
// kept as a lasting record.
// Columns: A event date, B event name, C booking code, then one column per generic question (the same
// on every event's form), then "Event question 1, 2, …", each holding "question: answer" for the
// questions that differ from event to event.
// Settings (Netlify environment variables, never in this repo):
//   JOTFORM_API_KEY        Jotform → Settings → API → Create new key (read access)
//   ENTRANTS_SHEET_URL     the web app link from the Apps Script in the Google Sheet (google/entrants-sheet.gs)
//   ENTRANTS_SHEET_SECRET  the same secret word that is in that Apps Script
import { db } from "./square.mjs";

// The generic questions, in column order: [column heading, how to recognise the question].
const GENERIC = [
  ["Applying as", /^applying as/i],
  ["Member", /^member$/i],
  ["Your full name", /^your full name/i],
  ["Your handle", /^your handle/i],
  ["Age", /^age\b/i],
  ["Are you male or female?", /male or female/i],
  ["Do you have your parents' consent?", /parents.? consent/i],
  ["Name of your parent or responsible adult who will attend", /^name of your parent|parental responsibility for you, will accompany/i],
  ["Postcode of residence", /^postcode/i],
  ["Linked applicant's name", /^linked applicant/i],
  ["Are you happy with the About Us and the Welcome & Our Agreement?", /about us/i],
  ["Would you support our future events?", /support our future events/i],
  ["Photos at the end of play", /^photos at the end of play/i],
  ["May we use photos of you on our website, blogs and app?", /document the event/i],
  ["May we use photos of you to advertise future events?", /advertise future/i],
  ["I will view the app within 24 hours before the event", /view the app within 24 hours/i],
  ["I will arrive at least 15 minutes before the start", /arrive at least 15 minutes/i],
];
const NOT_QUESTIONS = new Set(["control_head", "control_text", "control_button", "control_image", "control_divider", "control_collapse", "control_pagebreak", "control_widget_text"]);
const CODE = /^AA-[A-Z0-9]{6}$/;

// A spreadsheet treats text starting with = + - @ as a formula: keep answers as plain text.
const cell = (v) => { const s = String(v ?? "").trim(); return /^[=+\-@]/.test(s) ? `'${s}` : s; };
const answerOf = (a) => {
  if (a.prettyFormat) return a.prettyFormat;
  if (Array.isArray(a.answer)) return a.answer.join(", ");
  if (a.answer && typeof a.answer === "object") return Object.values(a.answer).filter(Boolean).join(" ");
  return a.answer ?? "";
};
const plain = (html) => String(html || "").replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();

export const entrantsSheetOn = () => !!(process.env.JOTFORM_API_KEY && process.env.ENTRANTS_SHEET_URL && process.env.ENTRANTS_SHEET_SECRET);

export async function addToEntrantsSheet(submissionId, bookingCode) {
  if (!entrantsSheetOn() || !submissionId) return;
  const res = await fetch(`https://api.jotform.com/submission/${encodeURIComponent(submissionId)}?apiKey=${encodeURIComponent(process.env.JOTFORM_API_KEY)}`);
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.content) throw new Error(body.message || `Jotform error ${res.status}`);
  const answers = Object.entries(body.content.answers || {})
    .map(([qid, a]) => ({ ...a, qid: Number(qid) }))
    .filter((a) => !NOT_QUESTIONS.has(a.type))
    .sort((x, y) => Number(x.order || x.qid) - Number(y.order || y.qid));

  const [b] = (await db(`bookings?code=eq.${encodeURIComponent(bookingCode)}&select=code,events(title,day)`)) || [];
  const ev = b?.events || {};
  const generic = GENERIC.map(() => "");
  const extra = [];
  // The event's own vetting questions arrive as hidden fields vetA to vetE; their answer boxes are labelled {vetA} etc.
  const vet = Object.fromEntries(answers.filter((a) => /^vet[A-E]$/i.test(a.name || "")).map((a) => [a.name.slice(3).toUpperCase(), answerOf(a)]));
  for (const a of answers) {
    const text = (plain(a.text) || a.name || "").replace(/\{vet([A-E])\}/gi, (x, L) => vet[L.toUpperCase()] || `Vetting question ${L.toUpperCase()}`);
    const value = answerOf(a);
    if (CODE.test(String(value).trim().toUpperCase()) || /booking ?code/i.test(`${a.name} ${text}`)) continue;
    const i = GENERIC.findIndex(([, re]) => re.test(text) || re.test(a.name || ""));
    if (i >= 0) generic[i] = value;
    else if (a.type !== "control_hidden" && a.type !== "control_autoincrement") extra.push(`${text}: ${value}`);
  }
  const headers = ["Event date", "Event", "Booking code", ...GENERIC.map(([h]) => h), ...extra.map((_, i) => `Event question ${i + 1}`)];
  const row = [ev.day || "", ev.title || "", bookingCode, ...generic, ...extra].map(cell);
  const r = await fetch(process.env.ENTRANTS_SHEET_URL, {
    method: "POST",
    headers: { "Content-Type": "text/plain" }, // Apps Script reads the body as text
    body: JSON.stringify({ secret: process.env.ENTRANTS_SHEET_SECRET, headers, row }),
    redirect: "follow",
  });
  const out = await r.json().catch(() => ({}));
  if (!r.ok || out.error) throw new Error(out.error || `Sheet error ${r.status}`);
}
