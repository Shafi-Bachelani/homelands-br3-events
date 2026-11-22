// BR3 event entrants: paste this into the Google Sheet (Extensions → Apps Script), replacing what's there.
// The app sends each event application here, and it lands as one row on the "All entrants" tab.
// Rows are deleted 7 days after their event (column A), as the application form promises.
//
// Setup, once:
//  1. Change SECRET below to a long word only you know, and Save.
//  2. Choose "setup" in the function list at the top and press Run. Allow the permissions it asks for.
//  3. Deploy → New deployment → type "Web app". Execute as: Me. Who has access: Anyone. Deploy.
//  4. Copy the Web app URL. In Netlify (Site configuration → Environment variables) add
//     ENTRANTS_SHEET_URL = that URL, ENTRANTS_SHEET_SECRET = your SECRET word,
//     JOTFORM_API_KEY = a key from Jotform → Settings → API (read access).

const SECRET = "change-me-to-a-long-secret-word";
const TAB = "All entrants";
const KEEP_DAYS = 7;

function doPost(e) {
  let body;
  try { body = JSON.parse(e.postData.contents); } catch (err) { return reply({ error: "Bad request" }); }
  if (!body || body.secret !== SECRET || SECRET.indexOf("change-me") === 0) return reply({ error: "Not allowed" });
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sh = ss.getSheetByName(TAB) || ss.insertSheet(TAB, 0);
    const headers = body.headers || [];
    const row = body.row || [];
    const width = Math.max(sh.getLastColumn(), 1);
    const current = sh.getRange(1, 1, 1, width).getValues()[0];
    // Headings: written the first time, and extended when an event has more event questions.
    if (headers.length > current.filter(String).length) {
      sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight("bold").setWrap(true);
      sh.setFrozenRows(1);
      sh.setFrozenColumns(2);
    }
    // Text, not dates or numbers, except column A (the event date), so nothing is changed by the sheet.
    const at = findCode(sh, row[2]) || sh.getLastRow() + 1; // the same booking sending the form again replaces its row
    sh.getRange(at, 2, 1, Math.max(row.length - 1, 1)).setNumberFormat("@");
    sh.getRange(at, 1, 1, row.length).setValues([row]);
    sh.getRange(at, 1).setNumberFormat("ddd d mmm yyyy");
    return reply({ ok: true });
  } finally {
    lock.releaseLock();
  }
}

function findCode(sh, code) {
  if (!code || sh.getLastRow() < 2) return 0;
  const codes = sh.getRange(2, 3, sh.getLastRow() - 1, 1).getValues();
  for (let i = 0; i < codes.length; i++) if (String(codes[i][0]) === String(code)) return i + 2;
  return 0;
}

// Deletes rows whose event (column A) was more than 7 days ago. Runs every morning once set up.
function deleteOldRows() {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(TAB);
  if (!sh || sh.getLastRow() < 2) return;
  const cutoff = new Date();
  cutoff.setHours(0, 0, 0, 0);
  cutoff.setDate(cutoff.getDate() - KEEP_DAYS);
  const dates = sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues();
  for (let i = dates.length - 1; i >= 0; i--) {
    const v = dates[i][0];
    const d = v instanceof Date ? v : new Date(String(v));
    if (!isNaN(d) && d < cutoff) sh.deleteRow(i + 2);
  }
}

// Run once: makes the "All entrants" tab and the daily clear-out at about 6am.
function setup() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss.getSheetByName(TAB)) ss.insertSheet(TAB, 0);
  ScriptApp.getProjectTriggers().filter((t) => t.getHandlerFunction() === "deleteOldRows").forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger("deleteOldRows").timeBased().everyDays(1).atHour(6).create();
}

function reply(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
