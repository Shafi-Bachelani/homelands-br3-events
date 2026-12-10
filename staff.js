// Staff screens: Events and Guests and Members (admin), Accounts pages, Football Supervisors and Football
// Accounts, and Event Supervisors with door check-in. Loaded by app.js (loadStaff) the first time one opens.
// This code runs inside "with (window.BR3S)", so it can use every helper in app.js (esc, q, sb, me, money...)
// by name, exactly as if it were still in app.js. Keep this file free of "use strict" (with needs sloppy mode).
(function (BR3S) {
  with (BR3S) {
  const ACCESS = { members: "Members only", public: "Members and invited guests", open: "Open to everyone (anyone with the link or QR code)" };
  const fundOpts = (v) => [["events", "Events fund"], ["family", "Family Events fund"]].map(([k, t]) => `<option value="${k}" ${v === k ? "selected" : ""}>${t}</option>`).join("");
  const accessOpts = (v) => Object.entries(ACCESS).map(([k, t]) => `<option value="${k}" ${k === v ? "selected" : ""}>${t}</option>`).join("");
  const fundStats = (fs) => `<div class="stats"><div><span>Kitty fund</span><b>${money(fs.kitty)}</b></div><div><span>Events fund</span><b>${money(fs.events)}</b></div><div><span>Credits</span><b>${money(fs.credits || 0)}</b></div></div>`;
  const transfersOf = () => q(sb.from("fund_transfers").select("*").order("id", { ascending: false }).limit(100)).catch(() => []); // [] until the SQL is run
  // Net change from transfers not yet shown in any posted accounts, per fund.
  const pendingNet = (ts) => { const n = { kitty: 0, events: 0 }; ts.filter((t) => !t.accounts_post_id).forEach((t) => { n[t.to_fund] += Number(t.amount); n[t.from_fund] -= Number(t.amount); }); return n; };
  const transferLine = (t) => `${short(parseDay(t.on_date))} ${MOVE_FUND[t.from || t.from_fund]} to ${MOVE_FUND[t.to || t.to_fund]} ${money(t.amount)}: ${t.reason}`;
  // ---------- SQUARE CHECK ----------
  // Square holds all the funds (cash and transfers are paid in through Starling). This screen checks
  // the Square balance against the funds, and lists each Square payment with its fee and net.
  const PLACE = { cash: "Cash in hand", bank: "Bank (Starling)", square: "Square", count: "Counted" };
  // Weekly accounts: one page for the Saturday routine. 1 balances and photos, 2 the week's accounts to post,
  // 3 the reconciliation, then Square payments, matching and money moved underneath.
  let starlingAutoAt = 0; // reads Starling by itself when the page opens, at most every 10 minutes
  async function weekly(el, alive, arg = "") {
    if (!me) return needSignIn(el, "see the weekly accounts");
    if (!isDoor()) { el.innerHTML = '<div class="empty"><h2>For organisers</h2><p class="muted">Weekly accounts are for organisers and the admin.</p></div>'; return; }
    loading(el);
    const [a, b] = String(arg).split("~");
    const to = /^\d{4}-\d{2}-\d{2}$/.test(b || "") ? b : isoDay(new Date());
    const from = /^\d{4}-\d{2}-\d{2}$/.test(a || "") ? a : (() => { const d = parseDay(to); d.setDate(d.getDate() - 7); return isoDay(d); })();
    const start = parseDay(from).toISOString(), endD = parseDay(to); endD.setDate(endD.getDate() + 1);
    const end = endD.toISOString();
    let x, pays, cards, moves, unpaid, stx;
    try {
      [x, pays, cards, moves, unpaid, stx] = await Promise.all([
        q(sb.rpc("square_expected")),
        q(sb.from("square_payments").select("*").gte("paid_at", start).lt("paid_at", end).order("paid_at", { ascending: false })),
        q(sb.from("bookings").select("id,display_name,amount,credit_used,card_fee,created_at,square_order_id,events(title,day)").eq("method", "card").eq("paid", true).gte("created_at", start).lt("created_at", end)),
        q(sb.from("money_moves").select("*").order("id", { ascending: false }).limit(20)),
        isAdmin() ? q(sb.from("bookings").select("id,display_name,amount,created_at,events(title,day)").eq("paid", false).eq("status", "booked").gte("created_at", new Date(parseDay(from).getTime() - 7 * 864e5).toISOString()).lt("created_at", end).order("created_at", { ascending: false })) : [],
        isAdmin() ? q(sb.from("starling_txns").select("*").gte("at", start).lt("at", end).order("at", { ascending: false })).catch(() => []) : [],
      ]);
    } catch (e) {
      el.innerHTML = `<div class="empty"><h2>Weekly accounts aren't ready</h2><p class="muted">Run supabase/add-square-check.sql in Supabase first. (${esc(e.message)})</p></div>`;
      return;
    }
    // This week = since the last reconciliation was posted. Each step is done once it's been redone since then.
    let last = null, stmts = [], games = [], evs = [], weekSince = new Date(0);
    if (isAdmin()) {
      last = await q(sb.from("reconciliations").select("posted_at").order("id", { ascending: false }).limit(1)).then((r) => r[0] || null).catch(() => null);
      const since = last ? new Date(last.posted_at) : new Date(0), back = new Date(Math.max(since.getTime(), Date.now() - 60 * 864e5));
      let evRows, posted, lines;
      [stmts, games, evRows, posted, lines] = await Promise.all([
        q(sb.from("square_statement").select("id,uploaded_at")).catch(() => []),
        q(sb.from("events").select("id,title,day,time,accounts_posted").eq("kind", "football").eq("accounts_posted", false).not("day", "is", null).order("day")).catch(() => []),
        q(sb.from("events").select("id,title,day,time,price").neq("kind", "football").not("day", "is", null).gte("day", isoDay(new Date(back.getTime() - 14 * 864e5))).order("day")).catch(() => []),
        q(sb.from("event_accounts").select("event_id")).catch(() => []),
        q(sb.from("event_account_lines").select("event_id")).catch(() => []),
      ]);
      const done = new Set(posted.map((r) => r.event_id)), withLines = new Set(lines.map((r) => r.event_id));
      games = games.filter((g) => eventEnd(g) <= new Date());
      // Events that took money (a price or receipts entered) and have ended, without posted accounts.
      evs = evRows.filter((e) => !done.has(e.id) && eventEnd(e) <= new Date() && (Number(e.price) > 0 || withLines.has(e.id)));
      weekSince = since;
    }
    if (!alive()) return;
    const ok = pays.filter((p) => p.status === "COMPLETED");
    const sum = (k) => ok.reduce((t, p) => t + Number(p[k] || 0), 0);
    const tGross = sum("gross"), tFee = sum("fee"), tRef = sum("refunded");
    const matched = new Set(pays.map((p) => p.booking_id).filter(Boolean));
    const missing = cards.filter((c) => !matched.has(c.id));
    const other = ok.filter((p) => p.kind === "other");
    // Bookings a not-matched payment could belong to: card bookings with no Square payment, and unpaid bookings.
    const cands = [...missing, ...unpaid];
    const candLabel = (c) => `${esc(c.display_name)} · ${esc(c.events?.title || "")}${c.events?.day ? ` ${short(parseDay(c.events.day))}` : ""}${c.paid === false || !("square_order_id" in c) ? " (unpaid)" : ""}`;
    const bal = x.square_balance == null ? null : Number(x.square_balance);
    const diff = bal == null ? null : Math.round((bal - Number(x.expected)) * 100) / 100;
    const KIND = { booking: "Booking", subscription: "Family Events", other: "Not matched" };
    const row = (label, v, sign = "") => `<tr><td>${label}</td><td class="amt ${sign === "−" ? "neg" : ""}">${sign}${money(Math.abs(Number(v)))}</td></tr>`;
    const after = (t) => !!t && new Date(t) > weekSince;
    const stOf = (id) => stmts.find((x) => x.id === id);
    const step1 = isAdmin() && after(x.square_balance_at) && after(stOf(1)?.uploaded_at) && after(stOf(2)?.uploaded_at);
    const step2 = isAdmin() && !games.length && !evs.length;
    const tick = (b) => (b ? ' <span class="tag">✓ Done</span>' : "");
    const photoRow = (id, name) => { const st = stOf(id);
      return `<div class="note"><b>${name} balance photo</b> ${after(st?.uploaded_at) ? `<span class="tag">✓ ${short(new Date(st.uploaded_at))}</span>` : st ? `<span class="muted">last one ${short(new Date(st.uploaded_at))}</span>` : ""}
        <label>${after(st?.uploaded_at) ? "Replace it" : "Add this week's"} (a screenshot or PDF)</label><input data-stfile="${id}" type="file" accept="image/*,application/pdf,.pdf"></div>`; };
    const checkTable = `<div class="scroll"><table class="wrap"><tbody>
        ${row(`All funds (kitty, events, credits, Family Events${Number(x.unclaimed) ? ", unclaimed credit" : ""})`, x.funds)}
        ${row("Paid for games and events whose accounts aren't posted yet", x.pending_in, "+")}
        ${row("Square fees on those", x.pending_fees, "−")}
        ${row("Cash in hand", x.held_cash, Number(x.held_cash) < 0 ? "+" : "−")}
        ${row(x.starling_at ? `In Starling${x.starling_name ? `, ${esc(x.starling_name)}` : ""} (read ${short(new Date(x.starling_at))})` : "In the bank (Starling)", x.held_bank, Number(x.held_bank) < 0 ? "+" : "−")}
        <tr><td><b>Square should hold</b></td><td class="amt"><b>${money(x.expected)}</b></td></tr>
        <tr><td>Square balance${x.square_balance_at ? ` (entered ${short(new Date(x.square_balance_at))})` : ""}</td><td class="amt">${bal == null ? "—" : money(bal)}</td></tr>
      </tbody></table></div>
      ${diff == null ? "" : diff === 0 ? '<p class="note check-diff">✓ Square matches the funds.</p>' : `<p class="note check-diff">Square has ${money(Math.abs(diff))} ${diff > 0 ? "more" : "less"} than the funds.</p>
        <p class="muted">Common reasons: cash not yet banked, pitch hire paid before the game's accounts are posted, a payment below marked "Not matched", a refund, or money moved but not recorded.</p>`}
      ${x.pending.length ? `<details class="info"><summary>Games and events not yet in accounts</summary>${x.pending.map((p) => `<p>${esc(p.title)}${p.day ? ` ${short(parseDay(p.day))}` : ""}: ${money(p.paid || 0)} paid, ${money(p.fees || 0)} Square fees</p>`).join("")}</details>` : ""}`;
    el.innerHTML = `<div class="events"><div class="card fb"><h2>Weekly accounts</h2>
      ${isAdmin() ? `<p class="muted">Every Saturday, three steps in order. Each gets a ✓ when it's done for this week.${last ? ` Last reconciliation posted ${short(new Date(last.posted_at))}.` : ""}</p>
      <h3>1. Balances${tick(step1)}</h3>
      <p class="note"><b>${x.starling_name ? `Starling ${esc(x.starling_name)}` : "Starling"} ${x.starling_at ? money(x.starling) : "—"}</b> <span class="muted">${x.starling_at ? `read by itself ${short(new Date(x.starling_at))} ${new Date(x.starling_at).toTimeString().slice(0, 5)}` : "not read yet"}</span>
        <button class="btn small" id="stPull" style="margin-left:6px">Read again</button></p>
      <label>Square balance now, from the Square app £ ${after(x.square_balance_at) ? '<span class="tag">✓ saved</span>' : ""}</label>
      <div class="row" style="gap:8px"><input id="sqBal" type="number" step="0.01" inputmode="decimal" value="${bal == null ? "" : bal.toFixed(2)}" style="flex:1"><button class="btn solid" id="sqBalGo">Save</button></div>
      ${photoRow(1, "Square")}${photoRow(2, "Starling")}
      <h3>2. Accounts to post${tick(step2)}</h3>
      ${games.length || evs.length ? `${games.map((g) => `<div class="member-row"><div><b>${esc(g.title)}</b><div class="muted" style="font-size:14px">${short(parseDay(g.day))} · football accounts</div></div><button class="btn solid small" data-go="footballadmin">Open</button></div>`).join("")}
        ${evs.map((e) => `<div class="member-row"><div><b>${esc(e.title)}</b><div class="muted" style="font-size:14px">${short(parseDay(e.day))} · events accounts</div></div><button class="btn solid small" data-go="eventaccounts:${e.id}">Open</button></div>`).join("")}
        <p class="muted">Post each one. It drops off this list once it's posted.</p>` : '<p class="muted">Nothing waiting: this week\'s games and events are posted.</p>'}
      <h3>3. Reconciliation</h3>
      ${checkTable}
      ${step1 && step2 ? "" : `<p class="note">Finish ${!step1 && !step2 ? "steps 1 and 2" : !step1 ? "step 1" : "step 2"} first, so the reconciliation uses this week's figures.</p>`}
      <div class="form-actions"><button class="btn ${step1 && step2 ? "solid " : ""}block" id="rcDraft">Draft the reconciliation</button></div>
      <div id="rcBox" hidden><label>Reconciliation (edit freely)</label><textarea id="rcText" rows="20" class="mono"></textarea>
        <div id="rcDiff" hidden><label>Why there is a difference</label><textarea id="rcWhy" rows="3" placeholder="e.g. £6 cash from Friday not banked yet"></textarea>
          <label>How and when it will be corrected</label><textarea id="rcFix" rows="3" placeholder="e.g. Paid into Starling on Monday"></textarea></div>
        <p class="muted">Posted, pinned, to the Accounts Reconciliation chat, with both balance photos.</p>
        <div class="form-actions"><button class="btn solid block" id="rcPost">Post to the Accounts Reconciliation chat</button></div></div>
      <details class="info" style="margin-top:18px"><summary><b>Square payments, matching and money moved</b></summary>` : `<h3>Does Square match the funds?</h3>${checkTable}`}
      ${isAdmin() ? `<h3>Money moved</h3>
        <p class="muted">Record cash paid into Square, or money moved from Starling to Square, so the check stays right.</p>
        <div class="grid2"><div><label>From</label><select id="mFrom"><option value="cash">Cash in hand (${money(x.held_cash)})</option><option value="bank">Bank (Starling) (${money(x.held_bank)})</option><option value="square">Square</option><option value="count">Correct to a counted figure</option></select></div>
          <div><label>To</label><select id="mTo"><option value="square">Square</option><option value="bank">Bank (Starling)</option><option value="cash">Cash in hand</option></select></div></div>
        <label id="mAmtL">Amount £</label><input id="mAmt" type="number" step="0.01" min="0" inputmode="decimal">
        <label>Note</label><input id="mWhy" placeholder="e.g. Starling to Square after Friday's game">
        <div class="form-actions"><button class="btn solid block" id="mGo">Record it</button></div>` : ""}
      ${moves.length ? `<div class="scroll"><table class="wrap"><thead><tr><th>Date</th><th>Move</th><th class="amt">£</th></tr></thead><tbody>${moves.map((m) => `<tr><td>${short(parseDay(m.on_date))}</td><td>${m.from_place === "count" ? `${PLACE[m.to_place]} set to counted figure` : `${PLACE[m.from_place]} → ${PLACE[m.to_place]}`}${m.reason ? `: ${esc(m.reason)}` : ""}</td><td class="amt">${money(m.amount)}</td></tr>`).join("")}</tbody></table></div>` : ""}

      <h3>Square payments</h3>
      <div class="grid2"><div><label>From</label><input id="sqFrom" type="date" value="${from}"></div><div><label>To</label><input id="sqTo" type="date" value="${to}"></div></div>
      <div class="form-actions"><button class="btn block" id="sqShow">Show these dates</button><button class="btn solid block" id="sqSync">Sync from Square</button></div>
      <div class="stats"><div><span>Paid</span><b>${money(tGross)}</b></div><div><span>Square fees</span><b>${money(tFee)}</b></div><div><span>Net</span><b>${money(tGross - tFee - tRef)}</b></div></div>
      ${tRef ? `<p class="muted">Refunded: ${money(tRef)} (taken off the net).</p>` : ""}
      ${pays.length ? `<div class="scroll"><table class="wrap"><thead><tr><th>For</th><th class="amt">Paid</th><th class="amt">Fee</th><th class="amt">Net</th></tr></thead><tbody>${pays.map((p) => {
        const live = p.status === "COMPLETED";
        return `<tr><td>${esc(p.label || p.note || "Square payment")}<div class="muted" style="font-size:13px">${short(new Date(p.paid_at))} · ${live ? KIND[p.kind] : esc(p.status.toLowerCase())}</div></td><td class="amt">${money(p.gross)}</td><td class="amt">${money(p.fee)}</td><td class="amt">${money(live ? p.gross - p.fee - p.refunded : 0)}</td></tr>`;
      }).join("")}<tr><td><b>Total</b></td><td class="amt"><b>${money(tGross)}</b></td><td class="amt"><b>${money(tFee)}</b></td><td class="amt"><b>${money(tGross - tFee - tRef)}</b></td></tr></tbody></table></div>`
        : '<p class="muted">No Square payments in the app for these dates yet. Tap Sync from Square to fetch them.</p>'}
      ${other.length ? `<p class="note">${other.length} payment${other.length > 1 ? "s" : ""} (${money(other.reduce((t, p) => t + Number(p.gross), 0))}) in Square ${other.length > 1 ? "aren't" : "isn't"} matched to a booking or the subscription.</p>
        <p class="muted">This happens when someone pays outside the app, for example on the Square app or card reader at the pitch, so Square has nothing to link it to a booking. Payments made with the app's QR match by themselves.</p>
        ${isAdmin() ? `<h3>Match by hand</h3>${other.map((p) => `<div class="grid2"><div><label>${money(p.gross)} on ${short(new Date(p.paid_at))}${p.note ? ` · ${esc(p.note)}` : ""}</label><select data-mpay="${esc(p.id)}"><option value="">Choose the booking</option>${cands.map((c) => `<option value="${c.id}">${candLabel(c)}</option>`).join("")}</select></div><div style="align-self:end"><button class="btn solid block" data-mgo="${esc(p.id)}">Match</button></div></div>`).join("")}
        <p class="muted">Matching marks the booking as paid by card, with Square's fee. A later Sync keeps the match.</p>` : ""}` : ""}
      ${missing.length ? `<p class="note">${missing.length} card booking${missing.length > 1 ? "s" : ""} in the app ${missing.length > 1 ? "have" : "has"} no Square payment here: ${missing.map((c) => esc(c.display_name)).join(", ")}. Tap Sync from Square, and if ${missing.length > 1 ? "they stay" : "it stays"}, check Square.</p>` : ""}
      ${isAdmin() ? "</details>" : ""}
    </div></div>`;
    el.querySelectorAll("[data-mgo]").forEach((btn) => (btn.onclick = async () => {
      const sel = el.querySelector(`[data-mpay="${CSS.escape(btn.dataset.mgo)}"]`);
      if (!sel.value) return toast("Choose the booking");
      if (!confirm(`Match this payment to ${sel.selectedOptions[0].textContent}?`)) return;
      try { btn.disabled = true; await q(sb.rpc("link_square_payment", { p_payment: btn.dataset.mgo, p_booking: sel.value })); toast("Matched ✓"); refresh(); }
      catch (e) { btn.disabled = false; fail(e); }
    }));
    if ($("#stPull", el)) $("#stPull", el).onclick = async (e) => {
      const btn = e.currentTarget; btn.disabled = true; btn.textContent = "Reading Starling…";
      try {
        const { data: { session } } = await sb.auth.getSession();
        const res = await fetch("/.netlify/functions/starling-sync", { method: "POST", headers: { Authorization: `Bearer ${session?.access_token || ""}` } });
        const r = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(r.error || "Couldn't reach Starling.");
        toast(`Starling ${r.name}: ${money(r.balance)}, ${r.transactions} transaction${r.transactions === 1 ? "" : "s"} read`);
        refresh();
      } catch (err) { btn.disabled = false; btn.textContent = "Read again"; fail(err); }
    };
    $("#sqShow", el).onclick = () => go(`weekly:${$("#sqFrom", el).value}~${$("#sqTo", el).value}`);
    $("#sqSync", el).onclick = async (e) => {
      const btn = e.currentTarget; btn.disabled = true; btn.textContent = "Checking Square…";
      try {
        const { data: { session } } = await sb.auth.getSession();
        const res = await fetch("/.netlify/functions/square-sync", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${session?.access_token || ""}` }, body: JSON.stringify({ from: $("#sqFrom", el).value, to: $("#sqTo", el).value }) });
        const r = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(r.error || "Couldn't reach Square.");
        toast(`${r.checked} Square payment${r.checked === 1 ? "" : "s"} checked, ${r.updated} updated${r.family ? `, ${r.family} to Family Events` : ""}`);
        go(`weekly:${$("#sqFrom", el).value}~${$("#sqTo", el).value}`);
      } catch (err) { btn.disabled = false; btn.textContent = "Sync from Square"; fail(err); }
    };
    if ($("#rcDraft", el)) $("#rcDraft", el).onclick = async () => {
      const v = $("#sqBal", el).value;
      if (v === "") return toast("Enter the Square balance from the Square app first");
      let fs, prev;
      try {
        [fs, prev] = await Promise.all([q(sb.from("fund_state").select("*").single()), q(sb.from("reconciliations").select("*").order("id", { ascending: false }).limit(1)).then((r) => r[0] || null)]);
      } catch (e) { return toast("Run add-accounts-tab.sql in Supabase first"); }
      const r2 = (n) => Math.round(Number(n || 0) * 100) / 100, br = (n) => (r2(n) < 0 ? `(${money(-n)})` : money(n)), sg = (n) => (r2(n) < 0 ? `(${money(-n)})` : `+${money(n)}`);
      const S = r2(v), E = r2(x.expected), D = r2(S - E);
      const held = r2(Number(x.held_cash) + Number(x.held_bank)), adv = r2(Number(x.pending_in) - Number(x.pending_fees));
      const FUNDS = [["kitty", "Friday Football"], ["events", "Footballing Events"], ["family", "BR3 Family Events"], ["credits", "Credits Held"], ["unclaimed", "Unclaimed credit"]]
        .filter(([k]) => k !== "unclaimed" || Number(fs.unclaimed || 0) || Number(prev?.unclaimed || 0));
      const now = new Date(), L = "________";
      const t = [`Accounts Reconciliation · ${DAYS[now.getDay()]} ${now.getDate()} ${MONTHS_LONG[now.getMonth()]} ${now.getFullYear()}`, "All our funds together, checked against the Square account", L];
      // Total to total first: what Square holds against what all the funds say it should hold.
      const B = x.starling_at ? r2(x.starling) : null;
      if (B != null) t.push(`Square bank balance as of Saturday morning ${money(S)}`, `Starling${x.starling_name ? ` (${x.starling_name})` : ""} balance ${money(B)}`, `Square and Starling together ${money(S + B)}`, "", "Expected holding");
      else t.push(`Square bank balance as of Saturday morning ${money(S)}`, "", "Expected Square holding");
      t.push(
        ...[["kitty", "Friday Football (kitty) fund"], ["credits", "Credits held"], ["events", "Footballing Events fund"], ["family", "BR3 Family Events fund (with the weekly subscriptions)"], ["unclaimed", "Unclaimed credit"]]
          .filter(([k]) => k !== "unclaimed" || r2(fs.unclaimed)).map(([k, n]) => `${n} ${money(fs[k] || 0)}`),
        `All funds together ${money(x.funds)}`);
      const cashOnly = r2(x.held_cash), notIn = B != null ? cashOnly : held;
      if (notIn) t.push(`Less ${B != null ? "cash not yet banked" : "cash and transfers not yet in Square"} (${money(notIn)})`);
      if (adv) t.push(`Plus paid in advance for the next game ${money(adv)}`);
      t.push(B != null ? `Expected holding ${money(E + B)}` : `Expected Square holding ${money(E)}`, D === 0 ? "Difference £0.00 ✓ Balanced" : `Difference ${br(D)} (Square has ${money(Math.abs(D))} ${D > 0 ? "more" : "less"})`, L);
      if (prev) {
        t.push("How it changed since last week");
        const prevDiff = r2(Number(prev.square_actual) - Number(prev.square_expected));
        t.push(`Prior Square balance (last week, according to Square) ${money(prev.square_actual)}`);
        if (prevDiff) t.push(`Less last week's difference ${br(-prevDiff)}`);
        t.push(L, "Fund value changes this week");
        let T = 0;
        FUNDS.forEach(([k, n]) => { const b = r2(prev[k]), a = r2(fs[k]); T += a - b; t.push(`${n} ${money(b)} → ${money(a)} ${sg(a - b)}`); });
        t.push(`Total change ${sg(T)}`);
        if (r2(held) || r2(prev.held)) t.push(`${B != null ? "Cash in hand and Starling" : "Cash and transfers not yet in Square"} ${money(prev.held)} → ${money(held)} ${sg(-(held - Number(prev.held)))}`);
        if (r2(adv) || r2(prev.advance)) t.push(`Paid in advance for the next game ${money(prev.advance)} → ${money(adv)} ${sg(adv - Number(prev.advance))}`);
        t.push(L, `Square balance expected ${money(E)}`, `Square bank balance according to Square ${money(S)}`, D === 0 ? "Difference £0.00 ✓ Balanced" : `Difference ${br(D)}`);
      } else {
        t.push("First reconciliation, so there's no change from last week to show yet.");
      }
      $("#rcText", el).value = t.join("\n");
      $("#rcDiff", el).hidden = D === 0;
      $("#rcBox", el).hidden = false; $("#rcText", el).focus();
      $("#rcPost", el).onclick = async () => {
        const why = $("#rcWhy", el).value.trim(), fix = $("#rcFix", el).value.trim();
        if (D !== 0 && (!why || !fix)) return toast("Say why there's a difference, and how and when it will be corrected");
        const body = $("#rcText", el).value.trim() + (D !== 0 ? `\n${L}\nWhy there is a difference\n${why}\n\nHow and when it will be corrected\n${fix}` : "");
        if (!confirm("Post the reconciliation to the Accounts Reconciliation chat? It's pinned there for every member.")) return;
        try { $("#rcPost", el).disabled = true; await q(sb.rpc("post_reconciliation", { p_body: body, p_square: S, p_why: why, p_fix: fix })); toast("Posted to the Accounts Reconciliation chat"); go("chat:accounts-reconciliation"); }
        catch (e) { $("#rcPost", el).disabled = false; fail(e); }
      };
    };
    if ($("#sqBalGo", el)) $("#sqBalGo", el).onclick = async () => {
      const v = $("#sqBal", el).value;
      if (v === "") return toast("Enter the Square balance");
      try { await q(sb.rpc("set_square_balance", { p_amount: Number(v) })); toast("Square balance saved"); refresh(); } catch (e) { fail(e); }
    };
    // The Square and Starling balance photos: shown on the Funds page and attached to the reconciliation post.
    el.querySelectorAll("[data-stfile]").forEach((inp) => (inp.onchange = () => {
      const f = inp.files[0]; if (!f) return;
      const isPdf = /pdf$/i.test(f.type) || /\.pdf$/i.test(f.name);
      if (!isPdf && !/^image\//.test(f.type)) return toast("Choose a photo, screenshot or PDF");
      if (isPdf && f.size > 5e6) return toast("That PDF is over 5 MB. Try a smaller one");
      const rd = new FileReader();
      rd.onload = async () => {
        const file = isPdf ? String(rd.result).replace(/^data:[^;,]*(;base64)?,/, "data:application/pdf;base64,") : await shrink(rd.result, 2000);
        try { await q(sb.from("square_statement").upsert({ id: Number(inp.dataset.stfile), file, file_name: f.name, uploaded_at: new Date().toISOString(), uploaded_by: me.id }));
          toast("Balance photo added"); refresh(); } catch (e) { fail(e); }
      };
      rd.readAsDataURL(f);
    }));
    // Starling is read by itself when the page opens (unless it was read in the last 10 minutes).
    if (isAdmin() && $("#stPull", el) && Date.now() - starlingAutoAt > 6e5 && (!x.starling_at || Date.now() - new Date(x.starling_at) > 6e5)) {
      starlingAutoAt = Date.now();
      (async () => {
        try {
          const { data: { session } } = await sb.auth.getSession();
          const res = await fetch("/.netlify/functions/starling-sync", { method: "POST", headers: { Authorization: `Bearer ${session?.access_token || ""}` } });
          if (res.ok && alive()) refresh();
        } catch {}
      })();
    }
    const mFrom = $("#mFrom", el);
    if (!mFrom) return;
    mFrom.onchange = () => {
      const count = mFrom.value === "count";
      $("#mAmtL", el).textContent = count ? "Counted amount £" : "Amount £";
      $("#mTo", el).innerHTML = (count ? ["cash", "bank"] : ["square", "bank", "cash"]).filter((k) => k !== mFrom.value).map((k) => `<option value="${k}">${PLACE[k]}</option>`).join("");
    };
    mFrom.onchange();
    $("#mGo", el).onclick = async () => {
      const amt = Math.round(Number($("#mAmt", el).value) * 100) / 100, f = mFrom.value, t = $("#mTo", el).value;
      if ($("#mAmt", el).value === "" || (f !== "count" && !(amt > 0))) return toast("Enter an amount");
      const what = f === "count" ? `Set ${PLACE[t].toLowerCase()} to ${money(amt)}?` : `Record ${money(amt)} moved from ${PLACE[f].toLowerCase()} to ${PLACE[t].toLowerCase()}?`;
      if (!confirm(what)) return;
      try { $("#mGo", el).disabled = true; await q(sb.rpc("move_money", { p_from: f, p_to: t, p_amount: amt, p_reason: $("#mWhy", el).value.trim() })); toast("Recorded"); refresh(); }
      catch (e) { $("#mGo", el).disabled = false; fail(e); }
    };
  }
  // ---------- EVENTS ACCOUNTS ----------
  // A tab per event: receipts (money in) offset against hiring and ancillary costs, with receipt photos.
  // Posting puts the profit into (or takes the loss out of) the events fund and copies the accounts to the Accounts chat.
  const LINE_KIND = { receipt: "Receipts", hiring: "A. Hiring costs", ancillary: "B. Ancillary costs" };
  const KIND_ORDER = ["receipt", "hiring", "ancillary"];
  // The order post_event_accounts puts the photos in, so {photo N} points at the right one.
  const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const photoOrder = (ls) => ls.filter((l) => l.photo).sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || cmp(a.created_at, b.created_at) || cmp(a.id, b.id));
  const evDate = (e) => (e.day ? `${parseDay(e.day).getDate()} ${MONTHS_LONG[parseDay(e.day).getMonth()]} ${parseDay(e.day).getFullYear()}` : "date to be confirmed");
  async function eventaccounts(el, alive, id) {
    if (!me) return needSignIn(el, "see the events accounts");
    loading(el);
    const [evs, all, done, fs, transfers] = await Promise.all([
      q(sb.from("events").select("id,title,day,time,accounts_posted,fund").neq("kind", "football").order("day", { ascending: false, nullsFirst: false })),
      q(sb.from("event_account_lines").select("id,event_id,kind,what,amount,created_at").order("created_at")).catch(() => null),
      q(sb.from("event_accounts").select("*")).catch(() => []),
      q(sb.from("fund_state").select("*").single()),
      transfersOf(),
    ]);
    if (!alive()) return;
    if (!all) {
      el.innerHTML = `<div class="empty"><h2>Events accounts aren't set up yet</h2><p class="muted" style="line-height:1.5">${isAdmin() ? "Run add-fund-transfers-and-event-accounts.sql in the Supabase SQL Editor, then come back here." : "Check back soon."}</p></div>`;
      return;
    }
    const postedOf = (e) => done.find((a) => a.event_id === e.id);
    // Only events still waiting for accounts, for the admin. Posted accounts live in the Accounts chat only.
    const list = isAdmin() ? evs.filter((e) => !postedOf(e)) : [];
    if (!list.length) {
      el.innerHTML = `<div class="events"><div class="card fb"><h2>Events accounts</h2><p class="muted">${isAdmin() ? "No events are waiting for accounts. " : ""}Posted accounts are on the <a href="#accounts">Accounts tab</a>.</p></div></div>`;
      return;
    }
    const pick = list.find((e) => e.id === id) || list.find((e) => !e.accounts_posted && all.some((l) => l.event_id === e.id))
      || list.find((e) => e.day && e.day <= dayKey(today())) || list[0];
    const posted = postedOf(pick);
    const [lines, bks] = await Promise.all([
      q(sb.from("event_account_lines").select("*").eq("event_id", pick.id).order("created_at")),
      isAdmin() && !posted ? q(sb.from("bookings").select("*").eq("event_id", pick.id).neq("status", "cancelled")) : [],
    ]);
    if (!alive()) return;
    const total = (k) => Math.round(lines.filter((l) => l.kind === k).reduce((t, l) => t + Number(l.amount), 0) * 100) / 100;
    const R = total("receipt"), H = total("hiring"), A = total("ancillary"), P = Math.round((R - H - A) * 100) / 100;
    const open = isAdmin() && !posted;
    // Funds: before = at the last posted accounts; then any transfers since; then this event's profit or loss.
    const moved = posted ? posted.transfers : transfers.filter((t) => !t.accounts_post_id).reverse();
    const mv = posted ? null : pendingNet(moved);
    const before = posted ? { kitty: Number(posted.kitty_before), events: Number(posted.events_before) } : { kitty: Number(fs.kitty) - mv.kitty, events: Number(fs.events) - mv.events };
    const after = posted ? { kitty: Number(posted.kitty_after), events: Number(posted.events_after) } : { kitty: Number(fs.kitty), events: Number(fs.events) + P };
    // A family event's profit or loss goes to the Family Events fund instead of the events fund.
    const fam = (posted ? posted.fund : pick.fund) === "family";
    if (fam) {
      if (!posted) after.events = Number(fs.events);
      before.family = posted ? Number(posted.fund_before) : Number(fs.family || 0);
      after.family = posted ? Number(posted.fund_after) : Number(fs.family || 0) + P;
    }
    const fundName = fam ? "Family Events fund" : "events fund";
    const pics = photoOrder(lines);
    const appTickets = bks.filter((b) => b.paid && b.status === "booked").reduce((t, b) => t + Number(b.amount), 0);
    const cardFees = bks.reduce((t, b) => t + Number(b.card_fee || 0), 0);
    const tips = Math.round(bks.reduce((t, b) => t + Number(b.extra || 0), 0) * 100) / 100; // extra contributions added when paying
    const has = (what) => lines.some((l) => l.what === what);
    // Footballers' discount: footballers paid less, so the Footballing Events fund bears it through this event's profit or loss.
    const fbDisc = bks.filter((b) => b.paid && b.status === "booked" && Number(b.fund_cover) > 0);
    const fbCover = Math.round(fbDisc.reduce((t, b) => t + Number(b.fund_cover), 0) * 100) / 100;
    const fbEach = new Set(fbDisc.map((b) => Number(b.fund_cover))).size === 1 ? Number(fbDisc[0].fund_cover) : null;
    const fbLine = fbCover ? `Footballers' price: ${fbDisc.length} footballer${fbDisc.length === 1 ? "" : "s"} paid less for their own ticket. ${money(fbCover)}${fbEach ? ` (${money(fbEach)} each)` : ""} is drawn from the Footballing Events fund, already taken off the profit or loss` : "";

    const section = (k) => {
      const ls = lines.filter((l) => l.kind === k);
      return `<h3>${LINE_KIND[k]}</h3><div class="scroll"><table><tbody>
        ${ls.map((l) => `<tr><td style="white-space:normal">${l.photo ? `<img class="receipt-thumb" src="${esc(l.photo)}" alt="Receipt photo" data-zoom>` : ""}${esc(l.what)}</td>
          <td class="amt">${money(l.amount)}</td>${open ? `<td class="amt"><button class="btn small" data-del="${l.id}">Remove</button></td>` : ""}</tr>`).join("")
          || `<tr><td class="muted">None</td><td></td>${open ? "<td></td>" : ""}</tr>`}
        <tr><td><b>Total ${k === "receipt" ? "receipts" : LINE_KIND[k].slice(3).toLowerCase()}</b></td><td class="amt"><b>${money(total(k))}</b></td>${open ? "<td></td>" : ""}</tr>
      </tbody></table></div>`;
    };
    const cell = (v) => `<td class="amt ${v < 0 ? "neg" : ""}">${v === null || v === undefined ? "" : money(v)}</td>`;
    const fundRow = (label, k, e, f) => `<tr><td style="white-space:normal">${label}</td>${cell(k)}${cell(e)}${fam ? cell(f) : ""}</tr>`;
    const summary = `<h3>Summary</h3><div class="scroll"><table><tbody>
        <tr><td>Receipts</td><td class="amt">${money(R)}</td></tr>
        <tr><td>Less A. Hiring costs</td><td class="amt">${money(-H)}</td></tr>
        <tr><td>Less B. Ancillary costs</td><td class="amt">${money(-A)}</td></tr>
        <tr><td><b>${P < 0 ? "Loss" : "Profit"}</b></td><td class="amt ${P < 0 ? "neg" : ""}"><b>${money(P)}</b></td></tr>
      </tbody></table></div>
      ${fbLine ? `<p class="note" style="line-height:1.5">⚽ ${esc(fbLine)}.</p>` : ""}
      <h3>Funds</h3><div class="scroll"><table><thead><tr><th></th><th class="amt">Kitty</th><th class="amt">Events</th>${fam ? '<th class="amt">Family</th>' : ""}</tr></thead><tbody>
        ${fundRow(`<b>Before</b> <span class="muted">(at the last accounts)</span>`, before.kitty, before.events, before.family)}
        ${moved.map((t) => { const a = Number(t.amount), f = t.from || t.from_fund;
          return fundRow(`Transfer: ${esc(t.reason)} <span class="muted">${short(parseDay(t.on_date))}</span>`, f === "kitty" ? -a : a, f === "events" ? -a : a, null); }).join("")}
        ${fundRow(`Event ${P < 0 ? "loss" : "profit"}`, null, fam ? null : P, fam ? P : null)}
        ${fundRow(`<b>${posted ? "After" : "After posting"}</b>`, after.kitty, after.events, after.family)}
      </tbody></table></div>`;

    const L = "________";
    const draft = () => {
      const t = [`${pick.title} - ${evDate(pick)}`, "Events accounts", L];
      KIND_ORDER.forEach((k) => {
        const ls = lines.filter((l) => l.kind === k).sort((a, b) => cmp(a.created_at, b.created_at) || cmp(a.id, b.id));
        t.push(LINE_KIND[k]);
        if (!ls.length) t.push("None");
        ls.forEach((l) => { t.push(`${l.what} ${money(l.amount)}`); if (l.photo) t.push(`{photo ${pics.indexOf(l) + 1}}`); });
        t.push(`Total ${money(total(k))}`, L);
      });
      t.push(`Receipts ${money(R)}`, `Less costs ${money(H + A)}`, `${P < 0 ? "Loss" : "Profit"} ${money(P)}`, ...(fbLine ? [fbLine] : []), L,
        "Before funds", `Kitty fund ${money(before.kitty)}`, `Events fund ${money(before.events)}`, ...(fam ? [`Family Events fund ${money(before.family)}`] : []), L,
        "Transfers between funds", ...(moved.length ? moved.map(transferLine) : ["None"]), L,
        `Event ${P < 0 ? "loss from" : "profit to"} ${fundName} ${money(Math.abs(P))}`, L,
        "Updated funds", `Kitty fund ${money(after.kitty)}`, `Events fund ${money(after.events)}`, ...(fam ? [`Family Events fund ${money(after.family)}`] : []));
      return t.join("\n");
    };

    el.innerHTML = `<div class="events"><div class="card fb"><h2>Events accounts</h2>
      ${fundStats(fs)}
      <div class="tabs-scroll">${list.map((e) => `<button class="${e.id === pick.id ? "on" : ""}" data-ev="${e.id}">${esc(e.title)} · ${e.day ? short(parseDay(e.day)) : "TBC"}${postedOf(e) ? " ✓" : ""}</button>`).join("")}</div>
      <h2 style="margin-top:14px">${esc(pick.title)}</h2>
      <p class="muted">${evDate(pick)} · Linked to the ${fundName} · ${posted ? `Accounts posted ${short(new Date(posted.posted_at))}` : "Not posted yet"}</p>
      ${KIND_ORDER.map(section).join("")}
      ${open ? `<h3>Add a receipt or cost</h3>
        ${appTickets && !has("Tickets paid in the app") ? `<button class="btn small" id="qTickets" style="margin:0 8px 8px 0">Add ${money(appTickets)} tickets paid in the app</button>` : ""}
        ${tips && !has("Extra contributions paid in the app") ? `<button class="btn small" id="qTips" style="margin:0 8px 8px 0">Add ${money(tips)} extra contributions</button>` : ""}
        ${cardFees && !has("Card payment fees") ? `<button class="btn small" id="qFees" style="margin:0 0 8px">Add ${money(cardFees)} card fees</button>` : ""}
        <div class="grid2"><div><label>Type</label><select id="lKind"><option value="receipt">Receipt (money in)</option><option value="hiring">A. Hiring cost</option><option value="ancillary">B. Ancillary cost</option></select></div>
          <div><label>Amount £</label><input id="lAmt" type="number" step="0.01" min="0.01" inputmode="decimal"></div></div>
        <label>What for</label><input id="lWhat" placeholder="e.g. Hall hire, Tickets on the door, Snacks">
        <label>Receipt photo (optional)</label><input id="lPhoto" type="file" accept="image/*">
        <div class="form-actions"><button class="btn solid block" id="lAdd">Add</button></div>` : ""}
      ${summary}
      ${open ? `<p class="muted">Hiring costs are hall, room or pitch hire. Ancillary costs are everything else: food, prizes, printing, card fees.</p>
        <div class="form-actions"><button class="btn solid block" id="eaDraft" ${lines.length ? "" : "disabled"}>Draft accounts</button></div>
        <div id="eaBox" hidden><label>Accounts (edit freely)</label><textarea id="eaText" rows="18" class="mono"></textarea>
          <p class="muted" style="font-size:14px">{photo 1}, {photo 2} and so on show that receipt's photo at that spot in the chat post.</p>
          <div class="form-actions" style="display:grid;gap:10px"><button class="btn solid block" id="eaPost">Confirm and post to the ${fam ? "BR3 Family Events Accounts" : "Footballing Events Accounts"} chat</button><button class="btn block" id="eaCopy">Copy for WhatsApp</button></div></div>` : ""}
    </div></div>`;

    el.querySelectorAll("[data-ev]").forEach((b) => (b.onclick = () => go("eventaccounts:" + b.dataset.ev)));
    if (!open) return;
    const addLine = async (row) => { try { await q(sb.from("event_account_lines").insert({ event_id: pick.id, created_by: me.id, ...row })); toast("Added"); refresh(); } catch (e) { fail(e); } };
    if ($("#qTickets", el)) $("#qTickets", el).onclick = () => addLine({ kind: "receipt", what: "Tickets paid in the app", amount: appTickets });
    if ($("#qTips", el)) $("#qTips", el).onclick = () => addLine({ kind: "receipt", what: "Extra contributions paid in the app", amount: tips });
    if ($("#qFees", el)) $("#qFees", el).onclick = () => addLine({ kind: "ancillary", what: "Card payment fees", amount: Math.round(cardFees * 100) / 100 });
    let photo = null;
    $("#lPhoto", el).onchange = () => { const f = $("#lPhoto", el).files[0]; photo = null; if (!f) return;
      const rd = new FileReader(); rd.onload = async () => { photo = await shrink(rd.result, 1600); }; rd.readAsDataURL(f); };
    $("#lAdd", el).onclick = async () => {
      const amt = Math.round(Number($("#lAmt", el).value) * 100) / 100, what = $("#lWhat", el).value.trim();
      if (!what) return toast("Say what it's for");
      if (!(amt > 0)) return toast("Enter an amount");
      if ($("#lPhoto", el).files[0] && !photo) return toast("The photo is still loading, try again in a moment");
      $("#lAdd", el).disabled = true;
      await addLine({ kind: $("#lKind", el).value, what, amount: amt, photo });
      if ($("#lAdd", el)) $("#lAdd", el).disabled = false;
    };
    el.querySelectorAll("[data-del]").forEach((d) => (d.onclick = async () => {
      if (d.dataset.sure !== "1") { d.dataset.sure = "1"; d.textContent = "Tap again"; return; }
      try { d.disabled = true; await q(sb.from("event_account_lines").delete().eq("id", d.dataset.del)); toast("Removed"); refresh(); } catch (e) { d.disabled = false; fail(e); }
    }));
    $("#eaDraft", el).onclick = () => { $("#eaText", el).value = draft(); $("#eaBox", el).hidden = false; $("#eaText", el).focus(); };
    $("#eaCopy", el).onclick = async () => { try { await navigator.clipboard.writeText(noPhotos($("#eaText", el).value)); toast("Copied. Paste it into WhatsApp"); } catch { $("#eaText", el).select(); toast("Select all and copy"); } };
    $("#eaPost", el).onclick = async () => {
      if (!confirm(`Post the accounts for ${pick.title}? The ${P < 0 ? `loss of ${money(-P)} comes out of` : `profit of ${money(P)} goes into`} the ${fundName}, and the receipts and costs can't be changed after.`)) return;
      try {
        $("#eaPost", el).disabled = true;
        await q(sb.rpc("post_event_accounts", { p_event: pick.id, p_body: $("#eaText", el).value }));
        toast(`Accounts posted to the ${fam ? "BR3 Family Events Accounts" : "Footballing Events Accounts"} chat`); refresh();
      } catch (e) { $("#eaPost", el).disabled = false; fail(e); }
    };
  }
  // The admin's QR code and link for one game, for people who aren't members.
  function playQrModal(ev) {
    const url = playUrl(ev);
    modal(`<button class="close" aria-label="Close">×</button><h2>Non-member booking · ${short(parseDay(ev.day))}</h2>
      <p class="muted">This QR code and link only book this game. Next week's game has its own.</p>
      <div id="pqQr" style="display:grid;place-items:center;background:#fff;padding:12px;border-radius:10px;margin:10px 0"></div>
      <div class="form-actions" style="display:grid;gap:10px"><button class="btn solid block" id="pqSend">${ICON.share} Share the link</button><button class="btn block" id="pqCopy">Copy the link</button></div>`, (m) => {
      qr($("#pqQr", m), url, 240);
      const text = `Not a member? Ask to play Friday football on ${short(parseDay(ev.day))} here:`;
      $("#pqSend", m).onclick = async () => {
        if (navigator.share) { try { await navigator.share({ title: "Friday football", text, url }); } catch {} return; }
        location.href = `https://wa.me/?text=${encodeURIComponent(`${text} ${url}`)}`;
      };
      $("#pqCopy", m).onclick = async () => { try { await navigator.clipboard.writeText(url); toast("Link copied"); } catch { toast(url); } };
    });
  }
  const creditPart = (b) => (b.method === "credit" ? Number(b.amount) : Number(b.credit_used || 0));
  const sumBy = (bs, m) => (bs.filter((b) => b.paid && b.method === m && b.status !== "waitlist").reduce((t, b) => t + cashPart(b), 0)
    + bs.filter((b) => b.topup_method === m && b.status === "booked").reduce((t, b) => t + Number(b.topup || 0), 0)).toFixed(2);
  // Payments for a game, person by person: card (with Square's fee), credit, cash and transfer, summed at the bottom,
  // then less the pitch hire and the credit movement, and what should have come in.
  function paymentsBreakdown(target, bookings, cancelled, full, METHODS, pitchDefault, fs = {}, kittyMembers = null, moved = []) {
    const r2 = (n) => Math.round(n * 100) / 100;
    const by = (b, m) => (b.paid && b.method === m ? cashPart(b) : 0) + (b.topup_method === m ? Number(b.topup || 0) : 0);
    // Credit column: credit used by people who count is a plus; money that goes on someone's account as credit
    // (paid but didn't come, or removed) is a minus, shown in brackets. Removed people who paid are listed too.
    const counts = (b) => b.charge === "kitty" || b.checked_in;
    const paidMoney = (b) => b.paid && ["card", "transfer", "cash"].includes(b.method);
    const creditCol = (b) => (counts(b) ? creditPart(b) : b.charge === "payg" && paidMoney(b) ? -cashPart(b) : 0);
    const removed = cancelled.filter(paidMoney).map((b) => ({ ...b, removed: true }));
    const rows = [...bookings.filter((b) => b.charge !== "covered"), ...removed].map((b) => ({ b, card: by(b, "card"), fee: Number(b.card_fee || 0) + Number(b.topup_fee || 0), credit: b.removed ? -cashPart(b) : creditCol(b), cash: by(b, "cash"), transfer: by(b, "transfer") }));
    const tot = (k) => r2(rows.reduce((t, x) => t + x[k], 0));
    const T = { card: tot("card"), fee: tot("fee"), credit: tot("credit"), cash: tot("cash"), transfer: tot("transfer") };
    const grand = r2(T.card + T.cash + T.transfer);
    // Credit added this game: paid but didn't come, or cancelled for credit. Credit used: paid from credit by people who count.
    const added = r2(bookings.filter((b) => b.charge === "payg" && !b.checked_in && b.paid && ["card", "transfer", "cash"].includes(b.method)).reduce((t, b) => t + cashPart(b), 0)
      + cancelled.reduce((t, b) => t + cashPart(b), 0));
    const used = r2(bookings.filter((b) => b.charge !== "covered" && counts(b)).reduce((t, b) => t + creditPart(b), 0));
    const before = r2(grand - T.fee - (added - used));
    const here = bookings.filter((b) => b.checked_in), kittyHere = here.filter((b) => b.charge === "covered").length;
    const newKitty = bookings.filter((b) => b.charge === "kitty").length, P = Math.max(Number(target.price), 6);
    const expected = r2(Math.max(here.length - kittyHere - newKitty, 0) * P + newKitty * 15);
    const taken = r2(grand + T.credit); // what the players who count paid, credit included
    const c = (v) => `<td class="amt">${v ? (v < 0 ? `(${Math.abs(v).toFixed(2)})` : Number(v).toFixed(2)) : "–"}</td>`; // £ is in the heading; minus in brackets
    const who = (b) => `${esc(b.display_name)}${b.intro_clash ? `<div class="tag warn" style="white-space:normal;height:auto;padding:4px 10px">${esc(b.intro_clash)}</div>` : ""}<div class="muted" style="font-size:12px">${b.charge === "kitty" ? "Kitty £15" : `Pay & play ${money(b.amount)}`}${b.removed ? "" : b.checked_in ? "" : b.charge === "payg" && b.paid && b.method !== "owes" ? "" : " · not here"}</div>${b.removed || (!b.checked_in && b.charge === "payg" && b.paid && b.method !== "owes") ? `<span class="tag warn">No show${b.removed ? ", removed" : ""}</span>` : ""}
      ${b.removed ? "" : full && b.method !== "credit" ? `<select data-meth="${b.id}" ${target.accounts_posted ? "disabled" : ""} style="padding:4px;margin-top:4px;font-size:13px"><option value="">Not paid</option>${Object.entries(METHODS).map(([k, v]) => `<option value="${k}" ${b.method === k ? "selected" : ""}>${v}</option>`).join("")}</select>`
        : !b.paid && b.method !== "credit" ? '<span class="tag warn">Unpaid</span>' : ""}
      ${!b.removed && isAdmin() && !target.accounts_posted && b.user_id && ["payg", "kitty"].includes(b.charge) ? `<select data-charge="${b.id}" title="Pay and play or the kitty" style="padding:4px;margin-top:4px;font-size:13px"><option value="payg" ${b.charge === "payg" ? "selected" : ""}>Pay & play</option><option value="kitty" ${b.charge === "kitty" ? "selected" : ""}>Kitty £15</option></select>` : ""}
      ${!b.removed && isAdmin() && Number(b.topup) > 0 && b.topup_method !== "card" ? `<div class="muted" style="font-size:12px;margin-top:4px">Top-up ${money(b.topup)}</div><select data-topm="${b.id}" ${target.accounts_posted ? "disabled" : ""} style="padding:4px;font-size:13px">${[["owes", "Owes"], ["cash", "Cash"], ["transfer", "Transfer"], ...(b.topup_method === "link" ? [["link", "QR not paid yet"]] : [])].map(([k, v]) => `<option value="${k}" ${b.topup_method === k ? "selected" : ""}>${v}</option>`).join("")}</select>` : ""}`;
    // Expected and actual, line by line: what the players who came should have paid, then what came in.
    const payg = here.filter((b) => b.charge === "payg");
    const full6 = (b) => Number(b.amount) + Number(b.intro_cover || 0); // the price before any new member offer
    const paygSum = r2(payg.reduce((t, b) => t + full6(b), 0));
    const same = payg.length && payg.every((b) => full6(b) === full6(payg[0]));
    const joiners = bookings.filter((b) => b.charge === "kitty");
    const kittyBooked = bookings.filter((b) => b.charge === "covered").length;
    const offer = r2(payg.reduce((t, b) => t + Number(b.intro_cover || 0), 0));
    const owesNow = bookings.filter((b) => b.charge !== "covered" && counts(b) && (b.method === "owes" || (!b.paid && b.method !== "credit")));
    const owesTop = bookings.filter((b) => b.topup_method === "owes" && Number(b.topup) > 0);
    const owesAmt = r2(owesNow.reduce((t, b) => t + cashPart(b), 0) + owesTop.reduce((t, b) => t + Number(b.topup), 0));
    const exp = r2(joiners.length * 15 + paygSum - owesAmt);
    const netCredit = r2(used - added);
    const fromPlayers = r2(T.card + netCredit + T.cash + T.transfer);
    const got = r2(fromPlayers + offer);
    const sign = (v) => (v < 0 ? `(${money(-v)})` : money(v));
    const line = (a, b, cls = "") => `<tr${cls ? ` class="${cls}"` : ""}><td>${a}</td><td class="amt">${b}</td></tr>`;
    const hire = Number(pitchDefault) || 0;
    const res = r2(got - hire - T.fee);
    // Before = as at the last posted accounts; money moved between the funds since then is listed under it.
    const mvNet = pendingNet(moved), kitNow = r2(Number(fs.kitty || 0)), evNow = r2(Number(fs.events || 0));
    const kitBefore = r2(kitNow - mvNet.kitty), evBefore = r2(evNow - mvNet.events);
    const moves = (fund) => moved.filter((x) => x.from_fund === fund || x.to_fund === fund).map((x) => line(
      `${x.to_fund === fund ? "Moved in from" : "Moved out to"} the ${(x.to_fund === fund ? MOVE_FUND[x.from_fund] : MOVE_FUND[x.to_fund]).toLowerCase()}, ${short(parseDay(x.on_date))}: ${esc(x.reason)}`,
      x.to_fund === fund ? money(x.amount) : `(${money(x.amount)})`)).join("");
    const crPrior = r2(Number(fs.credits_posted ?? fs.credits ?? 0)), crAfter = r2(crPrior - used + added), crNow = r2(Number(fs.credits ?? crAfter));
    const summary = `<h4>Expected and actual for this game</h4>
      <div class="scroll"><table class="wrap"><tbody>
        ${line("Turnout", here.length)}
        ${line("Kitty players who came", `${kittyHere} out of ${kittyMembers ?? kittyBooked}`)}
        ${line(`Joined the kitty: ${joiners.length} × £15`, money(joiners.length * 15))}
        ${line(`Paid and played: ${payg.length}${same ? ` × ${money(full6(payg[0]))}` : ""}`, money(paygSum))}
        ${owesAmt ? line(`Less not paid yet (owes): ${[...new Set([...owesNow, ...owesTop].map((b) => esc(b.display_name)))].join(", ")}`, `(${money(owesAmt)})`) : ""}
        ${line("<b>Total expected</b>", `<b>${money(exp)}</b>`)}
      </tbody></table></div>
      <h4>Received</h4>
      <div class="scroll"><table class="wrap"><tbody>
        ${line("Card via Square", money(T.card))}
        ${line(`Credits (used ${money(used)} − kept as credit ${money(added)})`, sign(netCredit))}
        ${line('Cash<div class="muted" style="font-size:12px">to be paid into Square</div>', money(T.cash))}
        ${line('Transfers<div class="muted" style="font-size:12px">from the organiser for family</div>', money(T.transfer))}
        ${line("From the events fund (new member offer)", money(offer))}
        ${line("<b>Total received</b>", `<b>${money(got)}</b>`)}
      </tbody></table></div>
      <p class="note">${got === exp ? "Balanced ✓" : `Not balanced: ${money(Math.abs(got - exp))} ${got > exp ? "more" : "less"} than expected.`}</p>`;
    // Mohamed's write-down under the payments: received, less costs, the result, then each fund before and after.
    const head = (x) => `<tr><td colspan="2" style="padding-top:14px"><b>${x}</b></td></tr>`;
    const writeDown = `<div class="scroll"><table class="wrap"><tbody>
        ${line(`Received as per above ${money(fromPlayers)}${offer ? ` + ${money(offer)} from the events fund` : ""}`, `<b>${money(got)}</b>`)}
        ${line(`LESS costs: Rental <span id="pbRent">${money(hire)}</span>, Card charges ${money(T.fee)}`, `<span id="pbCosts">(${money(hire + T.fee)})</span>`)}
        ${line('<b>Receipts over costs</b><div class="muted" style="font-size:12px">−ve means a loss</div>', `<b id="pbRes">${sign(res)}</b>`)}
      </tbody>${target.accounts_posted ? "" : `<tbody>
        ${head("UPDATED KITTY FUND")}
        ${line("Before", money(kitBefore))}
        ${moves("kitty")}
        ${line("After", `<b id="pbKit" data-before="${kitNow}" data-got="${got}" data-fee="${T.fee}">${money(r2(kitNow + res))}</b>`)}
        ${head("UPDATED EVENTS FUND")}
        ${line("Before", money(evBefore))}
        ${moves("events")}
        ${line("After", `<b>${money(r2(evNow - offer))}</b>`)}
        ${head("UPDATED CREDITS HELD")}
        ${line("Before", money(crPrior))}
        ${line("After", `<b>${money(crAfter)}</b>`)}
        ${head("UPDATED BR3 FAMILY EVENTS FUND")}
      </tbody><tbody id="pbFam" data-day="${esc(target.day)}"><tr><td colspan="2" class="muted">Loading…</td></tr></tbody>`}</table></div>
      ${target.accounts_posted ? '<p class="muted">These accounts are posted: the funds before and after are in the Friday Football Accounts chat.</p>'
        : crNow !== crAfter ? `<p class="muted">Members' accounts hold ${money(crNow)} in credit now, ${money(Math.abs(crNow - crAfter))} ${crNow > crAfter ? "more" : "less"} than Credits held after. No-shows' credit is added when the accounts are posted; the accounts draft lists any other change.</p>` : ""}`;
    return `<h3>Payments · ${esc(target.title)} ${short(parseDay(target.day))}</h3>
      ${summary}
      ${full ? '<p class="muted">Card payments fill in by themselves from Square, with the fee. Set how anyone else paid.</p>' : '<p class="muted">Card payments fill in by themselves from Square, with the fee.</p>'}
      <div class="scroll"><table class="wrap pay"><thead><tr><th>Player</th><th class="amt">Card £</th><th class="amt">Fee</th><th class="amt">Credit</th><th class="amt">Cash</th><th class="amt">Trans&shy;fer</th></tr></thead><tbody>
        ${rows.map((x) => `<tr><td>${who(x.b)}</td>${c(x.card)}${c(-x.fee)}${c(x.credit)}${c(x.cash)}${c(x.transfer)}</tr>`).join("") || '<tr><td colspan="6" class="muted">No one to pay yet.</td></tr>'}
        <tr><td><b>Total</b></td>${["card", "fee", "credit", "cash", "transfer"].map((k) => `<b>${c(k === "fee" ? -T[k] : T[k]).replace(/<\/?td[^>]*>/g, "")}</b>`).map((v) => `<td class="amt">${v}</td>`).join("")}</tr>
      </tbody></table></div>
      <p class="muted">Figures in brackets are taken off. Card fees are what Square kept. If someone paid but didn't come (No show), whether they removed themselves, were removed, or just weren't ticked as here, what they paid goes on their account as credit and shows in the Credit column in brackets. Credit used to pay for a game shows without brackets.</p>
      ${writeDown}`;
  }
  // Football Supervisors: the waiting area for people who aren't members. Step 1 tick who gets a spot, step 2 publish.
  // ev = this week's game, fetched = all its bookings (not cancelled), fs = fund_state.
  function nmWaitCard(el, ev, fetched, fs) {
    const nmWait = fetched.filter((b) => b.status === "nm_wait"), standby = fetched.filter((b) => b.status === "standby");
    const bookings = fetched.filter((b) => b.status === "booked");
    const week = fs.games_played + 1;
    const paidCount = bookings.filter((b) => b.paid).length;
    const target = [3, 5].includes(week) ? 20 : 25;
    el.innerHTML = `<div class="card fb"><div class="row" style="justify-content:space-between"><h2>Waiting area: not members</h2><span class="muted">${nmWait.length} waiting</span></div>
        <div class="stats four"><div><span>Paid so far</span><b>${paidCount}</b></div><div><span>Ticked</span><b id="nmTicked">${nmWait.filter((b) => b.nm_pick).length}</b></div><div><span>On roster</span><b>${bookings.length + standby.length}</b></div><div><span>After publishing</span><b id="nmAfter">${bookings.length + standby.length + nmWait.filter((b) => b.nm_pick).length}</b></div></div>
        <p class="muted">Paid so far includes kitty members. A second pitch needs <b>${target} paid</b> this week (week ${week}), and you get an alert when it's reached. Step 1: tick who gets a spot (you can change your ticks). Step 2: publish the updated roster. Only then does the roster change. They're told to check back at 6pm.</p>
        ${nmWait.map((b) => `<label class="check"><input type="checkbox" data-pick="${b.id}" ${b.nm_pick ? "checked" : ""}> <span><b>${esc(b.display_name)}</b> <span class="muted" style="font-size:13px">· booked ${new Date(b.created_at).toLocaleString("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit" })}</span></span></label>`).join("") || '<p class="muted">No one is waiting.</p>'}
        ${nmWait.length ? `<div class="form-actions"><button class="btn solid block" id="nmPub">Publish updated roster${nmWait.some((b) => b.nm_pick) ? ` (${nmWait.filter((b) => b.nm_pick).length} ticked)` : ""}</button></div>` : ""}
        ${standby.length ? `<p class="muted">Published on the roster: ${standby.map((b) => `${esc(b.display_name)} <button class="btn small" data-unpub="${b.id}" style="padding:2px 8px">Back to waiting</button>`).join(" · ")}</p>` : ""}
        <div class="form-actions" style="display:grid;gap:10px"><button class="btn block" id="onePitch">${ev.one_pitch ? "Undo: we have 2 pitches after all" : "Can't hire a second pitch: only 1 pitch this week (max 18)"}</button>
        <button class="btn block" id="nmQr">QR code for non-members</button></div></div>`;
    // Step 1: ticks are saved as you go, but the roster doesn't change until step 2, Publish.
    el.querySelectorAll("[data-pick]").forEach((c) => (c.onchange = async () => {
      try { await q(sb.rpc("nm_pick", { p_id: c.dataset.pick, p_on: c.checked }));
        const n = el.querySelectorAll("[data-pick]:checked").length, pub = $("#nmPub", el);
        $("#nmTicked", el).textContent = n; $("#nmAfter", el).textContent = bookings.length + standby.length + n;
        if (pub) pub.textContent = `Publish updated roster${n ? ` (${n} ticked)` : ""}`; }
      catch (e) { c.checked = !c.checked; fail(e); }
    }));
    const pub = $("#nmPub", el);
    if (pub) pub.onclick = async () => {
      if (!el.querySelectorAll("[data-pick]:checked").length) return toast("Tick who gets a spot first");
      try { pub.disabled = true; const n = await q(sb.rpc("nm_publish", { p_event: ev.id })); toast(`Roster published: ${n} added`); refresh(); }
      catch (e) { pub.disabled = false; fail(e); }
    };
    el.querySelectorAll("[data-unpub]").forEach((b) => (b.onclick = async () => {
      try { b.disabled = true; await q(sb.rpc("nm_unpublish", { p_id: b.dataset.unpub })); toast("Back in the waiting area"); refresh(); }
      catch (e) { b.disabled = false; fail(e); }
    }));
    if ($("#nmQr", el)) $("#nmQr", el).onclick = () => playQrModal(ev);
    const op = $("#onePitch", el);
    if (op) op.onclick = async () => {
      if (op.dataset.sure !== "1") { op.dataset.sure = "1"; op.textContent = ev.one_pitch ? "Tap again: back to 2 pitches, up to 36" : "Tap again: tell everyone only 1 pitch, max 18"; return; }
      try { op.disabled = true; await q(sb.rpc("set_one_pitch", { p_event: ev.id, p_on: !ev.one_pitch })); toast(ev.one_pitch ? "Back to 2 pitches" : "Only 1 pitch this week: max 18"); refresh(); }
      catch (e) { op.disabled = false; fail(e); }
    };
  }
  // Football Supervisors: only the night's jobs (scan in, head count, who's not in, add someone with a QR to pay).
  // Football Accounts: payments, accounts and settings, for the admin only.
  function supervisors(el, alive) { return footballScreen(el, alive, "night"); }
  function footballadmin(el, alive) { return footballScreen(el, alive, "admin"); }
  async function footballScreen(el, alive, mode) {
    if (!me) return needSignIn(el, "run the football");
    if (mode === "night" ? !isDoor() && !supFootball() : !isAdmin()) { el.innerHTML = `<div class="empty"><h2>${mode === "night" ? "For organisers" : "For the admin"}</h2></div>`; return; }
    loading(el);
    await sb.rpc("expire_unpaid");
    const now = new Date();
    const [allGames, fs] = await Promise.all([
      q(sb.from("events").select("*").eq("kind", "football").not("day", "is", null).order("day")),
      q(sb.from("fund_state").select("*").single()),
    ]);
    const games = allGames.filter((g) => g.day);
    const ev = games.find((g) => eventEnd(g) > now) || [...games].reverse().find((g) => !g.accounts_posted) || null;
    const awaiting = games.filter((g) => !g.accounts_posted && eventEnd(g) <= now);
    const fetched = ev ? await q(sb.from("bookings").select("*").eq("event_id", ev.id).neq("status", "cancelled").order("created_at")) : [];
    const bookings = forScreen(fetched, mode);
    if (!alive()) return;
    el.innerHTML = `<div class="events">${mode === "night" && ev && eventEnd(ev) > now ? '<div id="nmBox"></div>' : ""}<div id="org"></div></div>`;
    if ($("#nmBox", el)) nmWaitCard($("#nmBox", el), ev, fetched, fs);
    await organiserFootball($("#org", el), ev, bookings, fs, awaiting, games, mode);
  }
  // Non-members: on the night list once approved (tick them in when they turn up); in the accounts only once ticked in.
  const forScreen = (list, mode) => list.filter((b) => !b.nonmember || b.status === "booked" || (mode === "night" && b.status === "standby"));
  async function organiserFootball(box, current, currentBookings, fs, awaiting, games, mode) {
    const night = mode === "night";
    const target = awaiting[0] || current;
    const bookings = target && target !== current ? forScreen(await q(sb.from("bookings").select("*").eq("event_id", target.id).neq("status", "cancelled").order("created_at")), mode) : currentBookings;
    const people = current && !current.accounts_posted ? await q(sb.from("profiles").select("id,name,credit").order("name")) : [];
    const onList = new Set(currentBookings.map((b) => b.user_id).filter(Boolean));
    const full = isAdmin(); // organisers get door duty only
    const debts = full ? await q(sb.from("debts").select("*, profiles(name)").eq("cleared", false).order("on_date")) : [];
    // How many are in the current kitty, for "9 out of 11 kitty players attended".
    const kittyMembers = full && !night ? (await sb.from("profiles").select("id", { count: "exact", head: true }).eq("kitty_session", fs.session_no)).count : null;
    const movedNow = full && !night && target && !target.accounts_posted ? (await transfersOf()).filter((x) => !x.accounts_post_id).reverse() : [];
    // cancelled before Friday 6pm: their money is in this game's takings but now belongs to the credits fund
    const cancelled = target ? (await q(sb.from("bookings").select("*").eq("event_id", target.id).eq("status", "cancelled")))
      .filter((b) => b.status === "cancelled" && b.charge === "payg" && b.paid && ["card", "transfer", "cash"].includes(b.method)) : [];
    // credits check: every credit change since the last accounts, and the credit on members' accounts now
    const [creditMoves, creditRows] = full && target && !target.accounts_posted ? await Promise.all([
      fs.posted_at ? q(sb.from("ledger").select("*").eq("fund", "credits").gt("created_at", fs.posted_at).order("id")) : [],
      q(sb.from("profiles").select("credit"))]) : [[], []];
    // credit that went into places that count: people who played, and kitty joiners
    const fromCredit = target ? bookings.filter((b) => (b.charge === "kitty" || (b.charge === "payg" && b.checked_in))).reduce((t, b) => t + creditPart(b), 0) : 0;
    const nextFri = (() => { const last = games.length ? parseDay(games[games.length - 1].day) : today(); const d = new Date(Math.max(last, today())); d.setDate(d.getDate() + ((5 - d.getDay() + 7) % 7 || (games.length ? 7 : 0))); return d; })();
    const charged = bookings.filter((b) => b.charge !== "covered");
    const METHODS = { card: "Card", transfer: "Transfer", cash: "Cash", owes: "Owes" };
    const adminBits = `${full ? `<h3>Next game</h3><button class="btn small" id="addGame">Add game for ${short(nextFri)}</button>` : ""}
`;
    const pitchDefault = bookings.length >= 28 ? "134.00" : "67.00";
    const hereN = currentBookings.filter((b) => b.checked_in).length, missN = currentBookings.length - hereN;
    box.innerHTML = night ? `<div class="card fb"><h2>Football Supervisors</h2>
      ${current ? `<p class="muted">${esc(current.title)} · ${fmtEvent(current)}</p>
      <div class="stats"><div><span>Here</span><b>${hereN}</b></div><div><span>Not in yet</span><b>${missN}</b></div><div><span>Booked</span><b>${currentBookings.length}</b></div></div>` : '<p class="muted">No game scheduled.</p>'}
      ${current && !current.accounts_posted ? `<button class="btn solid block" id="fbScan">Scan tickets to check people in</button><div id="fbIn"></div>` : ""}
      ${current ? `<h3>Who's booked · ${short(parseDay(current.day))}</h3>
      <p class="muted">Scan their ticket, or tap a name when they arrive. People who aren't members have no ticket: tick their name, then tap Pay QR so they pay on their phone.</p>
      ${[["Not in yet", currentBookings.filter((b) => !b.checked_in)], ["Here", currentBookings.filter((b) => b.checked_in)]].map(([head, list]) => currentBookings.length ? `<h4>${head} (${list.length})</h4>
      <div class="attend">${list.map((b) => `<label class="check"><input type="checkbox" data-here="${b.id}" ${b.checked_in ? "checked" : ""} ${current.accounts_posted ? "disabled" : ""}> ${esc(b.display_name)}${b.nonmember ? ' <span class="tag">Not a member</span>' : ""}${b.paid ? "" : ' <span class="tag warn">Unpaid</span>'}${b.topup_method === "link" ? ' <span class="tag warn">Top-up unpaid</span>' : ""}${b.risk_ok ? ' <span class="tag">Own risk ✓</span>' : ""}${!b.paid && b.pitch_link && b.status === "booked" && !current.accounts_posted ? ` <button class="btn small" data-payqr="${b.id}">Pay QR</button>` : ""}${current.accounts_posted || !full ? "" : ` <button class="btn small" data-drop="${b.id}" style="margin-left:auto">Remove</button>`}</label>`).join("") || '<p class="muted">No one.</p>'}</div>` : "").join("") || '<p class="muted">No one has booked yet.</p>'}
      <p class="muted">Anyone paid for pay and play who isn't ticked when the accounts are posted keeps what they paid as credit on their account for their next booking.</p>
      ${current.accounts_posted ? "" : `<h3>Add someone who wasn't on the list, or top up to the kitty</h3>
      <div class="grid2">
        <div><label>Paying</label><select id="wiType"><option value="payg">Pay and play ${money(Math.max(Number(current.price), 6))}</option><option value="topup">Top up to the kitty £9 (already on the list)</option><option value="kitty">Join the kitty £15</option></select></div>
        <div><label>Member</label><select id="wiUser"></select></div>
        <div><label>Name</label><input id="wiName" placeholder="Their name"></div>
        <div><label id="wiPrice">Pays ${money(Math.max(Number(current.price), 6))} by</label><select id="wiMeth"><option value="link">Card: show a QR to pay on their phone</option><option value="cash">Cash</option>${isAdmin() ? '<option value="owes">Pays later (admin\'s say-so)</option>' : ""}</select></div>
      </div>
      <p class="muted">Payment is needed on the night: a QR to pay by card on their own phone, or cash. With the QR, they show as paid here once Square confirms it. A kitty top-up can be paid the same way.</p>
      <label class="check"><input type="checkbox" id="wiRisk"> They've confirmed they play at their own risk</label>
      <div class="form-actions"><button class="btn solid block" id="wiAdd">Add and mark as here</button></div>`}` : ""}
    </div>` : `<div class="card fb"><h2>Football Accounts</h2>
      ${target ? "" : '<p class="muted">No game to show yet.</p>'}
      ${target ? paymentsBreakdown(target, bookings, cancelled, full, METHODS, pitchDefault, fs, kittyMembers, movedNow) : ""}
      ${full && target ? `      ${!target.accounts_posted && eventStart(target) <= new Date() ? `
        ${debts.length ? `<h3>Owed from earlier games</h3>
        <p class="muted">Paid now: the money is in what you received for this game. Write off: no money, it's just no longer owed. ${debts.some((d) => d.fund === "kitty") ? "Kitty money paid now goes to the kitty; other owed money goes to the events fund." : "Owed money paid now goes to the events fund."}</p>
        ${debts.map((d) => `<div class="debt-row" style="display:flex;gap:8px;align-items:center;justify-content:space-between;margin:6px 0"><span>${esc(d.profiles?.name || "Member")} owes ${money(d.amount)} (${esc(d.reason)})</span>
          <select data-debt="${d.id}" style="padding:4px;font-size:13px;flex:none"><option value="">Still owes</option><option value="paid">Paid now</option>${"fund" in d ? '<option value="waive">Write off</option>' : ""}</select></div>`).join("")}` : ""}
        <div class="grid2">
          <div><label>Game format</label><input id="fmt" value="3 team sudden death games"></div>
          <div><label>Turnout</label><input id="turnout" type="number" min="0" value="${bookings.filter((b) => b.checked_in).length}"></div>
        </div>
        <h3>Money actually received</h3>
        <p class="muted">From the Square summary, your bank and cash in hand. Filled in from the app's records, so change them to match.</p>
        <div class="grid2">
          <div><label>Square (£)</label><input id="rSquare" type="number" step="0.01" value="${sumBy([...bookings, ...cancelled], "card")}"></div>
          <div><label>Transfers (£)</label><input id="rTransfer" type="number" step="0.01" value="${sumBy([...bookings, ...cancelled], "transfer")}"></div>
          <div><label>Cash or PayPal (£)</label><input id="rCash" type="number" step="0.01" value="${sumBy([...bookings, ...cancelled], "cash")}"></div>
          <div><label>From credits (£)</label><input id="rCredit" type="number" value="${fromCredit.toFixed(2)}" readonly title="Worked out from who paid with credit and turned up"></div>
        </div>
        <p class="muted">From credits is filled in by the app: players who turned up and paid from their account credit.</p>
        <h3>Costs</h3>
        <div class="grid2">
          <div><label>Goals pitch hire (£)</label><input id="hire" type="number" step="0.01" value="${pitchDefault}"></div>
          <div><label>Card fees (£)</label><input id="fees" type="number" step="0.01" value="${[...bookings, ...cancelled].reduce((t, b) => t + Number(b.card_fee || 0) + Number(b.topup_fee || 0), 0).toFixed(2)}"></div>
        </div>
        <h3>Receipt photos</h3>
        <div class="grid2">
          <div><label>Goals receipt</label><input id="phGoals" type="file" accept="image/*"></div>
          <div><label>Square summary</label><input id="phSquare" type="file" accept="image/*"></div>
        </div>
        <div class="form-actions"><button class="btn solid block" id="draft">Draft accounts</button></div>
        <div id="draftBox" hidden><label>Accounts (edit freely)</label><textarea id="acc" rows="18" class="mono"></textarea>
          <div class="form-actions" style="display:grid;gap:10px"><button class="btn solid block" id="post">Confirm and post to board</button><button class="btn block" id="copy">Copy for WhatsApp</button></div></div>`
        : !target.accounts_posted ? '<p class="muted">After the game, the accounts tools appear here.</p>' : ""}` : ""}
      ${adminBits}
    </div>`;

    // Write-down: the pitch hire typed in below updates the costs, the result and the kitty after.
    const hireIn = $("#hire", box), kit = $("#pbKit", box);
    if (hireIn && $("#pbRes", box)) hireIn.addEventListener("input", () => {
      const r2 = (n) => Math.round(n * 100) / 100, h = Number(hireIn.value) || 0;
      const got = Number(kit?.dataset.got ?? 0), fee = Number(kit?.dataset.fee ?? 0), res = r2(got - h - fee);
      if (!kit) return;
      $("#pbRent", box).textContent = money(h); $("#pbCosts", box).textContent = `(${money(h + fee)})`;
      $("#pbRes", box).textContent = res < 0 ? `(${money(-res)})` : money(res);
      kit.textContent = money(r2(Number(kit.dataset.before) + res));
    });
    // BR3 Family Events for the game's week (Saturday to Friday): before, subscriptions received, after.
    const famBox = $("#pbFam", box);
    if (famBox) (async () => {
      try {
        const d = parseDay(famBox.dataset.day), from = new Date(d), to = new Date(d);
        from.setDate(from.getDate() - 6); to.setDate(to.getDate() + 1);
        const [subs, famRows, fsNow] = await Promise.all([
          q(sb.from("square_payments").select("gross,fee,refunded").eq("kind", "subscription").eq("status", "COMPLETED").gte("paid_at", from.toISOString()).lt("paid_at", to.toISOString())),
          q(sb.from("ledger").select("amount,on_date").eq("fund", "family").gte("on_date", isoDay(from))),
          q(sb.from("fund_state").select("family").single()),
        ]);
        const r2 = (n) => Math.round(n * 100) / 100;
        // The fund as it stood at the end of the game's week, not today: later weeks' money belongs to later accounts.
        const before = r2(Number(fsNow.family || 0) - famRows.reduce((t, l) => t + Number(l.amount), 0));
        const after = r2(before + famRows.filter((l) => l.on_date <= isoDay(d)).reduce((t, l) => t + Number(l.amount), 0));
        const net = r2(subs.reduce((t, x) => t + Number(x.gross) - Number(x.fee) - Number(x.refunded || 0), 0)), other = r2(after - before - net);
        const row = (a, b) => `<tr><td>${a}</td><td class="amt">${b}</td></tr>`;
        famBox.innerHTML = `${row("Before", money(before))}
          ${row("Subscriptions received", money(net))}
          ${other ? row(`Other money ${other > 0 ? "in" : "spent"}`, other > 0 ? money(other) : `(${money(-other)})`) : ""}
          ${row("After", `<b>${money(after)}</b>`)}`;
      } catch { famBox.innerHTML = '<tr><td colspan="2" class="muted">Couldn\'t load this week\'s subscriptions.</td></tr>'; }
    })();
    if ($("#fbScan", box)) {
      $("#fbScan", box).onclick = () => scanTicket(checkIn);
      whosIn($("#fbIn", box), current.id, (t) => { const c = box.querySelector(`[data-here="${t.id}"]`); if (c && t.status === "booked") refresh(); });
    }
    if ($("#addGame", box)) $("#addGame", box).onclick = async () => {
      try {
        await q(sb.from("events").insert({ kind: "football", title: "Friday Weekly Footie", day: dayKey(nextFri), time: "21:15", location: "Goals Beckenham, Elmers End",
          details: "Weekly 5-a-side every Friday night. All abilities welcome. £6 pay as you play, or £15 for the kitty.", price: 6, capacity: 36, access: "members" }));
        toast("Game added"); refresh();
      } catch (e) { fail(e); }
    };
    const wu = $("#wiUser", box), wt = $("#wiType", box);
    if (wu) {
      // A top-up is for a member already on the list for pay and play: they pay the rest of the £15 and become a kitty place.
      const payg = new Map(currentBookings.filter((b) => b.user_id && b.charge === "payg").map((b) => [b.user_id, b]));
      const left = (b) => (b.paid && !["owes", "credit"].includes(b.method) ? 15 - Number(b.amount) : 15 - Number(b.paid && b.method === "credit" ? b.amount : b.credit_used || 0));
      const fill = () => {
        const t = wt.value, list = t === "topup" ? people.filter((p) => payg.has(p.id)) : people.filter((p) => !onList.has(p.id));
        wu.innerHTML = (t === "payg" ? '<option value="">Not a member (type name)</option>' : '<option value="">Choose a member</option>')
          + list.map((p) => `<option value="${p.id}" data-credit="${Number(p.credit) || 0}">${esc(p.name)}${t === "topup" ? ` (paid ${money(payg.get(p.id).amount)})` : Number(p.credit) > 0 ? ` (${money(p.credit)} credit)` : ""}</option>`).join("");
      };
      const sync = () => { const t = wt.value;
        const price = t === "kitty" ? 15 : Number(current.price);
        // Offer prices are for members; anyone else pays the full £6.
        $("#wiPrice", box).textContent = t === "topup" ? `Tops up ${wu.value ? money(left(payg.get(wu.value))) : "the rest"} by`
          : `Pays ${money(t === "kitty" ? 15 : wu.value ? price : Math.max(price, 6))} by`;
        $("#wiName", box).disabled = t !== "payg" || !!wu.value;
      };
      wt.onchange = () => { fill(); sync(); }; wu.onchange = sync; fill(); sync();
      $("#wiAdd", box).onclick = async () => {
        if (wt.value !== "payg" && !wu.value) return toast("Choose the member");
        if (wt.value === "payg" && !wu.value && !$("#wiName", box).value.trim()) return toast("Type their name");
        if (!$("#wiRisk", box).checked) return toast("Tick that they've confirmed they play at their own risk");
        try {
          $("#wiAdd", box).disabled = true;
          const b = (await q(sb.rpc("add_walkin", { p_event: current.id, p_user: wu.value || null, p_name: wt.value === "payg" ? $("#wiName", box).value.trim() || null : null, p_method: $("#wiMeth", box).value, p_choice: wt.value })));
          const row = Array.isArray(b) ? b[0] : b;
          if (row && row.id) await q(sb.rpc("set_risk", { p_id: row.id }));
          toast(row && row.charge === "covered" ? `${row.display_name} added (in the kitty, no charge)` : $("#wiMeth", box).value === "owes" ? `${row.display_name} added. They pay later; it shows as owed in the accounts` : wt.value === "topup" ? (row.topup_method === "link" ? `${row.display_name} is in the kitty. Show them the QR to pay` : `${row.display_name} topped up and in the kitty ✓`) : "Added and marked as here"); await refresh();
          if (row && (row.pitch_link && !row.paid || row.topup_method === "link")) guestLinkModal(current, row);
        } catch (e) { $("#wiAdd", box).disabled = false; fail(e); }
      };
    }
    box.querySelectorAll("[data-drop]").forEach((d) => (d.onclick = async (e) => {
      e.preventDefault();
      if (d.dataset.sure !== "1") { d.dataset.sure = "1"; d.textContent = "Tap again to remove"; return; }
      try { d.disabled = true; await q(sb.rpc("cancel_booking", { p_id: d.dataset.drop })); toast("Removed from the list"); refresh(); } catch (err) { d.disabled = false; fail(err); }
    }));
    box.querySelectorAll("[data-payqr]").forEach((x) => (x.onclick = (e) => { e.preventDefault(); const row = currentBookings.find((b) => b.id === x.dataset.payqr); if (row) guestLinkModal(current, row); }));
    box.querySelectorAll("[data-here]").forEach((c) => (c.onchange = async () => {
      try { await q(sb.rpc("set_here", { p_id: c.dataset.here, p_on: c.checked })); toast(c.checked ? "Marked as here" : "Unmarked"); refresh(); } catch (e) { c.checked = !c.checked; fail(e); }
    }));
    box.querySelectorAll("[data-charge]").forEach((s) => (s.onchange = async () => {
      try { await q(sb.rpc("set_booking_charge", { p_id: s.dataset.charge, p_charge: s.value }));
        toast(s.value === "kitty" ? "In the kitty now. Set how they paid, or Owes to pay later" : "Back to pay and play"); refresh(); }
      catch (e) { s.value = s.value === "kitty" ? "payg" : "kitty"; fail(e); }
    }));
    box.querySelectorAll("[data-topm]").forEach((s) => (s.onchange = async () => {
      try { await q(sb.rpc("set_topup_method", { p_id: s.dataset.topm, p_method: s.value })); toast("Saved"); refresh(); } catch (e) { fail(e); }
    }));
    box.querySelectorAll("[data-meth]").forEach((s) => (s.onchange = async () => {
      try { await q(sb.from("bookings").update({ method: s.value || null, paid: !!s.value && s.value !== "owes" }).eq("id", s.dataset.meth)); toast("Saved"); refresh(); } catch (e) { fail(e); }
    }));
    const dr = $("#draft", box);
    if (!dr) return;
    const methodOf = (b) => b.method || "owes";
    const photos = {};
    [["phGoals", 0], ["phSquare", 1]].forEach(([id, i]) => {
      const f = $("#" + id, box);
      if (f) f.onchange = () => { const file = f.files[0]; if (!file) return delete photos[i];
        const rd = new FileReader(); rd.onload = async () => { photos[i] = await shrink(rd.result, 1600); }; rd.readAsDataURL(file); };
    });
    dr.onclick = async () => {
      // Money moved between funds since the last accounts: the funds before it, then the moves.
      const moved = (await transfersOf()).filter((x) => !x.accounts_post_id).reverse(), mv = pendingNet(moved);
      const debtPick = (v) => [...box.querySelectorAll("[data-debt]")].filter((c) => c.value === v).map((c) => debts.find((d) => d.id === c.dataset.debt));
      const cleared = debtPick("paid"), waived = debtPick("waive");
      const all = bookings, here = all.filter((b) => b.checked_in);
      if (!here.length) return toast(`Tick who turned up under "Who's turned up" first`);
      const turnout = Number($("#turnout", box).value) || here.length;
      const kittyHere = here.filter((b) => b.charge === "covered" || b.charge === "kitty");
      const kp = all.filter((b) => b.charge === "kitty");
      const payers = Math.max(turnout - kittyHere.length, 0);
      const pg = here.filter((b) => b.charge === "payg");
      const counts = (b) => b.charge === "kitty" || b.checked_in;
      const viaCredit = all.filter((b) => b.charge !== "covered" && counts(b) && creditPart(b) > 0);
      const owing = all.filter((b) => b.charge !== "covered" && counts(b) && methodOf(b) === "owes");
      const noShows = all.filter((b) => b.charge === "payg" && !b.checked_in && b.paid && (b.user_id || b.booked_by));
      const noShowCash = noShows.filter((b) => ["card", "transfer", "cash"].includes(b.method));
      // Didn't play and never paid the rest: the credit they put in goes back to them.
      const creditBack = all.filter((b) => b.charge === "payg" && !b.checked_in && !b.paid && Number(b.credit_used) > 0 && (b.user_id || b.booked_by));
      const sum = (xs) => xs.reduce((t, b) => t + Number(b.amount), 0);
      const sumCash = (xs) => xs.reduce((t, b) => t + cashPart(b), 0), sumCredit = (xs) => xs.reduce((t, b) => t + creditPart(b), 0);
      const toCredits = sumCash(noShowCash) + sumCash(cancelled);
      const clearedAmt = cleared.reduce((t, d) => t + Number(d.amount), 0);
      const clearedKitty = cleared.filter((d) => d.fund === "kitty").reduce((t, d) => t + Number(d.amount), 0), clearedEv = clearedAmt - clearedKitty;
      const rSq = Number($("#rSquare", box).value) || 0, rTr = Number($("#rTransfer", box).value) || 0, rCa = Number($("#rCash", box).value) || 0;
      const received = rSq + rTr + rCa, rCr = sumCredit(viaCredit), receivedAll = received + rCr;
      const hire = Number($("#hire", box).value) || 0, fees = Number($("#fees", box).value) || 0;
      // What should have come in (credit included): kitty joiners, the price from everyone else who played,
      // owed money cleared, and money from people who paid but didn't play or cancelled for credit; less deferred.
      const TP = Number(target.price);
      const friendsHere = pg.filter((b) => b.booked_by), fAmt = sum(friendsHere);
      // New members' £1 first games: the events fund pays the rest into the kitty.
      const introHere = pg.filter((b) => Number(b.intro_cover) > 0), introAmt = sum(introHere), introCover = introHere.reduce((t, b) => t + Number(b.intro_cover), 0);
      const expGross = kp.length * 15 + Math.max(payers - friendsHere.length - introHere.length, 0) * TP + fAmt + introAmt;
      const expIn = expGross + clearedAmt + toCredits - sumCash(owing) - all.filter((b) => b.topup_method === "owes").reduce((t, b) => t + Number(b.topup || 0), 0);
      const diff = Math.round((receivedAll - expIn) * 100) / 100;
      // Same split as post_accounts: cleared debts go to events, unused money to credits, the rest to the kitty.
      const income = received + rCr - toCredits - clearedEv;
      const net = income - hire - fees, newKitty = Number(fs.kitty) + net + introCover, newEv = Number(fs.events) + clearedEv - introCover;
      // Credits: held at the last accounts + added - used (+ no-shows credited now) must equal members' accounts.
      const oldCr = Number(fs.credits_posted ?? fs.credits ?? 0);
      const crIn = creditMoves.filter((m) => Number(m.amount) > 0), crOut = creditMoves.filter((m) => Number(m.amount) < 0);
      const crAdded = crIn.reduce((t, m) => t + Number(m.amount), 0), crUsed = -crOut.reduce((t, m) => t + Number(m.amount), 0);
      const crNow = sum(noShows) + creditBack.reduce((t, b) => t + Number(b.credit_used), 0);
      const newCr = Math.round((oldCr + crAdded - crUsed + crNow) * 100) / 100;
      const onAccounts = Math.round((creditRows.reduce((t, r) => t + Number(r.credit || 0), 0) + crNow) * 100) / 100;
      const g = fs.games_played + 1, ORD = ["1st", "2nd", "3rd", "4th", "5th"], L = "________", d = parseDay(target.day);
      // Mohamed's WhatsApp layout: prior funds, who came, expected, paid as, costs, updated funds.
      const r2 = (n) => Math.round(n * 100) / 100;
      const ordDay = (n) => n + (n % 10 === 1 && n !== 11 ? "st" : n % 10 === 2 && n !== 12 ? "nd" : n % 10 === 3 && n !== 13 ? "rd" : "th");
      const names = (xs, f = (b) => b.display_name) => xs.map(f).join(", ");
      const paygFull = r2(Math.max(payers - friendsHere.length - introHere.length, 0) * TP + fAmt + introAmt + introCover);
      const sameFriends = !friendsHere.length || fAmt === friendsHere.length * TP;
      const owedTopups = all.filter((b) => b.topup_method === "owes" && Number(b.topup) > 0);
      const owingAmt = r2(sumCash(owing) + owedTopups.reduce((t, b) => t + Number(b.topup), 0));
      const expFootball = r2(expGross + clearedAmt - owingAmt);
      const crHeld = r2(toCredits - rCr); // put into credit less credit used, from this game
      // BR3 Family Events: the week's subscriptions (Saturday to the game's Friday), with the fund before and after.
      // Loaded first, so the family fund can sit in the prior and updated funds too.
      let fam = null;
      const wkStart = new Date(d); wkStart.setDate(wkStart.getDate() - 6);
      try {
        const wkEnd = new Date(d); wkEnd.setDate(wkEnd.getDate() + 1);
        const [subs, famRows, fsNow] = await Promise.all([
          q(sb.from("square_payments").select("gross,fee,refunded,label,status").eq("kind", "subscription").eq("status", "COMPLETED").gte("paid_at", wkStart.toISOString()).lt("paid_at", wkEnd.toISOString())),
          q(sb.from("ledger").select("amount,on_date").eq("fund", "family").gte("on_date", isoDay(wkStart))),
          q(sb.from("fund_state").select("family").single()),
        ]);
        // Before and after as they stood for the game's week, even when the accounts are drafted weeks later.
        const famPrior = r2(Number(fsNow.family || 0) - famRows.reduce((s2, l) => s2 + Number(l.amount), 0));
        const famNow = r2(famPrior + famRows.filter((l) => l.on_date <= isoDay(d)).reduce((s2, l) => s2 + Number(l.amount), 0));
        // Individual, Concessionary and Family are always listed, even with none that week.
        const plan = (l) => { const n = String(l || "").toLowerCase(); return n.includes("famil") ? "Family" : n.includes("conces") ? "Concessionary" : "Individual"; };
        const byPlan = new Map(["Individual", "Concessionary", "Family"].map((k) => [k, { n: 0, gross: 0, fee: 0, net: 0 }]));
        subs.forEach((p) => { const k = plan(p.label), x = byPlan.get(k) || { n: 0, gross: 0, fee: 0, net: 0 };
          x.n++; x.gross += Number(p.gross); x.fee += Number(p.fee); x.net += Number(p.gross) - Number(p.fee) - Number(p.refunded || 0); byPlan.set(k, x); });
        const tot = [...byPlan.values()].reduce((s2, x) => ({ n: s2.n + x.n, gross: s2.gross + x.gross, fee: s2.fee + x.fee, net: s2.net + x.net }), { n: 0, gross: 0, fee: 0, net: 0 });
        fam = { famNow, famPrior, byPlan, tot, other: r2(famNow - famPrior - tot.net) };
      } catch { fam = null; }
      // Where the money sits: Square + Starling, last week (from the last reconciliation) and now.
      const prevRec = await q(sb.from("reconciliations").select("square_actual,starling").order("id", { ascending: false }).limit(1)).then((r) => r[0] || null).catch(() => null);
      const famP = fam ? fam.famPrior : null, famA = fam ? fam.famNow : null;
      const allPrior = r2(Number(fs.kitty) + Number(fs.events) + oldCr + (famP || 0));
      const allAfter = r2(newKitty + newEv + newCr + (famA || 0));
      const where = (sq, st) => (sq == null ? "" : st == null ? `(Square ${money(sq)})` : `(Square + Starling = ${money(sq)} + ${money(st)})`);
      const t = [`Turnout ${turnout} - ${ordDay(d.getDate())} ${MONTHS_LONG[d.getMonth()]} - ${g >= 5 ? `${ORD[g - 1] || g + "th"} and last game of this kitty session` : `${ORD[g - 1] || g + "th"} kitty game of up to 5 consecutive games`}`];
      if ($("#fmt", box).value.trim()) t.push("", $("#fmt", box).value.trim());
      // Expected and actual for this game first (the reconciliation), then the funds.
      // Expected stays at the full price for everyone who played; the events fund's share of the
      // new member deal is shown as money received instead.
      const expAll = r2(expFootball + introCover);
      const gotAll = r2(received - crHeld + introCover);
      t.push("", "Kitty restarts when either fund drops below £150 or we have had a maximum of 5 consecutive games",
        L, "EXPECTED AND ACTUAL FOR THIS GAME", `Turnout ${turnout}`, `Kitty players who came ${kittyHere.length}${kittyMembers != null ? ` out of ${kittyMembers}` : ""}`,
        `Joined the kitty: ${kp.length} × £15 = ${money(kp.length * 15)}`,
        `Paid and played: ${payers}${sameFriends ? ` × ${money(TP)}` : ""} = ${money(paygFull)}${sameFriends ? "" : ` (includes ${friendsHere.length} friend${friendsHere.length === 1 ? "" : "s"} ${money(fAmt)})`}`);
      if (cleared.length) t.push(`Owed money cleared ${money(clearedAmt)}: ${names(cleared, (x) => x.profiles?.name || "Member")}`);
      if (waived.length) t.push(`Written off (no money): ${names(waived, (x) => `${x.profiles?.name || "Member"} ${money(x.amount)} ${x.reason}`)}`);
      if (owing.length || owedTopups.length) t.push(`Less not paid yet (${money(owingAmt)}): ${names([...owing, ...owedTopups.filter((b) => !owing.includes(b))])}`);
      t.push(`Total expected ${money(expAll)}`, "", "Received", `Card via Square ${money(rSq)}`);
      if (crHeld) t.push(crHeld < 0 ? `Credits (used ${money(rCr)} - kept as credit ${money(toCredits)}) ${money(-crHeld)}` : `Credits (used ${money(rCr)} - kept as credit ${money(toCredits)}) (${money(crHeld)})`);
      t.push(`Cash ${money(rCa)}`, `Transfers ${money(rTr)}`);
      if (introCover) t.push(`From the events fund (new member offer: ${names(introHere)}) ${money(introCover)}`);
      t.push(`Total received ${money(gotAll)}`, diff === 0 ? "Balanced ✓" : `Not balanced: ${money(Math.abs(diff))} ${diff > 0 ? "more" : "less"} than expected`);
      // Prior funds as the last accounts left them; money moved between funds since then is listed below.
      t.push(L, "Prior funds", `Kitty fund ${money(r2(Number(fs.kitty) - mv.kitty))}`, `Events fund ${money(r2(Number(fs.events) - mv.events))}`, `Credits held ${money(oldCr)}`);
      if (famP != null) t.push(`Family Events ${money(famP)}`);
      t.push("", `TOTAL ALL FUNDS ${money(allPrior)}`);
      if (prevRec) t.push(where(prevRec.square_actual, prevRec.starling));
      if (moved.length) t.push("", "Moved between funds since the last accounts", ...moved.map(transferLine));
      t.push(L, `These ${kittyHere.length}${kittyMembers != null ? ` out of ${kittyMembers}` : ""} kitty contributors came`, ...kittyHere.map((b) => b.display_name));
      if (kp.length) t.push("", `${kp.length} joined the kitty this game: ${kp.length} × £15 = ${money(kp.length * 15)}`,
        ...kp.map((b) => b.display_name + (Number(b.topup) > 0 ? ` (topped up ${money(b.topup)} from pay and play)` : "")));
      const res = r2(gotAll - clearedEv - hire - fees);
      t.push(L, "Costs", `Rental ${money(hire)}`, `Card ${money(fees)}`, "");
      if (clearedKitty) t.push(`${money(clearedKitty)} kitty money owed, now paid, goes to the kitty`);
      if (clearedEv) t.push(`${money(clearedEv)} owed money cleared goes to the events fund`);
      t.push(res < 0 ? `Costs over receipts -(${money(-res)})` : `Receipts over costs ${money(res)}`);
      t.push("—————————", "Updated funds", `Kitty fund ${money(newKitty)}`, `Events fund ${money(newEv)}`, `Credits held ${money(newCr)}`);
      if (famA != null) t.push(`Family Events ${money(famA)}`);
      t.push("", `TOTAL ALL FUNDS ${money(allAfter)}`);
      if (fs.square_balance != null) t.push(where(Number(fs.square_balance), fs.starling_balance_at ? Number(fs.starling_balance) : null).replace("=", "are"));
      if (newCr !== onAccounts) t.push(`Check before posting: members' accounts hold ${money(onAccounts)} in credit, ${money(Math.abs(newCr - onAccounts))} ${onAccounts > newCr ? "more" : "less"} than this.`);
      const owes = [...debts.filter((x) => !cleared.includes(x) && !waived.includes(x)).map((x) => `${x.profiles?.name || "Member"} ${money(x.amount)} ${esc(x.reason)}`),
        ...owing.filter((b) => cashPart(b) > 0).map((b) => `${b.display_name} ${money(cashPart(b))} ${short(d)}`),
        ...owedTopups.map((b) => `${b.display_name} ${money(b.topup)} ${short(d)} (kitty top-up)`)];
      t.push(L, "These OWE", ...(owes.length ? owes : ["All clear"]));
      if (newKitty < 150 || g >= 5) t.push(L, `Kitty restarts: ${newKitty < 150 ? "fund is below £150" : "5 games played"}. Anything over £100 moves to the events fund and the next game starts a new kitty.`);
      if (fam) {
        const dd = (x) => `${DAYS[x.getDay()]} ${x.getDate()} ${MONTHS[x.getMonth()]}`;
        t.push(L, "BR3 FAMILY EVENTS", `Prior fund ${money(fam.famPrior)}`, "", `Weekly subscriptions for BR3 Family Events (${dd(wkStart)} - ${dd(d)})`,
          "Type - no. - £/sub - received - less card costs - net received");
        [...fam.byPlan.entries()].forEach(([k, x]) =>
          t.push(`${k} - ${x.n} - ${x.n ? money(x.gross / x.n) : "-"} - ${money(x.gross)} - (${money(x.fee)}) - ${money(x.net)}`));
        t.push(`Total - ${fam.tot.n} - - ${money(fam.tot.gross)} - (${money(fam.tot.fee)}) - ${money(fam.tot.net)}`);
        if (fam.other) t.push(`Other money ${fam.other > 0 ? "in" : "spent"} ${fam.other > 0 ? money(fam.other) : `(${money(-fam.other)})`} (see the BR3 Family Events Accounts chat)`);
        t.push("", `Updated fund ${money(fam.famNow)}`);
      } else t.push(L, "BR3 FAMILY EVENTS", "Couldn't load this week's subscriptions. Add them by hand.");
      t.push(L, "For all the funds together, checked against the Square account, see the Accounts Reconciliation chat.");
      $("#acc", box).value = t.join("\n"); $("#draftBox", box).hidden = false;
      $("#post", box).onclick = async () => {
        const methods = {}; all.forEach((b) => { if (b.charge !== "covered" && b.method !== "credit") methods[b.id] = methodOf(b); });
        try {
          $("#post", box).disabled = true;
          await q(sb.rpc("post_accounts", { p_event: target.id, p_body: $("#acc", box).value, p_hire: hire, p_fees: fees, p_methods: methods,
            p_cleared: cleared.map((x) => x.id), p_received: received, p_images: [photos[0], photos[1]].filter(Boolean),
            ...(waived.length ? { p_waived: waived.map((x) => x.id) } : {}) }));
          toast("Accounts posted to the Friday Football Accounts chat"); refresh();
        } catch (e) { $("#post", box).disabled = false; fail(e); }
      };
      $("#copy", box).onclick = async () => { try { await navigator.clipboard.writeText($("#acc", box).value); toast("Copied. Paste it into WhatsApp"); } catch { $("#acc", box).select(); toast("Select all and copy"); } };
    };
  }
  // An event's picture from the phone's photos, shrunk like post photos.
  function picture(file) {
    return new Promise((res) => { const rd = new FileReader(); rd.onload = async () => res(await shrink(rd.result, 1000)); rd.readAsDataURL(file); });
  }
  // ---------- SWINGVOTE (The Big Debate) ----------
  // An event with a SwingVote room code: applicants give their SwingVote ID on the form, the admin sees
  // whose it is before approving, and the door scan puts them "in the room" on SwingVote.
  async function swingCall(body) {
    const { data: { session } } = await sb.auth.getSession();
    const res = await fetch("/.netlify/functions/swingvote", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${session?.access_token || ""}` }, body: JSON.stringify(body) });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(out.error || "Couldn't reach SwingVote");
    return out;
  }
  function swingInfo(b) {
    const warn = (x) => `<div class="tag warn" style="margin-top:4px">${x}</div>`;
    const id = b.swing_id ? `<b>${esc(b.swing_id)}</b>` : "";
    const line = !b.swing_id ? warn("No SwingVote ID given")
      : b.swing_found ? `<div style="margin-top:4px">SwingVote ${id}: <b>${esc(b.swing_name || "")}</b> ✓</div>`
      : b.swing_checked_at ? warn(`SwingVote ${id} not found`) : `<div style="margin-top:4px">SwingVote ${id}: not checked yet</div>`;
    return `${line}<div class="row" style="margin:4px 0">${b.swing_id ? `<button class="btn small" data-swcheck="${b.id}">Check on SwingVote</button>` : ""}<button class="btn small" data-swcheck="${b.id}" data-typed="${esc(b.swing_id || "-")}">${b.swing_id ? "Change ID" : "Add their ID"}</button></div>`;
  }
  async function swingAdmit(code, box) {
    if (!box) return;
    try {
      const r = await swingCall({ action: "admit", code });
      if (r.skip || !box.isConnected) return;
      const row = (v) => `<div class="list-row"><span class="muted">SwingVote</span><b style="text-align:right">${v}</b></div>`;
      box.innerHTML = row(r.ok ? `In the room ✓ ${esc(r.name || "")}${r.already ? " (already)" : ""}` : `<span style="color:var(--warn,#e0a030)">Not in the room: ${esc(r.reason || "no SwingVote ID")}</span>`);
    } catch (e) { if (box.isConnected) box.innerHTML = `<p class="note">SwingVote: ${esc(e.message)}. Add them in SwingVote's room page by their ID.</p>`; }
  }
  // The event's own vetting questions (up to 5) and its SwingVote room, in Edit this event.
  function vetFields(e) {
    const qs = e.vet_questions || [];
    return `<div style="grid-column:1/-1"><label>SwingVote room code (The Big Debate; empty = not linked)</label><input data-f="swing_room" value="${esc(e.swing_room || "")}" placeholder="BIGDEBATE-12DEC">
      <p class="muted" style="font-size:14px;margin-top:4px">When set, applicants must give their SwingVote ID, you see whose it is before approving, and the door scan puts them in the room on SwingVote. Set the room up in SwingVote first (More → The Big Debate room).</p></div>
      <div style="grid-column:1/-1"><label>This event's vetting questions (on the application form, on top of the usual ones)</label>
      ${"ABCDE".split("").map((L, i) => `<input data-f="vet${i}" value="${esc(qs[i] || "")}" maxlength="300" placeholder="Vetting question ${L}" style="margin-top:6px">`).join("")}
      <p class="muted" style="font-size:14px;margin-top:4px">Leave any empty to skip it. They show on this event's Jotform, and the answers come back with the application.</p></div>`;
  }
  // ---------- CHECK-IN AT THE DOOR ----------
  // Checks a ticket in and shows who it is, what they booked, whether they've paid and any note.
  async function checkIn(code, again) {
    try {
      const t = await q(sb.rpc("check_in_details", { p_code: code }));
      const ok = t.status === "booked" && !t.already;
      const due = Number(t.amount || 0) - Number(t.credit_used || 0), owes = t.status === "booked" && !t.paid && due > 0 && t.charge !== "covered";
      const head = t.status === "pending" ? "Not approved yet, not booked" : t.status === "declined" ? "This booking was declined" : t.status === "waitlist" ? "On the waitlist, not booked" : t.status === "cancelled" ? "This booking was cancelled" : t.already ? "Already checked in" : "Checked in ✓";
      const row = (k, v) => `<div class="list-row"><span class="muted">${k}</span><b style="text-align:right">${v}</b></div>`;
      if (onCheckedIn) onCheckedIn(t);
      modal(`<button class="close" aria-label="Close">×</button>
        <p class="${ok ? "" : "note"}" style="font-size:18px;margin:0 0 6px"><b>${head}</b></p>
        <h2 style="font-size:26px;margin:0 0 ${t.handle ? 2 : 12}px">${esc(t.guest_name || t.name)}</h2>
        ${t.handle ? `<p class="muted" style="font-size:18px;margin:0 0 12px">Handle: <b>${esc(t.handle)}</b></p>` : ""}
        ${row("Event", `${esc(t.title)} · ${short(parseDay(t.day))} ${hhmm(t.time)}`)}
        ${t.ticket_type ? row("Ticket", t.ticket_type === "audience" ? `Audience${t.linked_to ? `, with ${esc(t.linked_to)}` : ""}` : "Player") : row("Places", t.places)}
        ${t.app_check ? row("Opened the app in the 24 hours before", seenOk(t)) : ""}
        ${t.adult_name ? row("Under 16, adult attending", esc(t.adult_name)) : ""}
        ${t.age || t.gender ? row("Age", `${t.age ? esc(t.age) : "?"}${t.gender ? ` · ${esc(t.gender)}` : ""}`) : ""}
        ${t.guest ? row("Guest", t.booked_by ? `invited by ${esc(t.booked_by)}` : "yes") : t.booked_by ? row("Booked by", esc(t.booked_by)) : ""}
        ${row("Payment", payStatus(t))}
        <div id="ciSwing"></div>
        ${t.age && t.age < 16 ? row("Under 16", t.parent_ok ? "Parent permission given" : '<span style="color:var(--warn,#e0a030)">No parent permission recorded</span>') : ""}
        ${owes ? `<p class="note" style="margin-top:12px"><b>${money(due)} to pay.</b> Show them a QR to pay by card on their phone, or take cash.</p>
          <div style="display:grid;gap:8px">${t.pitch_link ? '<button class="btn solid block" id="ciQr">Pay by card: show QR</button>' : ""}<button class="btn block" id="ciCash">Took ${money(due)} cash</button></div>` : ""}
        <div class="form-actions"><button class="btn ${owes ? "" : "solid "}block" id="ciNext">${again ? "Scan the next ticket" : "Done"}</button></div>`, (m) => {
        $("#ciNext", m).onclick = () => { closeModal(); if (again) scanTicket(checkIn); };
        if ($("#ciQr", m)) $("#ciQr", m).onclick = async () => {
          try { const [b] = await q(sb.from("bookings").select("*").eq("id", t.id)); const [ev] = await q(sb.from("events").select("*").eq("id", t.event_id)); guestLinkModal(ev, b); } catch (e) { fail(e); }
        };
        if ($("#ciCash", m)) $("#ciCash", m).onclick = async () => {
          try { $("#ciCash", m).disabled = true; await q(sb.rpc("take_cash", { p_id: t.id })); toast(`${money(due)} cash recorded`); closeModal(); if (onCheckedIn) onCheckedIn({ ...t, paid: true }); if (again) scanTicket(checkIn); else refresh(); }
          catch (e) { $("#ciCash", m).disabled = false; fail(e); }
        };
        if (t.status === "booked") swingAdmit(code, $("#ciSwing", m));
      });
    } catch (e) { fail(e); if (again) setTimeout(() => scanTicket(checkIn), 1200); }
  }
  // Whether the ticket holder opened the app in the 24 hours before the event started.
  function seenOk(t) {
    const warn = (x) => `<span style="color:var(--warn,#e0a030)">${x}</span>`;
    if (!t.seen_at) return warn("No");
    const seen = new Date(t.seen_at), start = t.starts_at ? new Date(t.starts_at) : null;
    const when = seen.toLocaleString("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/London" });
    return start && seen >= new Date(start.getTime() - 864e5) ? `Yes (${when})` : warn(`No, last opened ${when}`);
  }
  // How a booking is paid, in words: kitty, pay and play, paid or still to pay.
  const METHOD_NAME = { card: "card", transfer: "transfer", cash: "cash", credit: "credit", owes: "owes" };
  function payStatus(b) {
    const warn = (t) => `<span style="color:var(--warn,#e0a030)">${t}</span>`;
    if (b.charge === "covered") return "Kitty member, nothing to pay";
    const what = b.charge === "kitty" ? "Kitty £15" : b.charge === "payg" ? `Pay and play ${money(b.amount)}` : money(b.amount);
    if (!(Number(b.amount) > 0)) return "Free";
    if (b.paid) return `${what}, paid${b.method && METHOD_NAME[b.method] ? ` by ${METHOD_NAME[b.method]}` : ""}`;
    return warn(`${what}, ${b.method === "owes" ? "owes" : "not paid yet"}`);
  }
  // A list under the scan button: how many are booked, how many are here, and who's still to come.
  let onCheckedIn = null;
  async function whosIn(box, eventId, also) {
    const load = async () => {
      if (!box.isConnected) { onCheckedIn = null; return; }
      const [bks, gs] = await Promise.all([
        q(sb.from("bookings").select("id,display_name,places,checked_in,paid,amount,method,charge").eq("event_id", eventId).eq("status", "booked").order("display_name")),
        q(sb.from("guests").select("booking_id,full_name")).catch(() => []),
      ]);
      const gn = Object.fromEntries(gs.map((x) => [x.booking_id, x.full_name]));
      const n = (l) => l.reduce((t, b) => t + (b.places || 1), 0);
      const here = bks.filter((b) => b.checked_in), toCome = bks.filter((b) => !b.checked_in);
      const li = (b) => `<li>${esc(gn[b.id] || b.display_name)}${b.places > 1 ? ` (${b.places})` : ""} <span class="muted" style="font-size:14px">· ${payStatus(b)}</span></li>`;
      box.innerHTML = `<details class="card" style="padding:12px 14px;margin:10px 0" ${box.dataset.open ? "open" : ""}><summary><b>Who's in: ${n(here)} here, ${n(toCome)} still to come</b> <span class="muted">(${n(bks)} booked)</span></summary>
        <h3>Still to come (${n(toCome)})</h3><ul>${toCome.map(li).join("") || '<li class="muted">Everyone is here.</li>'}</ul>
        <h3>Here (${n(here)})</h3><ul>${here.map(li).join("") || '<li class="muted">No one yet.</li>'}</ul></details>`;
      $("details", box).ontoggle = (e) => { if (e.target.open) box.dataset.open = "1"; else delete box.dataset.open; };
    };
    onCheckedIn = (t) => { if (also) also(t); load().catch(() => {}); };
    await load().catch((e) => (box.innerHTML = `<p class="muted">${esc(e.message)}</p>`));
  }
  // Opens the camera and reads a ticket's QR code. Uses the phone's own reader where it has one.
  async function scanTicket(onCode) {
    if (!navigator.mediaDevices?.getUserMedia) return toast("This phone can't open the camera here. Type the code instead");
    modal(`<button class="close" aria-label="Close">×</button><h2>Scan a ticket</h2>
      <video id="cam" playsinline muted style="width:100%;border-radius:12px;background:#000;aspect-ratio:1;object-fit:cover"></video>
      <p class="muted">Point the camera at the QR code on their ticket.</p>`);
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false }); }
    catch { closeModal(); return toast("Camera not allowed. Allow camera access, or type the code instead"); }
    const video = $("#cam"); video.srcObject = stream; await video.play().catch(() => {});
    let detect;
    if ("BarcodeDetector" in window) {
      const bd = new BarcodeDetector({ formats: ["qr_code"] });
      detect = async () => (await bd.detect(video))[0]?.rawValue;
    } else {
      if (!window.jsQR) await new Promise((ok, no) => { const s = document.createElement("script"); s.src = "vendor/jsqr.js"; s.onload = ok; s.onerror = no; document.head.appendChild(s); }).catch(() => {});
      const c = document.createElement("canvas"), cx = c.getContext("2d", { willReadFrequently: true });
      detect = async () => {
        if (!window.jsQR || !video.videoWidth) return null;
        c.width = video.videoWidth; c.height = video.videoHeight; cx.drawImage(video, 0, 0);
        return window.jsQR(cx.getImageData(0, 0, c.width, c.height).data, c.width, c.height)?.data;
      };
    }
    const stop = () => stream.getTracks().forEach((t) => t.stop());
    const tick = async () => {
      if ($("#modal").hidden || !$("#cam")) return stop();
      const code = await detect().catch(() => null);
      if (code) { stop(); closeModal(); return onCode(code.trim(), true); }
      setTimeout(tick, 250);
    };
    tick();
  }
  // ---------- SUPERVISOR TOOLS ----------
  // Members chosen to supervise an event: their team, the other supervisors, and scanning at that event only.
  // It disappears at 4am the morning after the event.
  async function supervising(el, alive, pickId) {
    if (!me) return needSignIn(el, "supervise events");
    loading(el);
    await loadMe();
    const door = isDoor();
    // Organisers and admins see every event coming up; members see the events they're supervising.
    const mine = (me?.sup || []).filter((x) => x.events && x.events.kind !== "football");
    let evs = mine.map((x) => x.events);
    if (door) evs = (await q(sb.from("events").select("*").eq("kind", "event").not("day", "is", null).gte("day", dayKey(new Date(Date.now() - 864e5))).order("day").limit(20)))
      .filter((e) => !e.group_id && !e.link);
    evs = evs.filter((e) => e && !e.group_id && !e.link).sort((a, b) => eventStart(a) - eventStart(b));
    if (!alive()) return;
    if (!evs.length) { el.innerHTML = `<div class="empty"><h2>Event Supervisors</h2><p class="muted">${door ? "No events coming up." : "You're not supervising an event at the moment. When the admin puts you in a team, the event shows here, and your access ends the morning after it."}</p>${(me?.sup || []).some((x) => x.events?.kind === "football") || door ? '<button class="btn solid" data-go="supervisors" style="margin-top:16px">Open Football Supervisors</button>' : ""}</div>`; return; }
    const ev = evs.find((e) => e.id === pickId) || evs[0];
    const myRole = mine.find((x) => x.event_id === ev.id || x.events?.id === ev.id)?.role;
    const [list, team] = await Promise.all([q(sb.rpc("event_door_list", { p_event: ev.id })).catch((e) => { throw new Error(/event_door_list/.test(e.message) ? "Ask the admin to run add-tidy-up.sql in Supabase." : e.message); }),
      q(sb.from("event_supervisors").select("event_id,user_id,role,profiles(name)").eq("event_id", ev.id)).catch(() => [])]);
    if (!alive()) return;
    const booked = list.filter((b) => b.status === "booked"), n = (l) => l.reduce((t, b) => t + (b.places || 1), 0);
    const here = booked.filter((b) => b.checked_in), toCome = booked.filter((b) => !b.checked_in);
    const waiting = list.filter((b) => b.status !== "booked");
    const due = (b) => Number(b.amount || 0) - Number(b.credit_used || 0);
    const pay = (b) => b.paid ? `<span class="tag">Paid${b.method ? ` · ${METHOD_NAME[b.method] || b.method}` : ""}${b.cash_by_name ? ` (${esc(b.cash_by_name)})` : ""}</span>` : !(due(b) > 0) ? '<span class="tag">Free</span>' : `<span class="tag warn">Owes ${money(due(b))}</span>`;
    const row = (b) => `<div class="member-row"><label class="check" style="margin:0"><input type="checkbox" data-here="${b.id}" ${b.checked_in ? "checked" : ""}> <b>${esc(b.name)}</b>${b.places > 1 ? ` (${b.places})` : ""}</label>
      <div class="muted" style="font-size:14px">${b.age ? `Age ${b.age} · ` : ""}${esc(b.who)}${b.ticket_type ? ` · ${TYPE_NAME[b.ticket_type]}` : ""}</div>
      <div class="row" style="gap:6px;flex-wrap:wrap;margin-top:4px">${pay(b)}${!b.paid && due(b) > 0 ? `${b.pitch_link ? `<button class="btn small" data-qr="${b.id}">Pay QR</button>` : ""}<button class="btn small" data-cash="${b.id}">Took cash</button>` : ""}</div></div>`;
    el.innerHTML = `<div class="pad" style="padding-top:24px"><h1>Event Supervisors</h1>
      ${evs.length > 1 ? `<label>Event</label><select id="evPick">${evs.map((e) => `<option value="${e.id}" ${e.id === ev.id ? "selected" : ""}>${esc(e.title)} · ${short(parseDay(e.day))}</option>`).join("")}</select>` : ""}
      <div class="card" style="padding:14px;margin:12px 0"><h2 style="margin:0 0 4px">${esc(ev.title)}</h2>
        <p class="muted" style="margin:0 0 8px">${fmtEvent(ev)}${ev.location ? ` · ${esc(ev.location)}` : ""}</p>
        <div class="stats"><div><span>Here now</span><b>${n(here)}</b></div><div><span>Not in yet</span><b>${n(toCome)}</b></div><div><span>Booked</span><b>${n(booked)}</b></div></div>
        ${myRole ? `<p>Your role: <b>${SUP_ROLES[myRole] || "Supervisor"}</b></p>` : ""}
        ${team.length ? `<div class="sup-teams">${[...new Set(team.map((s) => s.role))].map((k) => `<div><small>${SUP_ROLES[k] || "Supervisors"}</small>${team.filter((s) => s.role === k).map((s) => `<b>${esc(s.profiles?.name || "?")}${s.user_id === me.id ? " (you)" : ""}</b>`).join("")}</div>`).join("")}</div>` : ""}
        ${ev.supervisor_blurb && myRole ? `<details class="info"><summary><b>Your tasks</b></summary><p style="white-space:pre-wrap">${escLinks(ev.supervisor_blurb)}</p></details>` : ""}
        <button class="btn solid block" id="esScan" style="margin:10px 0">Scan a ticket's QR code</button>
        <div class="row"><input id="esCode" placeholder="Or type the code, e.g. AA-7K2QX" style="text-transform:uppercase"><button class="btn small" id="esGo">Check in</button></div></div>
      <h3>Not in yet (${n(toCome)})</h3>${toCome.map(row).join("") || '<p class="muted">Everyone is here.</p>'}
      <h3>Here (${n(here)})</h3>${here.map(row).join("") || '<p class="muted">No one yet.</p>'}
      ${waiting.length ? `<details class="info"><summary><b>Waiting for approval or on the waitlist (${waiting.length})</b></summary>${waiting.map((b) => `<div class="muted">${esc(b.name)} · ${b.status === "waitlist" ? "waitlist" : "waiting for approval"}</div>`).join("")}</details>` : ""}
      <h3>Add someone at the door</h3>
      <p class="muted">For anyone who didn't book in the app. They're checked in straight away and pay ${money(ev.price)}${ev.player_places != null && ev.audience_price != null ? ` (audience ${money(ev.audience_price)})` : ""} by card on their own phone, or in cash.</p>
      <div class="grid2"><div style="grid-column:1/-1"><label>Full name</label><input id="dgName"></div>
        <div><label>Age</label><input id="dgAge" type="number" min="1" max="120" inputmode="numeric"></div>
        ${ev.player_places != null ? '<div><label>Ticket</label><select id="dgType"><option value="player">Player</option><option value="audience">Audience</option></select></div>' : "<div></div>"}
        <div style="grid-column:1/-1"><label>Pays by</label><select id="dgMeth"><option value="link">Card: show a QR to pay on their phone</option><option value="cash">Cash</option></select></div></div>
      <div class="form-actions"><button class="btn solid block" id="dgAdd">Add and check in</button></div>
      <p class="muted" style="font-size:14px">Cash goes to the ${ev.fund === "family" ? "Family Events" : "Footballing Events"} fund through this event's accounts, and shows as cash in hand on Weekly accounts until it's banked. The app records who took it.</p>
      ${(me?.sup || []).some((x) => x.events?.kind === "football") || door ? '<button class="btn block" data-go="supervisors" style="margin-top:16px">Open Football Supervisors</button>' : ""}
    </div>`;
    const again = () => supervising(el, alive, ev.id);
    onCheckedIn = () => { if (el.isConnected) again(); };
    if ($("#evPick", el)) $("#evPick", el).onchange = (e) => supervising(el, alive, e.target.value);
    $("#esScan", el).onclick = () => scanTicket(checkIn);
    $("#esGo", el).onclick = () => { const c = $("#esCode", el).value.trim(); if (!c) return toast("Type the ticket code"); $("#esCode", el).value = ""; checkIn(c); };
    el.querySelectorAll("[data-here]").forEach((c) => (c.onchange = async () => {
      try { await q(sb.rpc("set_here", { p_id: c.dataset.here, p_on: c.checked })); toast(c.checked ? "Checked in" : "Unticked"); again(); } catch (e) { c.checked = !c.checked; fail(e); }
    }));
    el.querySelectorAll("[data-cash]").forEach((b) => (b.onclick = async () => {
      const r = list.find((x) => x.id === b.dataset.cash);
      if (b.dataset.sure !== "1") { b.dataset.sure = "1"; b.textContent = `Tap again: took ${money(due(r))}`; return; }
      try { b.disabled = true; await q(sb.rpc("take_cash", { p_id: r.id })); toast(`${money(due(r))} cash recorded`); again(); } catch (e) { b.disabled = false; fail(e); }
    }));
    el.querySelectorAll("[data-qr]").forEach((b) => (b.onclick = async () => {
      try { const [row] = await q(sb.from("bookings").select("*").eq("id", b.dataset.qr)); guestLinkModal(ev, row); } catch (e) { fail(e); }
    }));
    $("#dgAdd", el).onclick = async () => {
      const name = $("#dgName", el).value.trim(), age = Number($("#dgAge", el).value) || null, meth = $("#dgMeth", el).value;
      if (name.length < 2) return toast("Type their full name");
      try {
        $("#dgAdd", el).disabled = true;
        const b = await q(sb.rpc("add_door_guest", { p_event: ev.id, p_name: name, p_age: age, p_type: $("#dgType", el)?.value || "player", p_method: meth }));
        toast(meth === "cash" ? `${name} added, cash recorded` : `${name} added`);
        if (b.pitch_link && !b.paid) guestLinkModal(ev, b);
        again();
      } catch (e) { $("#dgAdd", el).disabled = false; fail(e); }
    };
  }
  // ---------- ORGANISER TOOLS ----------
  async function admin(el, alive, openId, view = "events") {
    if (!isDoor()) { el.innerHTML = '<div class="empty"><h2>Organisers only</h2></div>'; return; }
    if (!isAdmin()) return go("supervising");
    loading(el);
    await loadRace().catch(() => {}); // for the race settings on events
    const [evs, bks, guests, members, fs] = await Promise.all([
      // The newest 40 events, plus weekly ones however long ago they started.
      Promise.all([q(sb.from("events").select("*").order("day", { ascending: false }).limit(40)), q(sb.from("events").select("*").eq("weekly", true))])
        .then(([a, w]) => [...a, ...w.filter((x) => !a.some((y) => y.id === x.id))]),
      q(sb.from("bookings").select("*").neq("status", "cancelled")),
      q(sb.from("guests").select("*, profiles(name)")),
      q(sb.from("profiles").select("*").order("name")),
      q(sb.from("fund_state").select("*").single()),
    ]);
    // Activity for the member search (empty until add-welcome-and-members.sql is run).
    const report = Object.fromEntries((await q(sb.rpc("member_report")).catch(() => [])).map((r) => [r.id, r]));
    // Guests (empty until add-guest-admin.sql is run).
    const greport = isAdmin() ? await q(sb.rpc("guest_report")).catch(() => null) : null;
    // Supervisor applications and teams (null until add-event-supervisors.sql is run).
    const [supApps, supRows] = await Promise.all([q(sb.from("supervisor_applications").select("*").order("created_at")).catch(() => null), q(sb.from("event_supervisors").select("*")).catch(() => null)]);
    if (!alive()) return;
    const g = Object.fromEntries(guests.map((x) => [x.booking_id, x]));
    // events from today on, soonest first, for the who's-in list under the scan button
    const soon = evs.filter((e) => e.day && e.day >= dayKey(today())).sort((a, b) => eventStart(a) - eventStart(b)).slice(0, 10);
    const ROLES = ["member", "organiser", "admin"];
    const evById = Object.fromEntries(evs.map((e) => [e.id, e]));
    const guestRequests = bks.filter((b) => b.status === "pending" && (!b.user_id || evById[b.event_id]?.apply_form));
    // Application details for events with Player and Audience tickets: type, who with, age checks, form answers.
    const appInfo = (b) => {
      const e = evById[b.event_id];
      if (!b.ticket_type && !e?.apply_form) return "";
      const bits = [b.handle ? `handle <b>${esc(b.handle)}</b>` : "", b.ticket_type ? `<b>${TYPE_NAME[b.ticket_type]}</b>` : "", b.linked_to ? `with ${esc(b.linked_to)}` : "", b.adult_name ? `under 16, adult attending: ${esc(b.adult_name)}` : "",
        b.age && b.age < 18 ? `under 18, parents' consent: ${b.parent_ok ? "yes" : "no"}` : ""].filter(Boolean).join(" · ");
      const form = !e?.apply_form ? "" : b.application ? `<details><summary>Application form answers</summary><p style="white-space:pre-wrap;font-size:14px">${esc(b.application)}</p></details>`
        : `<div class="tag warn" style="margin-top:4px">Application form not in yet</div>`;
      return `<div style="margin-top:4px">${bits}</div>${form}${e?.swing_room ? swingInfo(b) : ""}`;
    };
    const pending = isAdmin() ? members.filter((m) => m.approved === false) : [];
    const ids = pending.map((m) => m.id);
    const nameOf = Object.fromEntries(members.map((m) => [m.id, m.name]));
    // Supervisors for one event: the 3 teams of 2, then everyone who applied, with a team to put them in.
    function supAdmin(e) {
      if (!supApps) return '<p class="muted"><b>Run add-event-supervisors.sql in Supabase to choose supervisors here.</b></p>';
      const team = supRows.filter((x) => x.event_id === e.id), apps = supApps.filter((x) => x.event_id === e.id);
      const inTeam = Object.fromEntries(team.map((x) => [x.user_id, x.role]));
      const perRole = "sup_door" in e, roles = supRoles(e), need = supNeeded(e);
      const rolePick = (dflt) => `<select data-team>${roles.map((k) => `<option value="${k}" ${k === dflt ? "selected" : ""}>${SUP_ROLES[k]}</option>`).join("")}</select>`;
      const settings = `<div class="sup-set" data-sup-set="${e.id}">
        <label class="check"><input type="checkbox" data-s="open" ${e.supervisors_open ? "checked" : ""}> Supervisor applications open (shows on the advert and tells members)</label>
        ${perRole ? `<p style="margin:6px 0 2px"><b>Supervisors needed for each role</b></p>
          ${Object.entries(SUP_ROLES).map(([k, v]) => `<div class="sup-count"><span>${v}</span><select data-s="${k}">${[0, 1, 2].map((n) => `<option ${n === supCount(e, k) ? "selected" : ""}>${n}</option>`).join("")}</select></div>`).join("")}
          <label>Blurb and tasks for this event (shown on the advert)</label><textarea data-s="blurb" rows="5" maxlength="3000" placeholder="Leave empty to use the standard call for supervisors">${esc(e.supervisor_blurb || "")}</textarea>`
          : '<p class="muted" style="font-size:14px"><b>Run add-supervisors-any-event.sql in Supabase to set the numbers for each role and your own blurb.</b></p>'}
        <label>Application deadline (optional)</label><input data-s="deadline" type="date" value="${e.supervisor_deadline || ""}">
        <button class="btn small" data-sup-save="${e.id}" style="margin-top:8px">Save supervisor settings</button></div>`;
      const nameRow = (x) => `<span class="sup-name">${esc(nameOf[x.user_id] || "?")} <button class="btn small" data-sup-rm="${e.id}|${x.user_id}">Remove</button></span>`;
      // Anyone already chosen for a role this event no longer needs still shows, so they can be moved or removed.
      const shown = [...new Set([...roles, ...team.map((x) => x.role)])];
      return `<div class="sup-admin"><h3>Supervisors (${team.length} of ${need})</h3>
        ${settings}
        <p class="muted" style="font-size:14px">${e.kind === "football" ? "Supervisors get the Football Supervisors screen for this game until 4am Saturday." : e.weekly ? "Supervisors stay until you remove them." : "Supervisors can scan tickets at this event until 4am the morning after it."}</p>
        <div class="sup-teams">${shown.map((k) => `<div><small>${SUP_ROLES[k] || "Supervisors"} (${team.filter((x) => x.role === k).length}/${supCount(e, k)})</small>${team.filter((x) => x.role === k).map(nameRow).join("") || '<span class="muted">No one yet</span>'}</div>`).join("") || '<p class="muted">No roles set yet.</p>'}</div>
        <h3>Applied (${apps.length})</h3>
        ${apps.map((a) => `<div class="sup-app" data-who="${a.user_id}"><b>${esc(nameOf[a.user_id] || "Member")}</b> <span class="muted" style="font-size:13px">applied ${short(new Date(a.created_at))}</span>
          ${a.prefs?.length ? `<div>Would like: ${a.prefs.map((k) => SUP_ROLES[k]).join(", ")}</div>` : ""}${a.note ? `<div class="muted" style="white-space:pre-line">${esc(a.note)}</div>` : ""}
          ${roles.length ? `<div class="row" style="gap:8px;margin-top:6px">${rolePick(inTeam[a.user_id] || a.prefs?.find((k) => roles.includes(k)))}<button class="btn small solid" data-sup-add="${e.id}">${a.user_id in inTeam ? "Change role" : "Choose"}</button></div>` : ""}
          ${a.user_id in inTeam ? `<span class="tag">Chosen: ${SUP_ROLES[inTeam[a.user_id]] || "supervisor"}</span>` : ""}</div>`).join("") || '<p class="muted">No applications yet.</p>'}
        ${roles.length ? `<details><summary class="muted">Add a member who didn't apply</summary>
          <div class="sup-app"><select data-member>${members.filter((m) => m.approved !== false && !(m.id in inTeam)).map((m) => `<option value="${m.id}">${esc(m.name)}</option>`).join("")}</select>
          <div class="row" style="gap:8px;margin-top:6px">${rolePick(roles[0])}<button class="btn small" data-sup-add="${e.id}">Add</button></div></div></details>` : ""}</div>`;
    }
    const [pcs, apps, alikes] = ids.length ? await Promise.all([q(sb.from("member_postcodes").select("*").in("user_id", ids)), q(sb.from("applications").select("*").in("user_id", ids)),
      // other accounts that look like the same person (empty until add-intro-card-check.sql is run)
      sb.rpc("member_lookalikes", { p_ids: ids }).then((r) => r.data || [], () => [])]) : [[], [], []];
    if (!alive()) return;
    el.innerHTML = `<div class="pad" style="padding-top:24px">
      <h1>${view === "people" ? "Guests and Members" : "Events"}</h1>
      <section ${view === "people" ? "" : "hidden"}>
      ${pending.length ? `<h2>Waiting for approval</h2>
      <p class="muted">New members can't book or post until you approve them. Their full answers are also in your Google Sheet. Anyone who hasn't sent the application within 24 hours of joining is removed automatically.</p>
      ${pending.map((m) => {
        const pc = pcs.find((x) => x.user_id === m.id), ap = apps.find((x) => x.user_id === m.id);
        const far = pc && (pc.miles == null || Number(pc.miles) > HOME_MILES);
        return `<div class="card" style="padding:14px;margin-bottom:10px"><b>${esc(m.name)}</b>
          <div class="muted">${pc ? `${esc(pc.postcode)}${pc.miles != null ? ` · ${pc.miles} miles from BR3` : " · distance not checked"}` : "No postcode given"} · joined ${short(new Date(m.created_at))}</div>
          ${far ? '<span class="tag warn">Outside 5 miles</span>' : ""}
          ${alikes.some((x) => x.user_id === m.id) ? `<div class="note lookalike" style="margin-top:8px"><b>⚠ Looks like another account.</b> Check before approving: someone may be joining twice.
            <ul style="margin:6px 0 0;padding-left:20px">${alikes.filter((x) => x.user_id === m.id).map((x) => `<li><b>${esc(x.other_name || "Unknown")}</b>: ${x.reasons.map(esc).join(", ")}</li>`).join("")}</ul></div>` : ""}
          ${ap ? `<p style="white-space:pre-line;margin:8px 0">${esc(ap.answers || "Application received.")}</p>` : `<p class="muted">No application yet. Removed ${short(new Date(new Date(m.created_at).getTime() + 864e5))} if none arrives.</p>`}
          <div class="row" style="gap:8px"><button class="btn solid small" data-approve="${m.id}">Approve</button><button class="btn small" data-decline="${m.id}" data-name="${esc(m.name)}">Decline</button></div></div>`;
      }).join("")}` : ""}
      </section>
      <section ${view === "events" ? "" : "hidden"}>
      ${guestRequests.length ? `<p class="note"><b>${guestRequests.length} guest booking request${guestRequests.length > 1 ? "s" : ""} waiting.</b> <a href="#people">See Guests and Members</a></p>` : ""}
      <div class="row" style="gap:8px;margin-bottom:6px"><a class="btn small" href="#" id="toAdd">+ Add an event</a><a class="btn small" href="#" id="toList">Events and bookings</a></div>
      <h2 style="margin-top:12px;scroll-margin-top:90px" id="addHead">Add an event</h2>
      <p class="muted">Start blank, or open any past event below and tap <b>Run this again</b> to use it as a template.</p>
      <div id="copyNote"></div>
      <label>Event name</label><input id="t">
      <div class="grid2"><div><label>Date (leave empty if not decided)</label><input id="d" type="date"></div><div><label>Start time</label><input id="tm" type="time" value="19:00"></div></div>
      <label>Where</label><input id="loc">
      <div class="grid2"><div><label>Price per place (£, 0 = free)</label><input id="pr" type="number" min="0" step="0.5" value="0"></div><div><label>Places</label><input id="cap" type="number" min="1" value="30"></div></div>
      <label>Who can book</label><select id="acc">${accessOpts("members")}</select>
      <label>Linked fund (gets the profit, or pays the loss)</label><select id="fund">${fundOpts("events")}</select>
      <label>Details</label><textarea id="det"></textarea>
      <label>Picture (optional)</label><input id="pic" type="file" accept="image/*">
      <label>Link instead of booking here (optional, e.g. the debate's page in Let's Debate)</label><input id="lnk" type="url" placeholder="https://debate.ourhomelands.co.uk/debates/…">
      <label class="check"><input type="checkbox" id="supOn"> Supervisor applications open (shows the call for supervisors on the advert, and tells members)</label>
      <label>Supervisor application deadline</label><input id="supDl" type="date">
      <div class="form-actions"><button class="btn solid block" id="add">Add event</button></div>
      <h2 style="margin-top:28px;scroll-margin-top:90px" id="listHead">Events and bookings</h2>
      <button class="btn block" id="csv">Download all event bookings (opens in Google Sheets or Excel)</button>
      ${[...evs.filter((e) => e.weekly), ...evs.filter((e) => !e.weekly)].map((e) => {
        const list = bks.filter((b) => b.event_id === e.id);
        // Weekly events (like the Quran target) are saved under their first date: show the next one.
        const nx = { ...e }; nextWeekly(nx);
        const when = !e.day ? "Date TBC" : e.weekly ? `Every ${DAYS[parseDay(e.day).getDay()]} · next ${short(parseDay(nx.day))}` : short(parseDay(e.day));
        return `<details class="card adm" data-ev="${e.id}" ${list.some((b) => b.status === "pending") || e.id === openId ? "open" : ""}><summary><b>${esc(e.title)}</b> <span class="muted">${when} · ${e.group_id ? "chat sign-up" : e.player_places != null ? ["player", "audience"].map((t) => `${TYPE_NAME[t].replace("Non-playing a", "A")}s ${list.filter((b) => b.status === "booked" && (b.ticket_type || "player") === t).length}/${t === "player" ? e.player_places : e.audience_places}`).join(", ") : `${list.reduce((t, b) => t + (b.status === "booked" ? b.places : 0), 0)}/${e.capacity}`}</span>${list.some((b) => b.status === "pending") ? ` <span class="tag warn">${list.filter((b) => b.status === "pending").length} to approve</span>` : ""}</summary>
          <div class="scroll"><table><thead><tr><th>Name</th><th>Who</th><th>Places</th><th>Status</th><th>Code</th></tr></thead><tbody>
          ${list.map((b) => `<tr><td>${esc(b.display_name)}</td><td>${g[b.id] ? `Guest, age ${g[b.id].age}${g[b.id].email ? `, ${esc(g[b.id].email)}` : ""}${g[b.id].invited_by ? `, invited by ${esc(g[b.id].profiles?.name || "?")}` : ""}` : "Member"}${appInfo(b)}</td><td>${b.places}</td><td>${b.status === "pending" ? `<b>Waiting for approval</b><br><button class="btn small" data-ok="${b.id}">Approve</button> <button class="btn small danger" data-no="${b.id}">Decline</button>` : b.status}${b.checked_in ? ", in" : ""}${b.paid || b.status === "pending" ? "" : ", unpaid"}${b.age < 16 && b.age ? `<br>Under 16, parent permission: ${b.parent_ok ? "yes" : "no"}` : ""}</td><td class="mono">${b.code}</td></tr>`).join("") || '<tr><td colspan="5" class="muted">No bookings yet.</td></tr>'}
          </tbody></table></div>
          ${e.kind === "event" ? `<div class="grid2" data-edit="${e.id}"><div style="grid-column:1/-1"><label>Event name</label><input data-f="title" value="${esc(e.title)}"></div>
            <div><label>${e.weekly ? "First date (repeats every week)" : "Date"}</label><input data-f="day" type="date" value="${e.day || ""}"></div><div><label>Start time</label><input data-f="time" type="time" value="${hhmm(e.time)}"></div>
            <div><label>Price (£)</label><input data-f="price" type="number" min="0" step="0.5" value="${Number(e.price)}"></div><div><label>Places</label><input data-f="capacity" type="number" min="1" value="${e.capacity}"></div>
            <div style="grid-column:1/-1"><label>Where</label><input data-f="location" value="${esc(e.location || "")}"></div>
            <div style="grid-column:1/-1"><label>Who can book</label><select data-f="access">${accessOpts(e.access)}</select></div>
            ${"race_mode" in e ? `<div style="grid-column:1/-1"><label>Race engine (photo check-ins, live map; only for people booked on it)</label><select data-f="race_mode"><option value="">Not a race</option>${Object.entries(window.RACE?.MODES || {}).map(([k, v]) => `<option value="${k}" ${e.race_mode === k ? "selected" : ""}>${v.icon} ${v.name}</option>`).join("")}</select>
              ${e.race_mode ? `<a class="btn small" href="#race:${e.id}" style="margin-top:8px">Open the race (settings are on its Admin tab)</a>` : ""}</div>` : ""}
            <div style="grid-column:1/-1"><label>Linked fund (gets the profit, or pays the loss)</label><select data-f="fund" ${e.accounts_posted ? "disabled" : ""}>${fundOpts(e.fund || "events")}</select></div>
            ${"fund_cover" in e ? `<div style="grid-column:1/-1"><label>Footballers' price: £ drawn from the Footballing Events fund off their own player ticket (e.g. 5 turns £6 into £1; 0 = none)</label><input data-f="fund_cover" type="number" min="0" step="0.5" value="${Number(e.fund_cover || 0)}">
              <p class="muted" style="font-size:14px;margin-top:4px">Only footballing members who have paid for and turned up to a football game in the app get it, and only while the event is linked to the Footballing Events fund.</p></div>` : ""}
            <div style="grid-column:1/-1"><label>Details</label><textarea data-f="details" rows="6">${esc(e.details || "")}</textarea></div>
            ${"how_it_works" in e ? `<div style="grid-column:1/-1"><label>How it works (shown under Learn more on the Events tab)</label><textarea data-f="how_it_works" rows="5">${esc(e.how_it_works || "")}</textarea></div>` : ""}
            ${"apply_form" in e ? `<div style="grid-column:1/-1"><label>Application form link (Jotform; when set, non-members apply and wait for approval)</label><input data-f="apply_form" type="url" value="${esc(e.apply_form || "")}" placeholder="https://form.jotform.com/…"></div>
            <div><label>Player places (empty = one kind of ticket)</label><input data-f="player_places" type="number" min="1" value="${e.player_places ?? ""}"></div><div><label>Audience places</label><input data-f="audience_places" type="number" min="0" value="${e.audience_places ?? ""}"></div>
            <div><label>Audience price (£)</label><input data-f="audience_price" type="number" min="0" step="0.5" value="${e.audience_price ?? ""}"></div><div></div>` : ""}
            ${"vet_questions" in e ? vetFields(e) : ""}
            ${"pre_info" in e ? `<div style="grid-column:1/-1"><label>Before the day (shown on the event and on tickets)</label><textarea data-f="pre_info" rows="4">${esc(e.pre_info || "")}</textarea></div>
            <div style="grid-column:1/-1"><label>Instructions video link (YouTube)</label><input data-f="video_url" type="url" value="${esc(e.video_url || "")}" placeholder="https://www.youtube.com/watch?v=…"></div>` : ""}
            <div style="grid-column:1/-1"><label>Link instead of booking here (optional)</label><input data-f="link" type="url" value="${esc(e.link || "")}" placeholder="https://debate.ourhomelands.co.uk/debates/…"></div>
            <div style="grid-column:1/-1"><label>Picture</label>${e.image ? `<img class="event-pic" src="${esc(e.image)}" alt="">` : ""}<input data-pic="${e.id}" type="file" accept="image/*">${e.image ? `<button class="btn small" data-nopic="${e.id}" style="margin-top:8px">Remove picture</button>` : ""}</div>
            </div>
            <div class="row" style="margin:12px 0"><button class="btn small" data-upd="${e.id}">Save changes</button><button class="btn small" data-poster="${e.id}">QR code poster</button>${canCopy(e) ? `<button class="btn small" data-again="${e.id}">Run this again</button>` : ""}</div>` : ""}
          ${supAdmin(e)}
          <button class="btn small danger" data-del="${e.id}">Remove event</button></details>`;
      }).join("")}
      </section>
      <section ${view === "people" ? "" : "hidden"}>
      ${isAdmin() ? `<h2 style="margin-top:28px" id="guestsHead">Guests</h2>
      <p class="muted">People who aren't members: they booked an event open to guests, or joined in the Quran chat from its link. Each phone counts as one guest. Only you see this.</p>
      ${guestRequests.length ? `<h3>Booking requests and applications waiting for approval</h3>${guestRequests.map((b) => { const gu = g[b.id], e = evById[b.event_id];
        return `<div class="card" style="padding:14px;margin-bottom:10px"><b>${esc(gu?.full_name || b.display_name)}</b> <span class="muted">${gu ? `age ${gu.age}${gu.email ? `, ${esc(gu.email)}` : ""}` : `member${b.age ? `, age ${b.age}` : ""}`}</span>
          <div class="muted">${esc(e?.title || "Event")} · ${e?.day ? short(parseDay(e.day)) : "Date TBC"} · ${b.places} place${b.places > 1 ? "s" : ""}${b.age && b.age < 16 && !b.ticket_type ? ` · under 16, parent permission: ${b.parent_ok ? "yes" : "no"}` : ""}</div>${appInfo(b)}
          <div class="row" style="gap:8px;margin-top:8px"><button class="btn solid small" data-ok="${b.id}">Approve</button><button class="btn small danger" data-no="${b.id}">Decline</button></div></div>`; }).join("")}` : ""}
      ${greport ? `<div class="member-search">
        <input id="gQ" type="search" placeholder="Search guests by name or email">
        <div class="chips" id="gWho">${[["all", "All"], ["booked", "Booked an event"], ["chat", "In the chat"], ["strikes", "Strikes"], ["blocked", "Blocked"]].map(([k, v], i) => `<button data-gwho="${k}" class="${i ? "" : "on"}">${v}</button>`).join("")}</div>
        <div><label>Sort by</label><select id="gSort"><option value="active">Most active</option><option value="quiet">Least active</option><option value="recent">Last active</option><option value="name">Name</option></select></div>
        <p class="muted" style="font-size:14px">Activity over the last 90 days: 3 per booking, 3 per post, 2 per comment. Guests' booking details are deleted 7 days after the event; their names in the chat stay until you delete them.</p>
        <p id="gCount" class="muted"></p></div>
      <div id="gList"></div>` : '<p class="muted"><b>Run add-guest-admin.sql in Supabase to see guests here.</b></p>'}` : ""}
      <h2 style="margin-top:28px">Members</h2>
      <p class="muted">Family members pay by transfer and never by card. Tick Kitty for anyone who has already paid £15 for the current kitty. Football means a footballing member (football chats, socials and footballers' discounts): it ticks itself after their first paid game that they turn up to, and you can untick it. Anyone approved can book football.${isAdmin() ? " Only you, as admin, can change roles." : ""}</p>
      <div class="member-search">
        <input id="mQ" type="search" placeholder="Search members by name">
        <div class="chips" id="mWho">${[["all", "All"], ["football", "Football"], ["events", "Not footballers"], ["member", "Members"], ["organiser", "Organisers"], ["admin", "Admin"], ["family", "Family"], ["strikes", "Strikes"], ["notagreed", "Not agreed"]].map(([k, v], i) => `<button data-who="${k}" class="${i ? "" : "on"}">${v}</button>`).join("")}</div>
        <div class="grid2"><div><label>Not active for</label><select id="mIdle"><option value="0">Any time</option>${[1, 2, 3, 4, 5, 6, 12].map((n) => `<option value="${n}">${n}+ month${n > 1 ? "s" : ""}</option>`).join("")}</select></div>
          <div><label>Sort by</label><select id="mSort"><option value="name">Name</option><option value="seen">Last in the app</option><option value="football">Last football</option><option value="active">Most active</option><option value="quiet">Least active</option></select></div></div>
        <p class="muted" style="font-size:14px">Activity counts everything in the app over the last 90 days: days they opened it, bookings, posts, comments, reactions and poll votes.${Object.keys(report).length ? "" : " <b>Run add-welcome-and-members.sql in Supabase to see activity.</b>"}</p>
        <p id="mCount" class="muted"></p></div>
      <div id="mList"></div>
      </section>
    </div>`;
    el.querySelectorAll("[data-approve]").forEach((b) => (b.onclick = async () => {
      try { await q(sb.rpc("approve_member", { p_id: b.dataset.approve })); toast("Approved"); refresh(); } catch (e) { fail(e); }
    }));
    el.querySelectorAll("[data-decline]").forEach((b) => (b.onclick = async () => {
      if (!confirm(`Decline ${b.dataset.name}? Their account will be removed.`)) return;
      try { await q(sb.rpc("decline_member", { p_id: b.dataset.decline })); toast("Declined and removed"); refresh(); } catch (e) { fail(e); }
    }));
    $("#toAdd", el).onclick = (e) => { e.preventDefault(); $("#addHead", el).scrollIntoView({ behavior: "smooth" }); };
    $("#toList", el).onclick = (e) => { e.preventDefault(); $("#listHead", el).scrollIntoView({ behavior: "smooth" }); };
    // "Run this again": fill Add an event from an earlier event. Everything carries over except the date and venue,
    // including the settings that only show when editing (picture, application form, ticket types, before the day, supervisors).
    let copyFrom = null;
    const COPY_KEEP = ["image", "apply_form", "vet_questions", "swing_room", "player_places", "audience_places", "audience_price", "pre_info", "how_it_works", "video_url", "fund_cover", "supervisor_blurb", "sup_door", "sup_crowd", "sup_run",
      "race_mode", "race_home_name", "race_home_lat", "race_home_lng", "race_area_miles", "race_radius_m", "race_speed_cap", "race_finish_name", "race_finish_lat", "race_finish_lng"];
    function startCopy(id) {
      const src = evs.find((x) => x.id === id);
      if (!src) return;
      copyFrom = src;
      $("#t", el).value = src.title; $("#tm", el).value = hhmm(src.time); $("#d", el).value = ""; $("#loc", el).value = "";
      $("#pr", el).value = Number(src.price); $("#cap", el).value = src.capacity; $("#acc", el).value = src.access; $("#fund", el).value = src.fund || "events";
      $("#det", el).value = src.details || ""; $("#lnk", el).value = ""; $("#supOn", el).checked = !!src.supervisors_open; $("#supDl", el).value = "";
      const extra = [src.image && "picture", src.apply_form && "application form", src.player_places != null && "player and audience tickets", src.pre_info && "before-the-day info",
        src.video_url && "video", Number(src.fund_cover) > 0 && "footballers' discount", (src.supervisor_blurb || "sup_door" in src) && "supervisor settings", src.race_mode && "race settings"].filter(Boolean);
      $("#copyNote", el).innerHTML = `<p class="note"><b>Copied from ${esc(src.title)}${src.day ? ` (${short(parseDay(src.day))})` : ""}.</b> Add the new date and where it is, and check the price and places.${extra.length ? ` Its ${extra.join(", ")} come${extra.length > 1 ? "" : "s"} across too, and you can change them under Events and bookings once it's added.` : ""}
        <button class="btn small" id="copyCancel" style="margin-top:8px">Start blank instead</button></p>`;
      $("#copyCancel", el).onclick = () => { copyFrom = null; $("#copyNote", el).innerHTML = ""; ["#t", "#loc", "#det", "#lnk", "#d", "#supDl"].forEach((k) => ($(k, el).value = "")); $("#pr", el).value = 0; $("#cap", el).value = 30; $("#supOn", el).checked = false; };
      $("#addHead", el).scrollIntoView({ behavior: "smooth" });
    }
    el.querySelectorAll("[data-again]").forEach((b) => (b.onclick = () => startCopy(b.dataset.again)));
    if (String(openId || "").startsWith("copy~")) { history.replaceState(null, "", location.pathname + "#admin"); setTimeout(() => startCopy(openId.slice(5)), 0); }
    $("#add", el).onclick = async () => {
      const ev = { kind: "event", title: $("#t", el).value.trim(), day: $("#d", el).value, time: $("#tm", el).value, location: $("#loc", el).value.trim(),
        price: Number($("#pr", el).value) || 0, capacity: Number($("#cap", el).value) || 1, access: $("#acc", el).value, fund: $("#fund", el).value, details: $("#det", el).value.trim(),
        link: $("#lnk", el).value.trim() || null };
      if ($("#supOn", el).checked) ev.supervisors_open = true;
      if ($("#supDl", el).value) ev.supervisor_deadline = $("#supDl", el).value;
      if (!ev.title || !ev.time) return toast("Fill in at least the name and start time");
      if (ev.link && !/^https?:\/\//.test(ev.link)) return toast("The link should start with https://");
      if (!ev.day) ev.day = null; // date to be confirmed
      if (copyFrom) COPY_KEEP.forEach((k) => { if (k in copyFrom && copyFrom[k] != null) ev[k] = copyFrom[k]; });
      const file = $("#pic", el).files[0];
      if (file) ev.image = await picture(file);
      try { await q(sb.from("events").insert(ev)); toast("Event added"); copyFrom = null; refresh(); } catch (e) { fail(e); }
    };
    $("#csv", el).onclick = () => {
      const evMap = Object.fromEntries(evs.map((e) => [e.id, e])), who = Object.fromEntries(members.map((x) => [x.id, x.name]));
      const head = ["Event", "Date", "Time", "Name", "Age", "Male/Female", "Places", "Member or guest", "Guest email", "Invited or booked by", "Status", "Paid", "Amount £", "Checked in", "Under 16 parent permission", "Ticket code", "Booked on"];
      const rows = bks.filter((b) => evMap[b.event_id]?.kind === "event")
        .sort((a, b) => (evMap[a.event_id].day || "9").localeCompare(evMap[b.event_id].day || "9") || evMap[a.event_id].title.localeCompare(evMap[b.event_id].title) || a.display_name.localeCompare(b.display_name))
        .map((b) => { const e = evMap[b.event_id], gu = g[b.id];
          return [e.title, e.day || "TBC", hhmm(e.time), b.display_name, b.age ?? gu?.age ?? "", b.gender || "", b.places, gu ? "Guest" : "Member", gu?.email || "",
            gu ? gu.profiles?.name || "" : b.booked_by ? who[b.booked_by] || "" : "", b.status, b.paid ? "Yes" : "No", Number(b.amount || 0).toFixed(2), b.checked_in ? "Yes" : "No",
            b.age && b.age < 16 ? (b.parent_ok ? "Yes" : "No") : "", b.code, (b.created_at || "").slice(0, 10)]; });
      const cell = (v) => { const t = String(v ?? ""); return /[",\n\r]/.test(t) || /^[=+\-@]/.test(t) ? `"${(/^[=+\-@]/.test(t) ? "'" : "") + t.replace(/"/g, '""')}"` : t; };
      const csv = "\ufeff" + [head, ...rows].map((r) => r.map(cell).join(",")).join("\r\n");
      const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
      a.download = `event-bookings-${dayKey(new Date())}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      if (!rows.length) toast("No event bookings yet, the file only has headings");
    };
    const decide = (id, ok) => q(sb.rpc("decide_booking", { p_id: id, p_ok: ok })).then((v) => {
      toast(ok ? (v === "waitlist" ? "Approved, but it's full so they're on the waitlist" : "Approved") : "Declined"); refresh();
    }).catch(fail);
    el.querySelectorAll("[data-ok]").forEach((b) => (b.onclick = () => {
      const bk = bks.find((x) => x.id === b.dataset.ok);
      if (evById[bk?.event_id]?.apply_form && !bk.application && !confirm("Their application form isn't in yet. Approve anyway?")) return;
      if (evById[bk?.event_id]?.swing_room && !bk.swing_found && !confirm("Their SwingVote ID isn't confirmed, so the door scan can't put them in the room. Approve anyway?")) return;
      decide(b.dataset.ok, true);
    }));
    el.querySelectorAll("[data-no]").forEach((b) => (b.onclick = () => confirm("Decline this booking?") && decide(b.dataset.no, false)));
    el.querySelectorAll("[data-swcheck]").forEach((b) => (b.onclick = async () => {
      const typed = b.dataset.typed ? prompt("Their SwingVote ID (like SV-4821)", b.dataset.typed === "-" ? "" : b.dataset.typed) : null;
      if (b.dataset.typed && !typed) return;
      b.disabled = true;
      try { const r = await swingCall({ action: "check", booking: b.dataset.swcheck, id: typed || undefined }); toast(r.found ? `SwingVote: ${r.name}` : `${r.code || "That ID"} isn't on SwingVote`); refresh(); }
      catch (e) { b.disabled = false; fail(e); }
    }));
    el.querySelectorAll("[data-poster]").forEach((b) => (b.onclick = () => posterModal(evs.find((x) => x.id === b.dataset.poster))));
    // Opened from an event's "Edit this event" button: scroll to it, open at the top of the box.
    const opened = openId && el.querySelector(`details[data-ev="${openId}"]`);
    if (opened) setTimeout(() => opened.scrollIntoView({ block: "start" }), 50);
    el.querySelectorAll("[data-upd]").forEach((b) => (b.onclick = async () => {
      const box = $(`[data-edit="${b.dataset.upd}"]`, el), f = (k) => $(`[data-f="${k}"]`, box).value;
      if (!f("title").trim()) return toast("Give the event a name");
      const upd = { title: f("title").trim(), location: f("location").trim(), details: f("details").trim(), day: f("day") || null, time: f("time"), price: Number(f("price")) || 0, capacity: Number(f("capacity")) || 1, access: f("access"), link: f("link").trim() || null };
      if (!$('[data-f="fund"]', box).disabled) upd.fund = f("fund");
      if ($('[data-f="race_mode"]', box)) upd.race_mode = f("race_mode") || null;
      if ($('[data-f="how_it_works"]', box)) upd.how_it_works = f("how_it_works").trim() || null;
      if ($('[data-f="fund_cover"]', box)) {
        upd.fund_cover = Math.max(0, Number(f("fund_cover")) || 0);
        if (upd.fund_cover > upd.price) return toast("The footballers' discount can't be more than the price");
        if (upd.fund_cover && (upd.fund || "events") !== "events" && !$('[data-f="fund"]', box).disabled) return toast("Link the event to the Footballing Events fund to give footballers a discount");
      }
      if ($('[data-f="apply_form"]', box)) {
        const num = (k) => (f(k) === "" ? null : Number(f(k)));
        Object.assign(upd, { apply_form: f("apply_form").trim() || null, player_places: num("player_places"), audience_places: num("audience_places"), audience_price: num("audience_price") });
        if (upd.apply_form && !/^https:\/\//.test(upd.apply_form)) return toast("The application form link should start with https://");
        if (upd.player_places != null) upd.capacity = upd.player_places + (upd.audience_places || 0);
      }
      if ($('[data-f="swing_room"]', box)) {
        const qs = [0, 1, 2, 3, 4].map((i) => f(`vet${i}`).trim());
        upd.vet_questions = qs.some(Boolean) ? qs : null;
        upd.swing_room = f("swing_room").trim().toUpperCase() || null;
        if (upd.swing_room && !/^[A-Z0-9-]{3,30}$/.test(upd.swing_room)) return toast("The SwingVote room code is letters, numbers and dashes, like BIGDEBATE-12DEC");
      }
      if ($('[data-f="pre_info"]', box)) {
        Object.assign(upd, { pre_info: f("pre_info").trim() || null, video_url: f("video_url").trim() || null });
        if (upd.video_url && !/^https:\/\//.test(upd.video_url)) return toast("The video link should start with https://");
      }
      if (upd.link && !/^https?:\/\//.test(upd.link)) return toast("The link should start with https://");
      const file = $(`[data-pic="${b.dataset.upd}"]`, box).files[0];
      if (file) upd.image = await picture(file);
      try { await q(sb.from("events").update(upd).eq("id", b.dataset.upd)); toast(upd.day ? "Saved" : "Saved, date still to be confirmed"); refresh(); } catch (e) { fail(e); }
    }));
    el.querySelectorAll("[data-sup-add]").forEach((b) => (b.onclick = async () => {
      const box = b.closest(".sup-app"), who = box.dataset.who || $("[data-member]", box)?.value;
      if (!who) return toast("Choose a member");
      try { await q(sb.rpc("assign_supervisor", { p_event: b.dataset.supAdd, p_user: who, p_role: $("[data-team]", box).value })); toast(`${nameOf[who] || "They"} added`); refresh(); } catch (e) { fail(e); }
    }));
    // Supervisor settings: open or closed, how many for each role (0 to 2), the blurb and the deadline.
    el.querySelectorAll("[data-sup-save]").forEach((b) => (b.onclick = async () => {
      const box = b.closest("[data-sup-set]"), v = (k) => $(`[data-s="${k}"]`, box);
      const upd = { supervisors_open: v("open").checked, supervisor_deadline: v("deadline").value || null };
      if (v("door")) Object.assign(upd, { sup_door: Number(v("door").value), sup_crowd: Number(v("crowd").value), sup_run: Number(v("run").value), supervisor_blurb: v("blurb").value.trim() || null });
      if (upd.supervisors_open && v("door") && !(upd.sup_door + upd.sup_crowd + upd.sup_run)) return toast("Set at least one supervisor for a role, or untick applications open");
      try { await q(sb.from("events").update(upd).eq("id", b.dataset.supSave)); toast(upd.supervisors_open ? "Saved. Applications are open" : "Saved"); refresh(); } catch (e) { fail(e); }
    }));
    el.querySelectorAll("[data-sup-rm]").forEach((b) => (b.onclick = async () => {
      const [ev, who] = b.dataset.supRm.split("|");
      try { await q(sb.from("event_supervisors").delete().eq("event_id", ev).eq("user_id", who)); toast("Removed from the team"); refresh(); } catch (e) { fail(e); }
    }));
    el.querySelectorAll("[data-nopic]").forEach((b) => (b.onclick = async () => {
      try { await q(sb.from("events").update({ image: null }).eq("id", b.dataset.nopic)); toast("Picture removed"); refresh(); } catch (e) { fail(e); }
    }));
    el.querySelectorAll("[data-del]").forEach((b) => (b.onclick = async () => {
      if (b.dataset.sure !== "1") { b.dataset.sure = "1"; b.textContent = "Tap again to remove it and its bookings"; return; }
      try { await q(sb.from("events").delete().eq("id", b.dataset.del)); toast("Event removed"); refresh(); } catch (e) { fail(e); }
    }));
    // ----- member search -----
    const ACT = (n) => (n >= 40 ? "Very active" : n >= 10 ? "Active" : n > 0 ? "Quiet" : "Inactive");
    const dayOf = (v) => (v ? parseDay(String(v).slice(0, 10)) : null);
    const lastActive = (m) => dayOf(report[m.id]?.last_active) || new Date(m.created_at);
    function memberFacts(m) {
      const r = report[m.id];
      if (!r) return m.approved === false ? ' <span class="tag warn">Waiting for approval</span>' : "";
      const seen = dayOf(r.last_seen), fb = dayOf(r.last_football);
      return ` ${r.strikes ? `<span class="tag warn">${r.strikes} strike${r.strikes > 1 ? "s" : ""}</span>` : ""}${m.approved === false ? ' <span class="tag warn">Waiting for approval</span>' : ""}
        <div class="muted member-facts">Last in the app: ${seen ? short(seen) + " " + seen.getFullYear() : "not yet recorded"} · Last football: ${fb ? short(fb) + " " + fb.getFullYear() : "none"} · Joined ${short(new Date(m.created_at))} ${new Date(m.created_at).getFullYear()}<br>
          Activity: <b>${ACT(r.score)}</b> (${r.score}) · ${r.days_90} day${r.days_90 === 1 ? "" : "s"} in the app, ${r.bookings_90} booking${r.bookings_90 === 1 ? "" : "s"}, ${r.posts_90} post${r.posts_90 === 1 ? "" : "s"}, ${r.comments_90} comment${r.comments_90 === 1 ? "" : "s"}, ${r.reactions_90} reaction${r.reactions_90 === 1 ? "" : "s"} or vote${r.reactions_90 === 1 ? "" : "s"}<br>
          ${r.agreed_at ? `Agreed to the welcome ${short(new Date(r.agreed_at))}` : "Hasn't agreed to the welcome yet"}${Number(r.credit) ? ` · ${money(r.credit)} credit` : ""}</div>
        <div class="row strikes" style="gap:8px;margin:6px 0"><span>Strikes (only you see these): <b>${r.strikes}</b></span><button class="btn small" data-strike="${m.id}" data-n="${r.strikes + 1}">+ Strike</button>${r.strikes ? `<button class="btn small" data-strike="${m.id}" data-n="${r.strikes - 1}">− Take one off</button>` : ""}</div>
        ${r.strike_note ? `<div class="muted" style="font-size:14px;white-space:pre-line">Note: ${esc(r.strike_note)}</div>` : ""}`;
    }
    let mWho = "all";
    function showMembers() {
      const text = $("#mQ", el).value.trim().toLowerCase(), idle = Number($("#mIdle", el).value), sort = $("#mSort", el).value;
      const cutoff = new Date(); cutoff.setMonth(cutoff.getMonth() - idle);
      const WHO = { all: () => true, football: (m) => m.football !== false || m.family, events: (m) => m.football === false && !m.family, member: (m) => m.role === "member", organiser: (m) => m.role === "organiser", admin: (m) => m.role === "admin",
        family: (m) => m.family, strikes: (m) => (report[m.id]?.strikes || 0) > 0, notagreed: (m) => !m.agreed_at };
      const t = (d) => (d ? d.getTime() : 0), sc = (m) => report[m.id]?.score || 0;
      const list = members.filter((m) => (!text || m.name.toLowerCase().includes(text)) && WHO[mWho](m) && (!idle || lastActive(m) < cutoff))
        .sort({ name: (a, b) => a.name.localeCompare(b.name), seen: (a, b) => t(dayOf(report[b.id]?.last_seen)) - t(dayOf(report[a.id]?.last_seen)),
          football: (a, b) => t(dayOf(report[b.id]?.last_football)) - t(dayOf(report[a.id]?.last_football)), active: (a, b) => sc(b) - sc(a), quiet: (a, b) => sc(a) - sc(b) || t(lastActive(a)) - t(lastActive(b)) }[sort]);
      $("#mCount", el).textContent = `${list.length} of ${members.length} member${members.length === 1 ? "" : "s"}`;
      const box = $("#mList", el);
      box.innerHTML = list.map((m) => `<div class="member-row" data-mid="${m.id}"><b>${esc(m.name)}</b>${memberFacts(m)}
        <div class="row" style="flex-wrap:wrap;gap:8px">
          <select data-f="role" ${isAdmin() ? "" : "disabled"}>${ROLES.map((r) => `<option ${m.role === r ? "selected" : ""}>${r}</option>`).join("")}</select>
          <label class="check"><input type="checkbox" data-f="family" ${m.family ? "checked" : ""}> Family</label>
          <label class="check"><input type="checkbox" data-f="football" ${m.football !== false || m.family ? "checked" : ""}> Football</label>
          <label class="check"><input type="checkbox" data-f="kitty" ${m.kitty_session === fs.session_no ? "checked" : ""}> Kitty ${fs.session_no}</label>
          <label class="check">Credit £<input data-f="credit" type="number" step="1" min="0" value="${Number(m.credit)}" style="width:70px"></label>
          <button class="btn small" data-save="${m.id}">Save</button>${isAdmin() && m.id !== me.id && m.role !== "admin" ? `<button class="btn small danger" data-rm="${m.id}">Remove member</button>` : ""}</div></div>`).join("") || '<p class="muted">No members match.</p>';
      box.querySelectorAll("[data-save]").forEach((b) => (b.onclick = async () => {
        const row = b.closest("[data-mid]"), f = (k) => $(`[data-f="${k}"]`, row);
        try {
          await q(sb.rpc("update_member", { p_id: b.dataset.save, p_role: isAdmin() ? f("role").value : null, p_family: f("family").checked, p_credit: Number(f("credit").value) || 0 }));
          const m = members.find((x) => x.id === b.dataset.save);
          if (f("football").checked !== (m.football !== false)) await q(sb.rpc("set_member_football", { p_id: m.id, p_on: f("football").checked }));
          if (f("kitty").checked !== (m.kitty_session === fs.session_no)) await q(sb.rpc("set_kitty", { p_id: m.id, p_on: f("kitty").checked }));
          if (b.dataset.save === me.id) await loadMe();
          toast("Saved");
        } catch (e) { fail(e); }
      }));
      box.querySelectorAll("[data-rm]").forEach((b) => (b.onclick = async () => {
        const m = members.find((x) => x.id === b.dataset.rm);
        if (!confirm(`Remove ${m.name} from the app? Their account is deleted and they can't sign in again. Past bookings stay in the history.${Number(m.credit) ? `\n\nTheir ${money(m.credit)} credit moves to the Unclaimed credit fund on the Funds page. They can claim it for 12 months, then it goes to charity on their behalf.` : ""}`)) return;
        try { await q(sb.rpc("remove_member", { p_id: m.id })); toast(`${m.name} removed`); refresh(); } catch (e) { fail(e); }
      }));
      box.querySelectorAll("[data-strike]").forEach((b) => (b.onclick = async () => {
        const m = members.find((x) => x.id === b.dataset.strike), n = Number(b.dataset.n), r = report[m.id];
        let note = r.strike_note;
        if (n > r.strikes) {
          const why = prompt(`Strike ${n} for ${m.name}. What happened? (Only you see this.)`, "");
          if (why === null) return;
          note = [r.strike_note, `${short(new Date())} ${new Date().getFullYear()}: strike ${n}${why.trim() ? ` – ${why.trim()}` : ""}`].filter(Boolean).join("\n");
          if (n >= 2) toast("That's the second strike: under the two strike rule you can remove them");
        } else {
          if (!confirm(`Take a strike off ${m.name}? They'll have ${n}.`)) return;
          note = [r.strike_note, `${short(new Date())} ${new Date().getFullYear()}: strike taken off, now ${n}`].filter(Boolean).join("\n");
        }
        try { await q(sb.rpc("set_strikes", { p_id: m.id, p_strikes: n, p_note: note })); r.strikes = n; r.strike_note = note; showMembers(); } catch (e) { fail(e); }
      }));
    }
    $("#mQ", el).oninput = showMembers;
    $("#mIdle", el).onchange = showMembers;
    $("#mSort", el).onchange = showMembers;
    el.querySelectorAll("[data-who]").forEach((b) => (b.onclick = () => { mWho = b.dataset.who; el.querySelectorAll("[data-who]").forEach((x) => x.classList.toggle("on", x === b)); showMembers(); }));
    showMembers();
    // ----- guests -----
    let gWho = "all";
    const gStatus = { booked: "booked", waitlist: "waitlist", pending: "waiting for approval", declined: "declined", cancelled: "cancelled" };
    function showGuests() {
      const box = $("#gList", el); if (!box || !greport) return;
      const text = $("#gQ", el).value.trim().toLowerCase(), sort = $("#gSort", el).value;
      const WHO = { all: () => true, booked: (x) => x.bookings.length > 0, chat: (x) => x.posts_90 + x.comments_90 > 0, strikes: (x) => x.strikes > 0, blocked: (x) => !!x.blocked_at };
      const t = (v) => (v ? new Date(v).getTime() : 0);
      const list = greport.filter((x) => (!text || `${x.name} ${x.email || ""}`.toLowerCase().includes(text)) && WHO[gWho](x))
        .sort({ active: (a, b) => b.score - a.score || t(b.last_active) - t(a.last_active), quiet: (a, b) => a.score - b.score || t(a.last_active) - t(b.last_active),
          recent: (a, b) => t(b.last_active) - t(a.last_active), name: (a, b) => a.name.localeCompare(b.name) }[sort]);
      $("#gCount", el).textContent = `${list.length} of ${greport.length} guest${greport.length === 1 ? "" : "s"}`;
      box.innerHTML = list.map((x, i) => `<div class="member-row" data-gi="${greport.indexOf(x)}"><b>${esc(x.name)}</b> <span class="tag">Guest</span>${x.blocked_at ? ' <span class="tag warn">Blocked</span>' : ""}${x.strikes ? ` <span class="tag warn">${x.strikes} strike${x.strikes > 1 ? "s" : ""}</span>` : ""}
        <div class="muted member-facts">${x.email ? `${esc(x.email)} · ` : ""}First seen ${x.first_seen ? short(new Date(x.first_seen)) + " " + new Date(x.first_seen).getFullYear() : "–"} · Last active ${x.last_active ? short(new Date(x.last_active)) + " " + new Date(x.last_active).getFullYear() : "–"}<br>
          Activity: <b>${ACT(x.score)}</b> (${x.score}) · ${x.bookings_90} booking${x.bookings_90 === 1 ? "" : "s"}, ${x.posts_90} post${x.posts_90 === 1 ? "" : "s"}, ${x.comments_90} comment${x.comments_90 === 1 ? "" : "s"}</div>
        ${x.bookings.length ? `<div class="muted" style="font-size:14px">Booked: ${x.bookings.map((b) => `${esc(b.title)} ${b.day ? short(parseDay(b.day)) : "(TBC)"}, ${b.places} place${b.places > 1 ? "s" : ""}, ${gStatus[b.status] || b.status}${b.checked_in ? ", came" : ""}${Number(b.amount) > 0 ? `, ${b.paid ? "paid" : "unpaid"} ${money(b.amount)}` : ""}`).join("; ")}</div>` : ""}
        <div class="row strikes" style="gap:8px;margin:6px 0"><span>Strikes: <b>${x.strikes}</b></span><button class="btn small" data-gstrike="${greport.indexOf(x)}" data-n="${x.strikes + 1}">+ Strike</button>${x.strikes ? `<button class="btn small" data-gstrike="${greport.indexOf(x)}" data-n="${x.strikes - 1}">− Take one off</button>` : ""}</div>
        ${x.note ? `<div class="muted" style="font-size:14px;white-space:pre-line">Note: ${esc(x.note)}</div>` : ""}
        <div class="row" style="gap:8px;flex-wrap:wrap"><button class="btn small${x.blocked_at ? "" : " danger"}" data-gblock="${greport.indexOf(x)}">${x.blocked_at ? "Unblock" : "Block"}</button><button class="btn small danger" data-gdel="${greport.indexOf(x)}">Delete guest</button></div></div>`).join("") || '<p class="muted">No guests match.</p>';
      box.querySelectorAll("[data-gstrike]").forEach((b) => (b.onclick = async () => {
        const x = greport[b.dataset.gstrike], n = Number(b.dataset.n);
        let note = x.note;
        if (n > x.strikes) {
          const why = prompt(`Strike ${n} for ${x.name}. What happened? (Only you see this.)`, ""); if (why === null) return;
          note = [x.note, `${short(new Date())} ${new Date().getFullYear()}: strike ${n}${why.trim() ? ` – ${why.trim()}` : ""}`].filter(Boolean).join("\n");
          if (n >= 2) toast("That's the second strike: you can block them");
        } else {
          if (!confirm(`Take a strike off ${x.name}? They'll have ${n}.`)) return;
          note = [x.note, `${short(new Date())} ${new Date().getFullYear()}: strike taken off, now ${n}`].filter(Boolean).join("\n");
        }
        try { await q(sb.rpc("set_guest_strikes", { p_key: x.key, p_strikes: n, p_note: note, p_name: x.name })); x.strikes = n; x.note = note; showGuests(); } catch (e) { fail(e); }
      }));
      box.querySelectorAll("[data-gblock]").forEach((b) => (b.onclick = async () => {
        const x = greport[b.dataset.gblock], on = !x.blocked_at;
        if (!confirm(on ? `Block ${x.name}? They won't be able to post or comment in the chat, or book events from that phone or their email. Any request waiting for approval is declined.` : `Unblock ${x.name}?`)) return;
        try { await q(sb.rpc("block_guest", { p_key: x.key, p_on: on, p_name: x.name })); toast(on ? `${x.name} blocked` : `${x.name} unblocked`); refresh(); } catch (e) { fail(e); }
      }));
      box.querySelectorAll("[data-gdel]").forEach((b) => (b.onclick = async () => {
        const x = greport[b.dataset.gdel];
        if (!confirm(`Delete ${x.name}? Their posts and comments in the chat are deleted, along with their details. Bookings for events still to come are cancelled; past ones stay in the head count as "Guest (details removed)".${x.blocked_at ? " They stay blocked." : " To stop them coming back, block them first."}`)) return;
        try { await q(sb.rpc("delete_guest", { p_key: x.key })); toast(`${x.name} deleted`); refresh(); } catch (e) { fail(e); }
      }));
    }
    if (greport) {
      $("#gQ", el).oninput = showGuests; $("#gSort", el).onchange = showGuests;
      el.querySelectorAll("[data-gwho]").forEach((b) => (b.onclick = () => { gWho = b.dataset.gwho; el.querySelectorAll("[data-gwho]").forEach((y) => y.classList.toggle("on", y === b)); showGuests(); }));
      showGuests();
    }
  }

    window.BR3S_FNS = { admin, eventaccounts, footballadmin, supervising, supervisors, weekly };
  }
})(window.BR3S);
