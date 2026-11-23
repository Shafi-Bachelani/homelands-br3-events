// Race engine: photo check-in races (car, Tube, mosque tour, cycling) for people booked on the race.
// Opened at #race:<event id>. Talks to the database through the race_* functions (supabase/add-race-engine.sql).
// Uses the app's helpers through window.BR3 (set in app.js).
(() => {
  const MODES = {
    car: { name: "Car race", icon: "🚗", noun: "spot",
      reveal: "Everyone out of the car. Driver and navigator both in the selfie, at your secret spot, with the landmark or shop sign behind you.",
      visit: "Everyone out of the car. Driver and navigator both in the selfie, with the landmark or shop sign behind you.",
      finish: "Driver and navigator both in the selfie at the finish." },
    tube: { name: "Tube challenge", icon: "🚇", noun: "station",
      reveal: "Come up to street level. Whole team in front of the station frontage, with the roundel or station name in the shot.",
      visit: "Come up to street level. Whole team in front of the station frontage, with the roundel or station name in the shot.",
      finish: "Whole team at the finish." },
    mosque: { name: "Mosque tour", icon: "🕌", noun: "mosque",
      reveal: "Whole team inside the prayer hall or courtyard, outside prayer times, with permission.",
      visit: "Whole team inside the prayer hall or courtyard, outside prayer times, with permission.",
      finish: "Whole team at the finish." },
    bike: { name: "Cycling", icon: "🚲", noun: "landmark",
      reveal: "Rider with their bike at your secret landmark, landmark in the shot.",
      visit: "Rider with their bike at the landmark, landmark in the shot.",
      finish: "Rider with their bike at the finish." },
  };
  const TRACCAR_URL = "https://nacooqfqrnfbmrtiqlxt.supabase.co/functions/v1/traccar";
  const ROLES = { driver: "Driver", navigator: "Navigator", member: "Team member" };
  let B, $, esc, sb, S = null, ev = null, tab = "team", offset = 0, timer = null, alive = () => false, root = null;
  let fix = null, watchId = null, sharing = false, lastPing = 0, wake = null, map = null, layers = null, trails = {}, trailAt = 0, pick = null;
  const thumbs = new Map();
  const key = (k) => `race-${k}-${ev?.id}`;
  const store = { get: (k) => { try { return localStorage.getItem(key(k)); } catch { return null; } }, set: (k, v) => { try { v == null ? localStorage.removeItem(key(k)) : localStorage.setItem(key(k), v); } catch {} } };

  // ---------- small helpers ----------
  const now = () => new Date(Date.now() + offset);   // server time
  const M = () => MODES[ev.mode] || MODES.car;
  const phase = () => (ev.end_at ? "ended" : ev.start_at ? "racing" : ev.reveal_at ? "reveal" : "setup");
  const team = (id) => S.teams.find((t) => t.id === id);
  const mine = () => team(S.my_team);
  const live = (id) => S.live.find((l) => l.team_id === id);
  const distM = (a, b, c, d) => { const r = (x) => (x * Math.PI) / 180, dl = r(c - a), dg = r(d - b);
    const h = Math.sin(dl / 2) ** 2 + Math.cos(r(a)) * Math.cos(r(c)) * Math.sin(dg / 2) ** 2; return 2 * 6371000 * Math.asin(Math.sqrt(h)); };
  const fmtDist = (m) => (m == null ? "?" : m < 1000 ? `${Math.round(m)} m` : `${(m / 1609.344).toFixed(1)} miles`);
  const hm = (d) => new Date(d).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/London" });
  const hms = (d) => new Date(d).toLocaleTimeString("en-GB", { timeZone: "Europe/London" });
  const stampDate = (d) => d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "Europe/London" }) + " · " + hms(d);
  const agoS = (d) => Math.round((now() - new Date(d)) / 1000);
  const agoTxt = (d) => { const s = agoS(d); return s < 60 ? `${Math.max(s, 0)} s ago` : s < 3600 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`; };
  const mins = (ms) => { const m = Math.round(ms / 60000); return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`; };
  const visits = (tid, all = false) => S.checkins.filter((c) => c.team_id === tid && c.kind === "visit" && (all || c.status !== "revoked"));
  const reveal = (tid) => S.checkins.find((c) => c.team_id === tid && c.kind === "reveal" && c.status !== "revoked");
  const finish = (tid) => S.checkins.find((c) => c.team_id === tid && c.kind === "finish" && c.status !== "revoked");
  const others = (tid) => S.teams.filter((t) => t.id !== tid);
  const placeOf = (c) => (c.kind === "finish" ? ev.finish_name || "Finish" : (team(c.kind === "visit" ? c.target : c.team_id)?.spot_name || "Secret spot"));
  const badge = (c) => (c.status === "ok" ? `<span class="tag">🏅 ${c.dist_m != null ? `GPS ${fmtDist(c.dist_m)} ✓` : "Approved"}</span>`
    : c.status === "held" ? `<span class="tag gold">⏳ Medal held · ${c.gps ? `GPS ${fmtDist(c.dist_m)} away` : "no GPS"}</span>`
    : `<span class="tag warn">Revoked${c.note ? `: ${esc(c.note)}` : ""}</span>`);
  const loadScript = (src) => new Promise((ok, no) => { const s = document.createElement("script"); s.src = src; s.onload = ok; s.onerror = () => no(new Error("The map didn't load. Check your signal and try again.")); document.head.appendChild(s); });
  let leafletP = null;
  const leaflet = () => leafletP || (leafletP = (() => { const l = document.createElement("link"); l.rel = "stylesheet"; l.href = "vendor/leaflet.css"; document.head.appendChild(l); return loadScript("vendor/leaflet.js"); })().catch((e) => { leafletP = null; throw e; }));
  const tiles = (m) => L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "© OpenStreetMap" }).addTo(m);
  const pin = (html, cls = "") => L.divIcon({ className: "race-pin " + cls, html, iconSize: null });

  // ---------- GPS ----------
  function startWatch() {
    if (watchId != null || !navigator.geolocation) return;
    watchId = navigator.geolocation.watchPosition((p) => {
      fix = { lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy, speed: p.coords.speed, t: Date.now() };
      if (sharing && Date.now() - lastPing > 4500 && ev && S?.my_team) {
        lastPing = Date.now();
        sb.rpc("race_ping", { p_event: ev.id, p_lat: fix.lat, p_lng: fix.lng, p_speed_mph: fix.speed == null ? null : fix.speed * 2.23694, p_acc: fix.acc }).then(() => {}, () => {});
      }
      document.dispatchEvent(new CustomEvent("race-fix"));
    }, () => {}, { enableHighAccuracy: true, maximumAge: 2000, timeout: 20000 });
  }
  function stopWatch() { if (watchId != null && !sharing) { navigator.geolocation.clearWatch(watchId); watchId = null; } }
  // A fresh fix (waits up to 12 s), or the last one we had.
  function getFix() {
    return new Promise((ok) => {
      if (fix && Date.now() - fix.t < 10000) return ok(fix);
      if (!navigator.geolocation) return ok(fix);
      navigator.geolocation.getCurrentPosition((p) => { fix = { lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy, speed: p.coords.speed, t: Date.now() }; ok(fix); },
        () => ok(fix), { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 });
    });
  }
  async function keepAwake() { try { if (sharing && "wakeLock" in navigator && document.visibilityState === "visible") wake = await navigator.wakeLock.request("screen"); } catch {} }
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && sharing) keepAwake(); });
  function setSharing(on) {
    sharing = on; store.set("share", on ? "1" : null);
    if (on) { startWatch(); keepAwake(); } else { try { wake?.release(); } catch {} wake = null; stopWatch(); }
  }

  // ---------- loading ----------
  async function load() {
    const t0 = Date.now();
    S = await B.q(sb.rpc("race_state", { p_event: ev.id }));
    offset = new Date(S.now) - (t0 + Date.now()) / 2;
    ev = S.event;
  }
  const sig = () => JSON.stringify([S.event, S.teams, S.checkins, S.my_team, S.booked]);

  async function screen(el, aliveFn, id) {
    B = window.BR3; $ = B.$; esc = B.esc; sb = B.sb; alive = aliveFn; root = el;
    if (!B.me()) return B.needSignIn(el, "see the race");
    B.loading(el);
    ev = { id };
    try { await load(); } catch (e) {
      el.innerHTML = `<div class="empty"><h2>🏁 The race</h2><p class="muted" style="font-size:17px;line-height:1.5">${esc(e.message)}</p><button class="btn solid" data-go="events" style="margin-top:16px">Back to events</button></div>`; return;
    }
    if (!alive()) return;
    if (!ev.mode) { el.innerHTML = `<div class="empty"><h2>This event isn't a race</h2></div>`; return; }
    if (store.get("share") && S.my_team) setSharing(true);
    const fan = !S.entrant && !S.admin;   // following the race: live map and leaderboard only
    tab = store.get("tab") || (phase() === "racing" || fan ? "map" : "team");
    if (tab === "admin" && !S.admin) tab = "team";
    if (fan && !["map", "board", "talk"].includes(tab)) tab = "map";
    el.innerHTML = `<div class="race pad">
      <div class="race-head"><div><small class="muted">${M().icon} ${M().name}</small><h1>${esc(ev.title)}</h1></div><span class="tag ${phase() === "racing" ? "" : "gold"}" id="rPhase"></span></div>
      <div class="tabs-scroll" id="rTabs">${(fan ? [["map", "Live map"], ["talk", "Commentary"], ["board", "Leaderboard"]] : [["team", "My team"], ["map", "Live map"], ["talk", "Commentary"], ["photos", "Photos"], ["board", "Leaderboard"], ...(S.admin ? [["admin", "Admin"]] : [])])
        .map(([k, v]) => `<button data-rtab="${k}" class="${k === tab ? "on" : ""}">${v}</button>`).join("")}</div>
      ${fan ? `<p class="muted small" style="margin:0 0 8px">You're following the race. Secret spots appear as each team reveals theirs.</p>` : ""}
      <div id="rBody"></div></div>`;
    el.querySelectorAll("[data-rtab]").forEach((b) => (b.onclick = () => { tab = b.dataset.rtab; store.set("tab", tab); el.querySelectorAll("[data-rtab]").forEach((x) => x.classList.toggle("on", x === b)); draw(true); }));
    draw(true);
    clearInterval(timer);
    let last = sig();
    timer = setInterval(async () => {
      if (!alive()) { clearInterval(timer); timer = null; if (!sharing) stopWatch(); map = null; return; }
      if (document.visibilityState !== "visible" || document.querySelector(".race-cam")) return;
      try { await load(); } catch { return; }
      if (!alive()) return;
      const s = sig(), changed = s !== last; last = s;
      const typing = root.contains(document.activeElement) && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName);
      if (tab === "map") drawMap(false);
      else if (changed && !typing && B.modalClosed()) draw(false);
      else if (tab === "team") liveBits();
    }, 6000);
  }

  function draw(fresh) {
    if (!alive()) return;
    $("#rPhase", root).textContent = { setup: "Getting ready", reveal: "Reveals open", racing: "Race on", ended: "Race over" }[phase()];
    const body = $("#rBody", root);
    if (tab !== "map") map = null;
    if (tab === "map") { if (fresh || !map) { body.innerHTML = `<div id="rMap" class="race-map"></div><div id="rTeams" class="chips" style="margin-top:8px"></div><div id="rStats"></div>`; drawMap(true); } else drawMap(false); return; }
    const y = B.view.scrollTop;
    body.innerHTML = { team: teamTab, photos: photosTab, board: boardTab, admin: adminTab, talk: talkTab }[tab]();
    ({ team: wireTeam, photos: wirePhotos, board: () => {}, admin: wireAdmin, talk: () => {} })[tab](body);
    if (!fresh) B.view.scrollTo(0, y);
  }

  // ---------- My team ----------
  function teamTab() {
    const t = mine(), ph = phase();
    if (!t) {
      return `${ph === "racing" || ph === "ended" ? '<div class="note">The race has started. Ask the admin if you need to be put in a team.</div>' : `
        <div class="card race-card"><h2>Join a team</h2><p class="muted">Teams are usually a driver and a navigator, and can be bigger. Only go with a driver you feel comfortable and safe with.</p>
        ${S.teams.length ? S.teams.map((x) => `<div class="race-row"><span class="dot-c" style="background:${x.color}"></span><div style="flex:1;min-width:0"><b>${esc(x.name)}</b><div class="muted small">${x.members.map((m) => `${esc(m.name)} (${ROLES[m.role].toLowerCase()})`).join(", ")}</div></div><button class="btn small" data-rjoin="${x.id}">Join</button></div>`).join("") : '<p class="muted">No teams yet. Start one below.</p>'}</div>
        <div class="card race-card"><h2>Start a team</h2><label>Team name</label><input id="rName" maxlength="40" placeholder="e.g. Team Oblivion">
        <label>Your role</label><select id="rRole">${roleOpts(ev.mode === "car" ? "navigator" : "member")}</select>
        <button class="btn solid block" id="rCreate" style="margin-top:12px">Start the team</button></div>`}
        ${S.admin ? '<p class="muted">You\'re the admin, so you can see everything without being in a team. Use the Admin tab to run the race.</p>' : ""}`;
    }
    const mineV = visits(t.id), ok = mineV.filter((c) => c.status === "ok").length, tot = others(t.id).length, done = !!finish(t.id), rv = reveal(t.id);
    const left = others(t.id).filter((x) => !mineV.some((c) => c.target === x.id));
    const action = ph === "setup" ? `<div class="note">When the admin opens reveals, drive to your secret spot. Your first selfie there reveals it to everyone.</div>`
      : ph === "reveal" && !rv ? `<button class="btn solid block race-big" data-rcam="reveal">📸 Reveal: take our selfie at our spot</button>`
      : ph === "reveal" ? `<div class="note">Spot revealed ✓. Wait for the countdown. Don't move off before GO.</div>`
      : ph === "racing" && done ? `<div class="note">🏁 You've finished at ${hm(finish(t.id).taken_at)}. Well done!</div>`
      : ph === "racing" && !rv ? `<button class="btn solid block race-big" data-rcam="reveal">📸 We're late: reveal our spot now</button>`
      : ph === "racing" && left.length ? `<button class="btn solid block race-big" data-rcam="visit">📸 Check in here</button>`
      : ph === "racing" ? `<button class="btn solid block race-big" data-rcam="finish">🏁 Take our finish selfie</button>` : `<div class="note">The race is over.</div>`;
    return `
      <div class="card race-card"><div class="row-b"><div><small class="muted">Your team</small><h2 style="margin:2px 0"><span class="dot-c" style="background:${t.color}"></span> ${esc(t.name)}</h2></div><span class="tag gold">🏅 ${ok} of ${tot}</span></div>
        <p class="muted" style="margin:6px 0 0">${t.members.map((m) => `${esc(m.name)} (${ROLES[m.role].toLowerCase()})`).join(" · ")}</p>
        ${ph === "setup" || ph === "reveal" ? `<button class="btn small" id="rLeave" style="margin-top:10px">Leave this team</button>` : ""}</div>
      ${action}
      <p class="muted small" style="margin:6px 2px 0">${esc(M()[ph === "racing" && done ? "finish" : ph === "racing" && rv ? "visit" : "reveal"])} The app's own camera only. Every selfie is stamped with the date and time.</p>
      <div class="card race-card"><div class="row-b"><b>Your secret ${M().noun}</b>${rv ? '<span class="tag">Revealed</span>' : t.spot_lat != null ? '<span class="tag gold">Secret</span>' : '<span class="tag warn">Not set</span>'}</div>
        ${t.spot_lat != null ? `<p style="margin:6px 0 0"><b>${esc(t.spot_name)}</b></p>` : `<p class="muted">Pick a place no more than ${limitsTxt()}. Only your team and this event's supervisors can see it until you reveal it.</p>`}
        ${!rv ? `<button class="btn block" id="rSpot" style="margin-top:10px">${t.spot_lat != null ? "Change our spot" : "Set our secret spot"}</button>` : ""}</div>
      <div class="card race-card"><b>Am I inside the boundary?</b><p class="muted" style="margin:4px 0 8px">Check before you go live. Uses this phone's GPS.</p>
        <button class="btn block" id="rWhere">📍 Check where I am</button><div id="rWhereOut"></div></div>
      <div class="card race-card"><b>Other teams' ${M().noun}s</b>
        ${others(t.id).map((x) => { const c = mineV.find((v) => v.target === x.id);
          return `<div class="race-row"><div class="medal ${c?.status === "ok" ? "got" : ""}">${c?.status === "ok" ? "🏅" : c ? "⏳" : "·"}</div><div style="flex:1;min-width:0">${x.revealed ? `<b>${esc(x.spot_name || "?")}</b>` : '<span class="muted">Secret until revealed</span>'}<div class="muted small">${esc(x.name)}${c ? ` · ${hm(c.taken_at)}` : ""}</div></div>${c ? badge(c) : ""}</div>`; }).join("") || '<p class="muted">No other teams yet.</p>'}
        <div class="race-row"><div class="medal">🏁</div><div style="flex:1"><b>Finish: ${esc(ev.finish_name || "to be announced")}</b><div class="muted small">${done ? `Finished ${hm(finish(t.id).taken_at)}` : "After every other spot"}</div></div></div></div>
      ${t.adjustments.length ? `<div class="card race-card"><b>Time adjustments</b>${t.adjustments.map((a) => `<div class="muted small">${a.minutes > 0 ? "+" : "−"}${Math.abs(a.minutes)} min · ${esc(a.reason)}</div>`).join("")}</div>` : ""}
      <div class="card race-card"><b>Live tracking</b>
        <p class="muted" style="margin:4px 0 8px">The navigator's phone sends your position and speed with <b>Traccar Client</b> (free), even with the screen locked. We'll set it up together at the meeting point.</p>
        <div class="note small" style="margin:8px 0"><b>Traccar Client must be installed on the phone first.</b> The "Fill in" button below only works once the app is on the phone. Without it, Safari says "address is invalid".</div>
        <p class="small" style="margin:8px 0 4px"><b>1.</b> Install it (or update it if you already have it):</p>
        ${storeBtns()}
        <p class="small" style="margin:10px 0 4px"><b>2.</b> Come back here and tap:</p>
        <a class="btn solid block" id="rTraccar" href="${esc(traccarLink(t))}">📡 Fill in ${esc(t.name)}'s settings</a>
        <p class="muted small" style="margin:6px 0 0"><b>3.</b> In Traccar Client turn on <b>Service status</b>, allow location "Always" and turn off Low Power Mode.</p>
        <button class="btn block" id="rTraccarHelp" style="margin-top:8px">Need more help?</button>
        <div id="rLive"></div>
        <label class="check" style="margin-top:10px"><input type="checkbox" id="rShare" ${sharing ? "checked" : ""}> Also share our position from this phone while this screen is open (keeps the screen on)</label></div>`;
  }
  // Traccar Client can be filled in from a link (org.traccar.client://config?url=…&id=…). Android needs it as an intent link.
  const traccarQuery = (t) => `url=${encodeURIComponent(TRACCAR_URL)}&id=${encodeURIComponent(t.track_code || "")}&interval=5&distance=0&accuracy=highest`;
  const traccarLink = (t) => (/android/i.test(navigator.userAgent)
    ? `intent://config?${traccarQuery(t)}#Intent;scheme=org.traccar.client;package=org.traccar.client;end`
    : `org.traccar.client://config?${traccarQuery(t)}`);
  const IOS_STORE = "https://apps.apple.com/app/traccar-client/id843156974", PLAY_STORE = "https://play.google.com/store/apps/details?id=org.traccar.client";
  const storeBtns = () => {
    const ua = navigator.userAgent, ios = /iphone|ipad|ipod/i.test(ua) || (/macintosh/i.test(ua) && navigator.maxTouchPoints > 1), and = /android/i.test(ua);
    const a = (h, t, st = "") => `<a class="btn block" href="${h}" target="_blank" rel="noopener"${st}>⬇️ ${t}</a>`;
    return ios ? a(IOS_STORE, "Get Traccar Client (App Store)") : and ? a(PLAY_STORE, "Get Traccar Client (Google Play)")
      : `<div class="row" style="gap:6px">${a(IOS_STORE, "App Store", ' style="flex:1;width:auto;min-width:0"')}${a(PLAY_STORE, "Google Play", ' style="flex:1;width:auto;min-width:0"')}</div>`;
  };
  // Pop-up with the QR code and the by-hand steps. Shown from the team tab and, for staff, per team on the Admin tab.
  function traccarHelp(t) {
    B.modal(`<button class="close" aria-label="Close">×</button><h2>Traccar for ${esc(t.name)}</h2>
      <p class="small"><b>"Address is invalid" or nothing happens?</b> Traccar Client isn't on the phone yet, or it's an old version. Install or update it from the App Store or Google Play, then tap the button again.</p>
      ${storeBtns()}
      <p class="small" style="margin:12px 0 4px"><b>Set up from another phone:</b> point the navigator's camera at this code and open it in Traccar Client.</p>
      <div id="thQr" class="qr" style="margin:6px 0"></div>
      <p class="small" style="margin:12px 0 4px"><b>Or type it in.</b> In Traccar Client's settings:</p>
      <ol class="race-steps"><li>Device identifier: <b class="mono">${esc(t.track_code || "")}</b> <button class="btn small" data-copy="${esc(t.track_code || "")}">Copy</button></li>
        <li>Server URL: <span class="mono small" style="word-break:break-all">${TRACCAR_URL}</span> <button class="btn small" data-copy="${TRACCAR_URL}">Copy</button></li>
        <li>Location accuracy: Highest. Interval: 5 seconds. Distance: 0.</li>
        <li>Allow location "Always", and turn off Low Power Mode.</li>
        <li>Turn on <b>Service status</b>.</li></ol>
      <p class="muted small">You'll see "Last position … from Traccar" on the team tab once it's working.</p>`, (m) => {
      B.qr($("#thQr", m), `org.traccar.client://config?${traccarQuery(t)}`, 190);
      wireCopy(m);
    });
  }
  const wireCopy = (el) => el.querySelectorAll("[data-copy]").forEach((b) => (b.onclick = async () => { try { await navigator.clipboard.writeText(b.dataset.copy); B.toast("Copied"); } catch { B.toast(b.dataset.copy); } }));
  const limitsTxt = () => (ev.area_miles != null ? `${Number(ev.area_miles)} miles from ${esc(ev.home_name || "the meeting point")}` : "the distance the admin sets");
  const roleOpts = (sel) => Object.entries(ROLES).map(([k, v]) => `<option value="${k}" ${k === sel ? "selected" : ""}>${v}</option>`).join("");
  function liveBits() {
    const box = $("#rLive", root); if (!box) return;
    const l = live(S.my_team);
    box.innerHTML = l ? `<div class="note small">Last position ${agoTxt(l.at)} from ${l.source === "traccar" ? "Traccar" : "the app"}${l.speed_mph != null ? ` · ${Math.round(l.speed_mph)} mph` : ""}${l.max_mph != null && ev.speed_cap ? ` · top ${Math.round(l.max_mph)} mph (cap ${ev.speed_cap})` : ""}${l.batt != null ? ` · battery ${Math.round(l.batt)}%` : ""}${agoS(l.at) > 120 ? " · <b>offline</b>" : " ✓"}</div>` : '<p class="muted small">No position received yet.</p>';
  }
  function wireTeam(el) {
    el.querySelectorAll("[data-rjoin]").forEach((b) => (b.onclick = () => {
      const x = team(b.dataset.rjoin);
      B.modal(`<button class="close" aria-label="Close">×</button><h2>Join ${esc(x.name)}</h2><label>Your role</label><select id="jRole">${roleOpts(x.members.some((m) => m.role === "driver") ? "navigator" : "driver")}</select><div class="form-actions"><button class="btn solid block" id="jGo">Join the team</button></div>`, (m) => {
        $("#jGo", m).onclick = async () => { try { await B.q(sb.rpc("race_join_team", { p_team: x.id, p_role: $("#jRole", m).value })); B.closeModal(); B.toast(`You're in ${x.name}`); await reload(); } catch (e) { B.fail(e); } };
      });
    }));
    if ($("#rCreate", el)) $("#rCreate", el).onclick = async () => {
      const n = $("#rName", el).value.trim(); if (!n) return B.toast("Give your team a name");
      try { await B.q(sb.rpc("race_create_team", { p_event: ev.id, p_name: n, p_role: $("#rRole", el).value })); B.toast("Team started. Others can now join it"); await reload(); } catch (e) { B.fail(e); }
    };
    if ($("#rLeave", el)) $("#rLeave", el).onclick = () => B.modal(`<button class="close" aria-label="Close">×</button><h2>Leave ${esc(mine().name)}?</h2><p class="muted">If you're the last one in it, the team and its secret spot are removed.</p><div class="form-actions"><button class="btn block danger" id="lGo">Leave the team</button></div>`, (m) => {
      $("#lGo", m).onclick = async () => { try { await B.q(sb.rpc("race_leave", { p_event: ev.id })); B.closeModal(); setSharing(false); B.toast("You've left the team"); await reload(); } catch (e) { B.fail(e); } };
    });
    if ($("#rSpot", el)) $("#rSpot", el).onclick = () => spotPicker(mine());
    if ($("#rWhere", el)) $("#rWhere", el).onclick = whereAmI;
    if ($("#rShare", el)) $("#rShare", el).onchange = (e) => { setSharing(e.target.checked); B.toast(e.target.checked ? "Sharing from this phone. Keep this screen open" : "Stopped sharing from this phone"); };
    if ($("#rTraccarHelp", el)) $("#rTraccarHelp", el).onclick = () => traccarHelp(mine());
    // If the page is still showing a couple of seconds after the tap, the app didn't open: say why.
    if ($("#rTraccar", el)) $("#rTraccar", el).onclick = () => {
      let left = false; const off = () => (left = true);
      window.addEventListener("blur", off, { once: true }); document.addEventListener("visibilitychange", off, { once: true });
      setTimeout(() => { window.removeEventListener("blur", off); document.removeEventListener("visibilitychange", off); if (!left && document.visibilityState === "visible") B.toast("Traccar didn't open. Install or update Traccar Client first (Need more help?)"); }, 2500);
    };
    el.querySelectorAll("[data-rcam]").forEach((b) => (b.onclick = () => camera(b.dataset.rcam)));
    liveBits();
  }
  async function reload() { try { await load(); } catch (e) { return B.fail(e); } draw(false); }

  // "Am I inside the boundary?": distance to the meeting point (race area), to our spot and to the next spots.
  async function whereAmI() {
    const out = $("#rWhereOut", root); out.innerHTML = '<p class="muted">Finding you…</p>';
    const f = await getFix();
    if (!f) { out.innerHTML = '<div class="note">Couldn\'t get your location. Allow location for this app in your phone\'s settings, and try outside.</div>'; return; }
    const t = mine(), rows = [];
    const line = (label, m, limit, unit) => rows.push(`<div class="race-row"><div style="flex:1">${label}</div><b class="${m <= limit ? "ok-t" : "warn-t"}">${fmtDist(m)} ${m <= limit ? "✓ inside" : `✗ ${unit === "mi" ? "outside the area" : "outside by " + fmtDist(m - limit)}`}</b></div>`);
    if (ev.home_lat != null && ev.area_miles != null && phase() === "setup") line(`From ${esc(ev.home_name || "the meeting point")} (race area ${Number(ev.area_miles)} miles)`, distM(f.lat, f.lng, ev.home_lat, ev.home_lng), ev.area_miles * 1609.344, "mi");
    if (t?.spot_lat != null) line(`From our spot, ${esc(t.spot_name)} (boundary ${t.radius_m} m)`, distM(f.lat, f.lng, t.spot_lat, t.spot_lng), t.radius_m);
    if (phase() === "racing" && t) others(t.id).filter((x) => x.spot_lat != null).forEach((x) => line(`From ${esc(x.spot_name)} (boundary ${x.radius_m} m)`, distM(f.lat, f.lng, x.spot_lat, x.spot_lng), x.radius_m));
    if (phase() === "racing" && ev.finish_lat != null) line(`From the finish, ${esc(ev.finish_name || "")}`, distM(f.lat, f.lng, ev.finish_lat, ev.finish_lng), ev.radius_m);
    out.innerHTML = `<p class="muted small" style="margin:8px 0 0">GPS accurate to about ${Math.round(f.acc)} m, ${agoTxt(new Date(Date.now() + offset - (Date.now() - f.t)))}.</p>${rows.join("") || '<p class="muted">Nothing to check yet: set your secret spot first.</p>'}`;
  }

  // ---------- picking a place on the map (secret spot, meeting point, finish) ----------
  async function pickPlace({ title, name, lat, lng, withName = true, area = true, onSave }) {
    B.modal(`<button class="close" aria-label="Close">×</button><h2>${esc(title)}</h2>
      ${withName ? `<label>Name of the place</label><input id="pName" maxlength="120" value="${esc(name || "")}" placeholder="e.g. Crystal Palace dinosaurs">` : ""}
      <label>Find a postcode (or tap the map to drop the pin)</label><div class="row" style="gap:6px"><input id="pPc" placeholder="e.g. BR3 3XN" style="flex:1"><button class="btn small" id="pFind">Find</button></div>
      <button class="btn small" id="pHere" style="margin-top:8px">📍 Use where I am now</button>
      <div id="pMap" class="race-map small-map" style="margin-top:10px"></div><div id="pInfo" class="muted small" style="margin-top:6px">Tap the map to drop the pin.</div>
      <div class="form-actions"><button class="btn solid block" id="pSave">Save</button></div>`, async (m) => {
      try { await leaflet(); } catch (e) { $("#pInfo", m).textContent = e.message; return; }
      const c = lat != null ? [lat, lng] : ev.home_lat != null ? [ev.home_lat, ev.home_lng] : [51.4, -0.05];
      const pm = L.map($("#pMap", m), { zoomControl: true }).setView(c, lat != null ? 15 : 11); tiles(pm);
      if (area && ev.home_lat != null) {
        L.marker([ev.home_lat, ev.home_lng], { icon: pin("📍") }).addTo(pm);
        if (ev.area_miles != null) L.circle([ev.home_lat, ev.home_lng], { radius: ev.area_miles * 1609.344, color: "#3fb98c", weight: 2, fillOpacity: 0.04 }).addTo(pm);
      }
      let mk = null, pos = lat != null ? { lat, lng } : null;
      const place = async (p, zoom) => {
        pos = p; mk ? mk.setLatLng(p) : (mk = L.marker(p, { draggable: true, icon: pin("📌", "big") }).addTo(pm).on("dragend", () => place(mk.getLatLng())));
        if (zoom) pm.setView(p, 16);
        const info = $("#pInfo", m), bits = [];
        if (area && ev.home_lat != null) { const mi = distM(p.lat, p.lng, ev.home_lat, ev.home_lng) / 1609.344; bits.push(`${mi.toFixed(1)} miles from ${esc(ev.home_name || "the meeting point")}${ev.area_miles != null ? (mi <= ev.area_miles ? " ✓" : ` ✗ (limit ${Number(ev.area_miles)})`) : ""}`); }
        info.innerHTML = bits.join(" · ") || "Pin dropped.";
      };
      if (pos) place(pos);
      pm.on("click", (e) => place(e.latlng));
      setTimeout(() => pm.invalidateSize(), 200);
      $("#pFind", m).onclick = async () => {
        const pc = $("#pPc", m).value.trim(); if (!pc) return;
        try { const r = await fetch(`https://api.postcodes.io/postcodes/${encodeURIComponent(pc)}`); const j = await r.json(); if (!j.result) return B.toast("Postcode not found"); place({ lat: j.result.latitude, lng: j.result.longitude }, true); } catch { B.toast("Couldn't look that up. Check your signal"); }
      };
      $("#pHere", m).onclick = async () => { const f = await getFix(); if (!f) return B.toast("Couldn't get your location"); place({ lat: f.lat, lng: f.lng }, true); };
      $("#pSave", m).onclick = async () => {
        if (!pos) return B.toast("Drop the pin first");
        const nm = withName ? $("#pName", m).value.trim() : null;
        if (withName && !nm) return B.toast("Give the place a name");
        try { await onSave({ name: nm, lat: pos.lat, lng: pos.lng }); B.closeModal(); await reload(); } catch (e) { B.fail(e); }
      };
    });
  }
  const spotPicker = (t, asAdmin) => pickPlace({ title: asAdmin ? `${t.name}'s secret spot` : `Your secret ${M().noun}`, name: t.spot_name, lat: t.spot_lat, lng: t.spot_lng,
    onSave: async (p) => { await B.q(sb.rpc("race_set_spot", { p_event: ev.id, p_name: p.name, p_lat: p.lat, p_lng: p.lng, p_drive_min: null, p_team: asAdmin ? t.id : null })); B.toast("Spot saved. It stays secret until you reveal it"); } });

  // ---------- the camera ----------
  async function camera(kind) {
    const t = mine(); if (!t) return;
    const left = others(t.id).filter((x) => x.revealed && !visits(t.id).some((c) => c.target === x.id));
    if (kind === "visit" && !left.length) return B.toast("No revealed spots left to visit yet");
    const cam = document.createElement("div"); cam.className = "race-cam";
    cam.innerHTML = `<div class="race-cam-top"><button class="btn small" id="cX">Close</button><b>${kind === "reveal" ? "Reveal your spot" : kind === "finish" ? "Finish" : "Check in"}</b><button class="btn small" id="cFlip">↺ Flip</button></div>
      ${kind === "visit" ? `<select id="cPick">${left.map((x) => `<option value="${x.id}">${esc(x.spot_name)} (${esc(x.name)})</option>`).join("")}</select>` : `<div class="race-cam-place">${esc(kind === "reveal" ? t.spot_name || "" : ev.finish_name || "Finish")}</div>`}
      <div class="race-cam-view"><video id="cVid" playsinline autoplay muted></video><div class="race-cam-hint">${esc(M()[kind])}</div></div>
      <div id="cGps" class="race-cam-gps">Getting GPS…</div>
      <button class="race-shutter" id="cSnap" aria-label="Take the selfie" disabled></button><div id="cOut"></div>`;
    document.body.appendChild(cam);
    let stream = null, facing = "user", gone = false;
    const stop = () => { stream?.getTracks().forEach((x) => x.stop()); stream = null; };
    const close = () => { gone = true; stop(); document.removeEventListener("race-fix", gps); cam.remove(); if (!sharing) stopWatch(); };
    const target = () => (kind === "visit" ? team($("#cPick", cam).value) : kind === "reveal" ? t : { spot_lat: ev.finish_lat, spot_lng: ev.finish_lng, radius_m: ev.radius_m });
    const gps = () => {
      const g = $("#cGps", cam), x = target(); if (!g) return;
      if (!fix) { g.textContent = "Getting GPS…"; return; }
      if (x?.spot_lat == null) { g.textContent = `GPS ✓ (accurate to ${Math.round(fix.acc)} m)`; return; }
      const d = distM(fix.lat, fix.lng, x.spot_lat, x.spot_lng), inside = d <= x.radius_m + Math.min(fix.acc || 0, 50);
      g.innerHTML = inside ? `<span class="ok-t">📍 ${fmtDist(d)} from the spot · inside the boundary ✓</span>` : `<span class="warn-t">📍 ${fmtDist(d)} from the spot · outside the ${x.radius_m} m boundary. Your medal would be held for the admin to check.</span>`;
    };
    document.addEventListener("race-fix", gps); startWatch(); gps();
    if ($("#cPick", cam)) $("#cPick", cam).onchange = gps;
    $("#cX", cam).onclick = close;
    const open = async () => {
      stop();
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 1280 } }, audio: false });
        if (gone) return stop();
        const v = $("#cVid", cam); v.srcObject = stream; v.classList.toggle("mirror", facing === "user"); await v.play().catch(() => {});
        $("#cSnap", cam).disabled = false;
      } catch { $("#cOut", cam).innerHTML = '<div class="note">The camera didn\'t open. Allow camera access for this app in your phone\'s settings, then try again.</div>'; }
    };
    $("#cFlip", cam).onclick = () => { facing = facing === "user" ? "environment" : "user"; open(); };
    open();
    $("#cSnap", cam).onclick = async () => {
      const v = $("#cVid", cam); if (!v.videoWidth) return;
      $("#cSnap", cam).disabled = true;
      const when = now(), x = target(), place = kind === "visit" ? x.spot_name : kind === "reveal" ? t.spot_name : ev.finish_name || "Finish";
      const shot = (w) => {
        const s = Math.min(1, w / Math.max(v.videoWidth, v.videoHeight)), c = document.createElement("canvas");
        c.width = Math.round(v.videoWidth * s); c.height = Math.round(v.videoHeight * s);
        const g = c.getContext("2d");
        if (facing === "user") { g.translate(c.width, 0); g.scale(-1, 1); }
        g.drawImage(v, 0, 0, c.width, c.height); g.setTransform(1, 0, 0, 1, 0, 0);
        const fs = Math.max(11, Math.round(c.width / 28)), pad = Math.round(fs * 0.6), h = fs * 2 + pad * 3;
        g.fillStyle = "rgba(0,0,0,.62)"; g.fillRect(0, c.height - h, c.width, h);
        g.fillStyle = "#fff"; g.font = `700 ${fs}px sans-serif`; g.textBaseline = "top";
        g.fillText(`${t.name} · ${place || ""}`.slice(0, 60), pad, c.height - h + pad);
        g.font = `${fs}px sans-serif`; g.fillStyle = "#e3a548";
        g.fillText(`${stampDate(when)} · ${M().icon} ${ev.title}`.slice(0, 70), pad, c.height - h + pad * 2 + fs);
        return c.toDataURL("image/jpeg", 0.72);
      };
      const photo = shot(1000), thumb = shot(320);
      stop(); $("#cVid", cam).replaceWith(Object.assign(document.createElement("img"), { src: photo, alt: "Your selfie", className: "race-cam-img" }));
      $("#cOut", cam).innerHTML = '<p class="muted" style="text-align:center">Sending…</p>';
      const f = await getFix();
      try {
        const r = await B.q(sb.rpc("race_checkin", { p_event: ev.id, p_kind: kind, p_target: kind === "visit" ? x.id : null, p_photo: photo, p_thumb: thumb,
          p_lat: f?.lat ?? null, p_lng: f?.lng ?? null, p_acc: f?.acc ?? null, p_gps_age_s: f ? Math.round((Date.now() - f.t) / 1000) : null }));
        $("#cOut", cam).innerHTML = `<div class="note race-result">${r.status === "ok" ? `🏅 <b>${kind === "reveal" ? "Spot revealed!" : kind === "finish" ? "Finished!" : "Medal won!"}</b> ${esc(r.place || "")}${r.dist_m != null ? ` · GPS ${fmtDist(r.dist_m)} ✓` : ""}`
          : `⏳ <b>Photo in, medal held.</b> ${r.dist_m != null ? `GPS says you were ${fmtDist(r.dist_m)} away` : "No GPS reached us"}, so the admin will check it.${kind === "reveal" ? " Your spot is revealed." : ""}`}<br><span class="muted small">Stamped ${stampDate(new Date(r.taken_at))}</span></div>
          <button class="btn solid block" id="cDone" style="margin-top:10px">Done</button>`;
        $("#cDone", cam).onclick = () => { close(); reload(); };
      } catch (e) {
        $("#cOut", cam).innerHTML = `<div class="note">${esc(e.message)}</div><button class="btn block" id="cAgain" style="margin-top:10px">Try again</button>`;
        $("#cAgain", cam).onclick = () => { close(); camera(kind); };
      }
    };
  }

  // ---------- Live map ----------
  async function drawMap(fresh) {
    const box = $("#rMap", root); if (!box) return;
    if (fresh) { try { await leaflet(); } catch (e) { box.innerHTML = `<div class="note">${esc(e.message)}</div>`; return; } if (!alive() || !$("#rMap", root)) return;
      map = L.map(box); tiles(map); layers = L.layerGroup().addTo(map); trails = {}; trailAt = 0; }
    if (!map) return;
    if (Date.now() - trailAt > 55000) { trailAt = Date.now(); sb.rpc("race_trails", { p_event: ev.id }).then(({ data }) => { (data || []).forEach((r) => (trails[r.team_id] = r.pts)); paint(); }, () => {}); }
    paint();
    if (fresh) {
      const pts = [...S.teams.filter((t) => t.spot_lat != null).map((t) => [t.spot_lat, t.spot_lng]), ...S.live.map((l) => [l.lat, l.lng])];
      if (ev.home_lat != null) pts.push([ev.home_lat, ev.home_lng]); if (ev.finish_lat != null) pts.push([ev.finish_lat, ev.finish_lng]);
      pts.length > 1 ? map.fitBounds(pts, { padding: [30, 30] }) : map.setView(pts[0] || [51.4, -0.05], pts.length ? 14 : 11);
      setTimeout(() => map && map.invalidateSize(), 200);
      if (!pick) pick = S.my_team || S.teams[0]?.id;
    }
  }
  function paint() {
    if (!map) return;
    layers.clearLayers();
    if (ev.home_lat != null && phase() === "setup") {
      L.marker([ev.home_lat, ev.home_lng], { icon: pin(`📍<span>${esc(ev.home_name || "Meeting point")}</span>`) }).addTo(layers);
      if (ev.area_miles != null && S.admin) L.circle([ev.home_lat, ev.home_lng], { radius: ev.area_miles * 1609.344, color: "#3fb98c", weight: 1, fillOpacity: 0.03 }).addTo(layers);
    }
    if (ev.finish_lat != null) L.marker([ev.finish_lat, ev.finish_lng], { icon: pin(`🏁<span>${esc(ev.finish_name || "Finish")}</span>`) }).addTo(layers);
    S.teams.forEach((t) => {
      if (t.spot_lat == null) return;
      const n = S.checkins.filter((c) => c.kind === "visit" && c.target === t.id && c.status === "ok").length;
      L.circle([t.spot_lat, t.spot_lng], { radius: t.radius_m, color: t.color, weight: 1, dashArray: t.revealed ? null : "4 4", fillOpacity: 0.08 }).addTo(layers);
      L.marker([t.spot_lat, t.spot_lng], { icon: pin(`<b class="spot" style="border-color:${t.color}">${t.revealed ? (n ? "🏅" + n : "·") : "?"}</b><span>${esc(t.spot_name || "")}${t.revealed ? "" : " (secret)"}</span>`) }).addTo(layers);
    });
    S.teams.forEach((t) => { const p = trails[t.id]; if (p?.length > 1) L.polyline(p, { color: t.color, weight: 3, opacity: 0.55 }).addTo(layers); });
    S.live.forEach((l) => {
      const t = team(l.team_id); if (!t) return;
      const off = agoS(l.at) > 120, over = ev.speed_cap && l.speed_mph > ev.speed_cap && !off;
      L.marker([l.lat, l.lng], { icon: pin(`<b class="car${off ? " off" : ""}${over ? " over" : ""}" style="background:${t.color}">${M().icon}</b><span>${esc(t.name)}${off ? " · offline" : ev.mode === "car" || ev.mode === "bike" ? ` · ${Math.round(l.speed_mph || 0)} mph` : ""}</span>`, "team"), zIndexOffset: 1000 })
        .on("click", () => { pick = t.id; stats(); }).addTo(layers);
    });
    $("#rTeams", root).innerHTML = S.teams.map((t) => `<button data-pick="${t.id}" class="${t.id === pick ? "on" : ""}"><span class="dot-c" style="background:${t.color}"></span> ${esc(t.name)}</button>`).join("");
    root.querySelectorAll("[data-pick]").forEach((b) => (b.onclick = () => { pick = b.dataset.pick; stats(true); }));
    stats();
  }
  function stats(pan) {
    const box = $("#rStats", root); if (!box) return;
    root.querySelectorAll("[data-pick]").forEach((b) => b.classList.toggle("on", b.dataset.pick === pick));
    const t = team(pick); if (!t) { box.innerHTML = '<p class="muted">No teams yet.</p>'; return; }
    const l = live(t.id), v = visits(t.id), ok = v.filter((c) => c.status === "ok"), held = v.filter((c) => c.status === "held");
    const todo = others(t.id).filter((x) => !v.some((c) => c.target === x.id)), off = !l || agoS(l.at) > 120;
    if (pan && l) map.panTo([l.lat, l.lng]);
    const kpi = (k, val, warn) => `<div class="race-kpi${warn ? " warn" : ""}"><small>${k}</small><b>${val}</b></div>`;
    const showSpeed = ev.mode === "car" || ev.mode === "bike";
    box.innerHTML = `<div class="card race-card"><div class="row-b"><h2 style="margin:0"><span class="dot-c" style="background:${t.color}"></span> ${esc(t.name)}</h2><span class="tag gold">🏅 ${ok.length} of ${others(t.id).length} confirmed${held.length ? ` · ${held.length} held` : ""}</span></div>
      <p class="muted" style="margin:6px 0 10px">${t.members.map((m) => `${esc(m.name)} (${ROLES[m.role].toLowerCase()})`).join(" · ") || "No members"}</p>
      <div class="race-kpis">${kpi("Distance", l ? `${l.km} km` : "–")}${showSpeed ? kpi("Now", off ? "offline" : `${Math.round(l.speed_mph || 0)} mph`, !off && ev.speed_cap && l.speed_mph > ev.speed_cap) + kpi("Max", l?.max_mph != null ? `${Math.round(l.max_mph)} mph` : "–", ev.speed_cap && l?.max_mph > ev.speed_cap) + kpi("Average", l?.avg_mph != null ? `${Math.round(l.avg_mph)} mph` : "–") : kpi("Last seen", l ? agoTxt(l.at) : "–")}</div>
      ${ev.speed_cap && l?.max_mph > ev.speed_cap ? `<div class="note warn-n small" style="margin-top:8px">⚠ Max speed over the ${ev.speed_cap} mph cap</div>` : ""}
      <p class="small" style="margin:10px 0 2px"><b>Visited</b></p><div class="muted small">${ok.concat(held).map((c) => `${c.status === "ok" ? "🏅" : "⏳"} ${esc(placeOf(c))} · ${hm(c.taken_at)}`).join("<br>") || "None yet"}</div>
      <p class="small" style="margin:10px 0 2px"><b>Still to visit</b></p><div class="muted small">${todo.map((x) => (x.revealed ? esc(x.spot_name) : `Secret (${esc(x.name)})`)).join("<br>") || (finish(t.id) ? `Finished at ${hm(finish(t.id).taken_at)} 🏁` : "All done, heading to the finish")}</div>
      <p class="muted small" style="margin-top:10px">${l ? `Last signal ${agoTxt(l.at)} from ${l.source === "traccar" ? "Traccar" : "the app"}${l.batt != null ? ` · battery ${Math.round(l.batt)}%` : ""}` : "No live position yet"}</p></div>`;
  }

  // ---------- Photos ----------
  let filter = "all";
  function photosTab() {
    const list = S.checkins.filter((c) => filter === "all" || c.status === filter);
    const held = S.checkins.filter((c) => c.status === "held").length;
    return `${S.admin && held ? `<div class="note">${held} medal${held > 1 ? "s" : ""} waiting for you to check.</div>` : ""}
      <div class="chips">${[["all", "All"], ["held", "Held"], ["revoked", "Revoked"]].map(([k, v]) => `<button data-pf="${k}" class="${k === filter ? "on" : ""}">${v}</button>`).join("")}</div>
      <div class="race-wall">${list.map((c) => { const t = team(c.team_id);
        return `<div class="race-shot ${c.status}"><img data-full="${c.id}" alt="${esc(t?.name || "")} at ${esc(placeOf(c))}" ${thumbs.has(c.id) ? `src="${thumbs.get(c.id)}"` : ""}>
          <div class="meta"><b><span class="dot-c" style="background:${t?.color}"></span> ${esc(t?.name || "?")}</b><span class="muted small">${c.kind === "reveal" ? "Reveal: " : c.kind === "finish" ? "Finish: " : ""}${esc(placeOf(c))} · ${hm(c.taken_at)}</span>${badge(c)}
          ${S.admin ? `<div class="row" style="gap:6px;flex-wrap:wrap">${c.status !== "ok" ? `<button class="btn small" data-rv="${c.id}|ok">${c.status === "held" ? "Approve" : "Restore"}</button>` : ""}${c.status !== "revoked" ? `<button class="btn small danger" data-rv="${c.id}|revoked">Revoke</button>` : ""}</div>` : ""}</div></div>`; }).join("") || '<p class="muted">No photos yet.</p>'}</div>`;
  }
  function wirePhotos(el) {
    el.querySelectorAll("[data-pf]").forEach((b) => (b.onclick = () => { filter = b.dataset.pf; draw(false); }));
    const need = S.checkins.filter((c) => !thumbs.has(c.id)).map((c) => c.id);
    if (need.length) sb.rpc("race_thumbs", { p_ids: need }).then(({ data }) => {
      (data || []).forEach((r) => thumbs.set(r.id, r.thumb));
      el.querySelectorAll("img[data-full]").forEach((i) => { if (!i.src && thumbs.has(i.dataset.full)) i.src = thumbs.get(i.dataset.full); });
    }, () => {});
    el.querySelectorAll("img[data-full]").forEach((i) => (i.onclick = async () => {
      B.modal(`<button class="close" aria-label="Close">×</button><p class="muted" style="margin-top:30px">Loading the photo…</p>`);
      try { const src = await B.q(sb.rpc("race_photo", { p_checkin: i.dataset.full })); B.modal(`<button class="close" aria-label="Close">×</button><img src="${esc(src)}" alt="" style="width:100%;border-radius:8px;margin-top:30px">`); } catch (e) { B.fail(e); }
    }));
    el.querySelectorAll("[data-rv]").forEach((b) => (b.onclick = () => {
      const [id, st] = b.dataset.rv.split("|");
      const go = async (note) => { try { await B.q(sb.rpc("race_review", { p_checkin: id, p_status: st, p_note: note })); B.closeModal(); B.toast(st === "ok" ? "Medal approved" : "Medal revoked"); await reload(); } catch (e) { B.fail(e); } };
      if (st === "ok") return go(null);
      B.modal(`<button class="close" aria-label="Close">×</button><h2>Revoke this medal?</h2><label>Reason (the team sees it)</label><input id="rvWhy" maxlength="300" placeholder="e.g. Driver not in the photo"><div class="form-actions"><button class="btn block danger" id="rvGo">Revoke the medal</button></div>`, (m) => {
        $("#rvGo", m).onclick = () => { const w = $("#rvWhy", m).value.trim(); if (!w) return B.toast("Give a reason"); go(w); };
      });
    }));
  }

  // ---------- Leaderboard ----------
  function boardTab() {
    const start = ev.start_at ? new Date(ev.start_at) : null;
    const rows = S.teams.map((t) => {
      const v = visits(t.id), ok = v.filter((c) => c.status === "ok").length, f = finish(t.id), l = live(t.id);
      const time = f && start ? new Date(f.taken_at) - start + t.adjust_min * 60000 : null;
      const lastOk = v.filter((c) => c.status === "ok").map((c) => +new Date(c.taken_at)).sort().pop() || Infinity;
      return { t, ok, held: v.filter((c) => c.status === "held").length, time, lastOk, l, f };
    }).sort((a, b) => (a.time != null) - (b.time != null) ? (b.time != null) - (a.time != null) : a.time != null ? a.time - b.time : b.ok - a.ok || a.lastOk - b.lastOk);
    const kms = rows.filter((r) => r.f && r.l).sort((a, b) => a.l.km - b.l.km)[0];
    return `<div class="card race-card"><h2>Leaderboard</h2><p class="muted small">Finished teams first, by finish time including time adjustments. Then most medals.</p>
      <div class="scroll"><table class="race-table"><thead><tr><th>#</th><th>Team</th><th>🏅</th><th>Finish</th><th>km</th>${ev.speed_cap ? "<th>Max mph</th>" : ""}<th>Adjust</th></tr></thead><tbody>
      ${rows.map((r, i) => `<tr><td>${i + 1}</td><td><span class="dot-c" style="background:${r.t.color}"></span> ${esc(r.t.name)}</td><td>${r.ok}${r.held ? ` <span class="muted">(+${r.held} held)</span>` : ""}</td>
        <td>${r.time != null ? mins(r.time) : "–"}</td><td>${r.l ? r.l.km : "–"}</td>${ev.speed_cap ? `<td>${r.l?.max_mph != null ? (r.l.max_mph > ev.speed_cap ? `<span class="tag warn">${Math.round(r.l.max_mph)}</span>` : Math.round(r.l.max_mph)) : "–"}</td>` : ""}
        <td class="muted">${r.t.adjust_min ? `${r.t.adjust_min > 0 ? "+" : "−"}${Math.abs(r.t.adjust_min)} min` : "–"}</td></tr>`).join("") || '<tr><td colspan="7" class="muted">No teams yet.</td></tr>'}
      </tbody></table></div></div>
      ${kms ? `<div class="card race-card"><b>Shortest round trip (GPS)</b><p class="muted" style="margin:4px 0 0">${esc(kms.t.name)}: ${kms.l.km} km. Check it against the odometer photos.</p></div>` : ""}`;
  }

  // ---------- Commentary: ready-made lines built from what has happened so far ----------
  const ORD = (n) => n + (["th", "st", "nd", "rd"][(n % 100 > 10 && n % 100 < 14) || n % 10 > 3 ? 0 : n % 10]);
  const pickLine = (seed, opts) => opts[[...String(seed)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7) % opts.length];
  function commentary() {
    const out = [], score = {}, name = (id) => esc(team(id)?.name || "A team"), spot = (id) => esc(team(id)?.spot_name || "their spot");
    S.teams.forEach((t) => (score[t.id] = 0));
    const evs = [];
    if (ev.reveal_at) evs.push({ at: ev.reveal_at, k: "reveals" });
    if (ev.start_at) evs.push({ at: ev.start_at, k: "go" });
    if (ev.end_at) evs.push({ at: ev.end_at, k: "end" });
    S.checkins.forEach((c) => evs.push({ at: c.taken_at, k: c.kind, c }));
    S.teams.forEach((t) => t.adjustments.forEach((a) => evs.push({ at: a.at, k: "adj", a, t })));
    evs.sort((a, b) => new Date(a.at) - new Date(b.at));
    let finishers = 0;
    for (const e of evs) {
      let line = null, icon = "📣";
      if (e.k === "reveals") line = pickLine(e.at, ["Reveals are open! Teams are racing to their secret spots.", "And they're off to their secret spots. Who's picked the cleverest one?"]);
      else if (e.k === "go") { icon = "🏁"; line = pickLine(e.at, ["GO! The race is on. Every team now has to visit every other team's spot.", "3, 2, 1… GO! Routes are being planned as we speak."]); }
      else if (e.k === "end") { icon = "🏁"; line = "That's the end of the race. Final results are on the Leaderboard."; }
      else if (e.k === "adj") { icon = "⏱"; line = `${esc(e.t.name)} ${e.a.minutes > 0 ? `get a ${e.a.minutes}-minute penalty` : `get ${-e.a.minutes} minutes off`}: ${esc(e.a.reason)}.`; }
      else if (e.k === "reveal" && e.c.status !== "revoked") { icon = "📍"; line = pickLine(e.c.id, [`${name(e.c.team_id)} reveal their spot: ${spot(e.c.team_id)}.`, `${spot(e.c.team_id)} is on the map! That's ${name(e.c.team_id)}'s spot.`, `Spot revealed: ${name(e.c.team_id)} chose ${spot(e.c.team_id)}.`]); }
      else if (e.k === "visit") {
        const who = e.c.team_id, where = spot(e.c.target);
        if (e.c.status === "ok") {
          score[who]++;
          const n = score[who], best = Math.max(...Object.values(score)), leaders = Object.keys(score).filter((k) => score[k] === best);
          const others = Object.keys(score).filter((k) => k !== who), topOther = Math.max(0, ...others.map((k) => score[k]));
          const lead = n === best && leaders.length === 1 && topOther < n ? (topOther === n - 1 ? " and take the lead!" : ", still out in front.")
            : n === best ? `, level with ${leaders.filter((k) => k !== who).map(name).join(" and ")}.` : `, ${best - n} behind ${leaders.map(name).join(" and ")}.`;
          icon = "🏅";
          line = pickLine(e.c.id, [`${name(who)} grab their ${ORD(n)} medal at ${where}`, `Medal number ${n} for ${name(who)}, at ${where}`, `${name(who)} tick off ${where} for medal number ${n}`]) + lead;
        } else if (e.c.status === "held") { icon = "⏳"; line = `${name(who)} check in at ${where}. The supervisors are checking the photo.`; }
        else { icon = "❌"; line = `Medal taken away from ${name(who)} at ${where}${e.c.note ? `: ${esc(e.c.note)}` : ""}.`; }
      } else if (e.k === "finish" && e.c.status !== "revoked") {
        finishers++; icon = finishers === 1 ? "🏆" : "🏁";
        const t = team(e.c.team_id), time = ev.start_at ? mins(new Date(e.c.taken_at) - new Date(ev.start_at)) : "";
        line = finishers === 1 ? `${name(e.c.team_id)} are first back to ${esc(ev.finish_name || "the finish")}${time ? ` in ${time}` : ""}! Time adjustments still to come.` : `${name(e.c.team_id)} finish ${ORD(finishers)}${time ? ` in ${time}` : ""}.`;
        if (t?.adjust_min) line += ` (${t.adjust_min > 0 ? "+" : "−"}${Math.abs(t.adjust_min)} min in adjustments.)`;
      }
      if (line) out.push({ at: e.at, icon, line });
    }
    // Live: anyone over the speed cap right now.
    if (ev.speed_cap && phase() === "racing") S.live.forEach((l) => { if (l.speed_mph > ev.speed_cap && agoS(l.at) < 60) out.push({ at: l.at, icon: "⚠️", line: `${name(l.team_id)} are going too fast: ${Math.round(l.speed_mph)} mph! The cap is ${ev.speed_cap}.` }); });
    return out.reverse();
  }
  function talkTab() {
    const lines = commentary();
    return `<div class="card race-card"><h2>Commentary</h2><p class="muted small">Updates by itself as the race goes on.</p>
      ${lines.map((l) => `<div class="race-row"><div style="font-size:20px;flex:none">${l.icon}</div><div style="flex:1;min-width:0">${l.line}<div class="muted small">${hm(l.at)}</div></div></div>`).join("") || '<p class="muted">Nothing yet. Commentary starts when reveals open.</p>'}</div>`;
  }

  // ---------- Admin ----------
  function adminTab() {
    const ph = phase(), num = (v) => (v == null ? "" : v);
    return `<div class="card race-card"><h2>Run the race</h2>
        <p class="muted">Now: <b>${{ setup: "getting ready (spots are secret)", reveal: "reveals open", racing: `race on since ${hm(ev.start_at)}`, ended: "race over" }[ph]}</b></p>
        <div class="race-btns">
          ${ph === "setup" ? `<button class="btn solid" data-ph="reveal">Open reveals</button>` : ""}
          ${ph === "setup" || ph === "reveal" ? `<button class="btn solid" data-ph="start">GO: start the race</button>` : ""}
          ${ph === "racing" ? `<button class="btn" data-ph="end">End the race</button>` : ""}
          ${ph !== "setup" ? `<button class="btn danger" data-ph="reset">Back to getting ready</button>` : ""}</div>
        <p class="muted small">Open reveals when teams leave for their spots. Each team's first selfie there reveals its spot to everyone. Press GO at the end of the countdown.</p></div>
      <div class="card race-card"><h2>Settings</h2>
        <label>Kind of race</label><select id="aMode">${Object.entries(MODES).map(([k, v]) => `<option value="${k}" ${k === ev.mode ? "selected" : ""}>${v.icon} ${v.name}</option>`).join("")}</select>
        <label>Meeting point</label><div class="row" style="gap:6px"><input id="aHome" value="${esc(ev.home_name || "")}" placeholder="e.g. Tesco Superstore, Elmers End" style="flex:1"><button class="btn small" id="aHomePin">${ev.home_lat != null ? "Move pin" : "Set pin"}</button></div>
        <div class="grid2"><div><label>Race area (miles from the meeting point)</label><input id="aMiles" type="number" min="0" step="0.5" value="${num(ev.area_miles)}"></div>
          <div><label>Check-in boundary around each spot (metres)</label><input id="aRad" type="number" min="10" value="${num(ev.radius_m)}"></div>
          <div><label>Speed cap (mph, empty = none)</label><input id="aCap" type="number" min="0" value="${num(ev.speed_cap)}"></div></div>
        <label>Finish</label><div class="row" style="gap:6px"><input id="aFin" value="${esc(ev.finish_name || "")}" placeholder="e.g. Biters, Elmers End" style="flex:1"><button class="btn small" id="aFinPin">${ev.finish_lat != null ? "Move pin" : "Set pin"}</button></div>
        <button class="btn solid block" id="aSave" style="margin-top:12px">Save settings</button></div>
      <div class="card race-card"><h2>Teams and secret spots</h2>
        ${S.teams.map((t) => { const mi = t.spot_lat != null && ev.home_lat != null ? distM(t.spot_lat, t.spot_lng, ev.home_lat, ev.home_lng) / 1609.344 : null;
          return `<div class="race-admin-team"><div class="row-b"><b><span class="dot-c" style="background:${t.color}"></span> ${esc(t.name)}</b><button class="btn small" data-atrac="${t.id}">📡 Traccar ${esc(t.track_code)}</button></div>
          <div class="muted small">${t.members.map((m) => `${esc(m.name)} (${ROLES[m.role].toLowerCase()}) <button class="linkish" data-rm="${m.id}">remove</button>`).join(" · ") || "No members"}</div>
          <div class="small" style="margin-top:4px">${t.spot_lat == null && t.has_spot ? `Spot set · <span class="muted">secret until revealed (only this event's supervisors can see it)</span>` : t.spot_lat != null ? `Spot: <b>${esc(t.spot_name)}</b> · ${mi.toFixed(1)} miles${ev.area_miles != null && mi > ev.area_miles ? ' <span class="tag warn">outside area</span>' : ""} · ${t.revealed ? "revealed" : "secret"}` : '<span class="warn-t">No spot set yet</span>'}</div>
          <div class="row" style="gap:6px;flex-wrap:wrap;margin-top:6px">${S.sees_spots ? `<button class="btn small" data-aspot="${t.id}">${t.spot_lat != null ? "Move spot" : "Set spot"}</button>` : ""}
            <input class="mini" type="number" min="0" data-arad="${t.id}" value="${t.radius_m}" aria-label="Boundary in metres"><button class="btn small" data-aradsave="${t.id}">Set boundary (m)</button></div>
          <div class="row" style="gap:6px;flex-wrap:wrap;margin-top:6px"><input class="mini" type="number" data-amin="${t.id}" placeholder="+10" aria-label="Minutes"><input data-awhy="${t.id}" placeholder="Reason, e.g. moved off before GO" style="flex:1;min-width:140px"><button class="btn small" data-aadj="${t.id}">Add time</button></div>
          ${t.adjustments.map((a) => `<div class="muted small">${a.minutes > 0 ? "+" : "−"}${Math.abs(a.minutes)} min · ${esc(a.reason)} <button class="linkish" data-unadj="${a.id}">undo</button></div>`).join("")}
          <button class="btn small danger" data-adel="${t.id}" style="margin-top:6px">Remove team</button></div>`; }).join("") || '<p class="muted">No teams yet.</p>'}
        ${S.booked?.length ? `<p class="small" style="margin-top:12px"><b>Booked but not in a team:</b> ${S.booked.map((b) => esc(b.name)).join(", ")}</p>` : ""}</div>
      <div class="card race-card"><h2>Penalties and bonuses (your rules)</h2><p class="muted small">Moving off before GO: +10 min. Going offline: +20 min, twice: disqualified. Over the speed cap: disqualified. Passing another team the opposite way with proof: −5 min. Add them with "Add time" (use a minus number for time off).</p></div>`;
  }
  function wireAdmin(el) {
    el.querySelectorAll("[data-ph]").forEach((b) => (b.onclick = () => {
      const p = b.dataset.ph, txt = { reveal: "Open reveals? Teams can then reveal their spots.", start: "Start the race now (GO)?", end: "End the race? No more check-ins after this.", reset: "Go back to getting ready? Reveal and start times are cleared, photos are kept." }[p];
      B.modal(`<button class="close" aria-label="Close">×</button><h2>${txt}</h2><div class="form-actions"><button class="btn solid block" id="phGo">Yes</button></div>`, (m) => {
        $("#phGo", m).onclick = async () => { try { await B.q(sb.rpc("race_phase", { p_event: ev.id, p_phase: p })); B.closeModal(); B.toast(p === "start" ? "GO! The race is on" : "Done"); await reload(); } catch (e) { B.fail(e); } };
      });
    }));
    let home = { lat: ev.home_lat, lng: ev.home_lng }, fin = { lat: ev.finish_lat, lng: ev.finish_lng };
    $("#aHomePin", el).onclick = () => pickPlace({ title: "Meeting point", lat: home.lat, lng: home.lng, withName: false, area: false, onSave: async (p) => { await B.q(sb.from("events").update({ race_home_lat: p.lat, race_home_lng: p.lng, race_home_name: $("#aHome", el).value.trim() || null }).eq("id", ev.id)); B.toast("Meeting point saved"); } });
    $("#aFinPin", el).onclick = () => pickPlace({ title: "Finish", lat: fin.lat, lng: fin.lng, withName: false, area: false, onSave: async (p) => { await B.q(sb.from("events").update({ race_finish_lat: p.lat, race_finish_lng: p.lng, race_finish_name: $("#aFin", el).value.trim() || null }).eq("id", ev.id)); B.toast("Finish saved"); } });
    $("#aSave", el).onclick = async () => {
      const n = (id) => ($(id, el).value === "" ? null : Number($(id, el).value));
      try { await B.q(sb.from("events").update({ race_mode: $("#aMode", el).value, race_home_name: $("#aHome", el).value.trim() || null, race_finish_name: $("#aFin", el).value.trim() || null,
        race_area_miles: n("#aMiles"), race_max_drive_min: null, race_radius_m: n("#aRad"), race_speed_cap: n("#aCap") }).eq("id", ev.id)); B.toast("Settings saved"); await reload(); } catch (e) { B.fail(e); }
    };
    const rpc = (fn, args, msg) => async () => { try { await B.q(sb.rpc(fn, args)); B.toast(msg); await reload(); } catch (e) { B.fail(e); } };
    el.querySelectorAll("[data-atrac]").forEach((b) => (b.onclick = () => traccarHelp(team(b.dataset.atrac))));
    el.querySelectorAll("[data-aspot]").forEach((b) => (b.onclick = () => spotPicker(team(b.dataset.aspot), true)));
    el.querySelectorAll("[data-aradsave]").forEach((b) => (b.onclick = () => rpc("race_spot_radius", { p_team: b.dataset.aradsave, p_m: Number($(`[data-arad="${b.dataset.aradsave}"]`, el).value) || 0 }, "Boundary saved")()));
    el.querySelectorAll("[data-aadj]").forEach((b) => (b.onclick = () => {
      const id = b.dataset.aadj, m = Number($(`[data-amin="${id}"]`, el).value), why = $(`[data-awhy="${id}"]`, el).value.trim();
      if (!m) return B.toast("Enter the minutes, e.g. 10 or -5"); if (!why) return B.toast("Give a reason");
      rpc("race_adjust", { p_team: id, p_minutes: m, p_reason: why }, "Time added")();
    }));
    el.querySelectorAll("[data-unadj]").forEach((b) => (b.onclick = rpc("race_unadjust", { p_id: b.dataset.unadj }, "Removed")));
    el.querySelectorAll("[data-rm]").forEach((b) => (b.onclick = rpc("race_leave", { p_event: ev.id, p_user: b.dataset.rm }, "Taken out of the team")));
    el.querySelectorAll("[data-adel]").forEach((b) => (b.onclick = () => B.modal(`<button class="close" aria-label="Close">×</button><h2>Remove ${esc(team(b.dataset.adel).name)}?</h2><p class="muted">Its photos and positions go too.</p><div class="form-actions"><button class="btn block danger" id="dGo">Remove the team</button></div>`, (m) => {
      $("#dGo", m).onclick = async () => { B.closeModal(); await rpc("race_delete_team", { p_team: b.dataset.adel }, "Team removed")(); };
    })));
  }

  window.RACE = { screen, MODES };
})();
