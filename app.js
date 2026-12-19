// Oracle of Omaha (The Nightmare) — a phone-first chart terminal for the 10 Volatility indices.
// Prices come straight from Deriv's public feed (deriv-api.js).
//
//  - The chart: candles on 1m / 2m / 3m / 5m / 15m / 30m / 1h, each 4h block drawn as a box with its four 1h boxes inside, MACD below.
//  - Tools: Long / Short risk-to-reward boxes (drag the entry, stop, target and the right edge), and price alerts.
//  - Alerts are kept in the same list as the Scanner and HourMap (localStorage price_alerts_v1), so on the PC the
//    Scanner watches them too and can send them to Telegram. Here a hit rings until you tap, and pops up a notification.
//  - Trading (MT5 demo, through the Scanner's bridge): Trade on a Long / Short box opens a ticket with the
//    lot for your risk and the $ and points to your stop, the protective stop and the target. Nothing is sent until you
//    press Approve. Or press Buy / Sell on the chart: the same ticket, with no box, your stop and target typed in it or
//    dragged as two lines. The box's target is set by R:R (1 : any number) or by % (risk % of the balance -> target %).
//    Open trades are drawn in their hour box: drag your stop or target to move them, or tap Edit R:R (1:1 / 1:2 / 1:3, or type them), then Adjust
//    (by price, R:R or %) and press Adjust.
//  - Trades: these chart trades, and the Scanner's paper and MT5 demo trades read from this browser.
//  - Setup: the MACD crosses of the 10 markets (setup.js, the same reading and settings as Scanner/cross.html): the best
//    ones ring here, tap one to open it on the chart; an arrow in the MACD marks the cross candle of the market on screen.
(function () {
    'use strict';
    const D = window.DerivAPI;
    const H1 = 3600, H4 = 14400;
    const MARKETS = [
        { sym: '1HZ10V', name: 'V10 (1s)', full: 'Volatility 10 (1s) Index', dp: 2 },
        { sym: 'R_10', name: 'V10', full: 'Volatility 10 Index', dp: 3 },
        { sym: '1HZ25V', name: 'V25 (1s)', full: 'Volatility 25 (1s) Index', dp: 2 },
        { sym: 'R_25', name: 'V25', full: 'Volatility 25 Index', dp: 3 },
        { sym: '1HZ50V', name: 'V50 (1s)', full: 'Volatility 50 (1s) Index', dp: 2 },
        { sym: 'R_50', name: 'V50', full: 'Volatility 50 Index', dp: 4 },
        { sym: '1HZ75V', name: 'V75 (1s)', full: 'Volatility 75 (1s) Index', dp: 2 },
        { sym: 'R_75', name: 'V75', full: 'Volatility 75 Index', dp: 4 },
        { sym: '1HZ100V', name: 'V100 (1s)', full: 'Volatility 100 (1s) Index', dp: 2 },
        { sym: 'R_100', name: 'V100', full: 'Volatility 100 Index', dp: 2 },
    ];
    const MK = new Map(MARKETS.map((m) => [m.sym, m]));
    const TF_NAME = { 30: '30s', 60: '1m', 120: '2m', 180: '3m', 300: '5m', 900: '15m', 1800: '30m', 3600: '1h' };
    const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const ALERT_KEY = 'price_alerts_v1';

    const el = (id) => document.getElementById(id);
    const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const store = {
        get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
        set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private window */ } },
    };
    const hhmm = (t) => new Date(t * 1000).toISOString().slice(11, 16);
    const dayHHMM = (t) => { const d = new Date(t * 1000); return `${d.getUTCDate()} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()]} ${hhmm(t)}`; };
    const nowSec = () => Math.floor(Date.now() / 1000);
    const barTime = (t) => (tf < 60 ? `${dayHHMM(t)}:${new Date(t * 1000).toISOString().slice(17, 19)}` : dayHHMM(t));   // 30 s candles show the seconds

    // ---------------------------------------------------------------- state
    // every other market Deriv lists (Boom, Crash, Jump, Step, forex, metals, crypto, stock indices), as in the HourMap: asked
    // from Deriv when it connects (active_symbols) and kept (oo_mkextra) so they are there at once next time. The 10 above come
    // first; the rest follow in groups. Only the 10 and the market you have open get live prices in the list.
    const CORE_SYMS = new Set(MARKETS.map((m) => m.sym));
    const GRP = { random_index: 'Volatility', crash_index: 'Boom & Crash', jump_index: 'Jump', step_index: 'Step', range_index: 'Range Break', random_daily: 'Daily Reset', forex_basket: 'Baskets', commodity_basket: 'Baskets',
        major_pairs: 'Forex majors', minor_pairs: 'Forex minors', metals: 'Metals', non_stable_coin: 'Crypto', europe_OTC: 'Stock indices', asia_oceania_OTC: 'Stock indices', americas_OTC: 'Stock indices' };
    const GRP_ORDER = ['Volatility', 'Boom & Crash', 'Jump', 'Step', 'Range Break', 'Daily Reset', 'Baskets', 'Forex majors', 'Forex minors', 'Metals', 'Crypto', 'Stock indices'];
    function addMarkets(list) {
        if (!Array.isArray(list)) return;
        for (const x of list) {
            if (!x || typeof x.sym !== 'string' || !/^[A-Za-z0-9_]{2,20}$/.test(x.sym) || MK.has(x.sym)) continue;
            const m = { sym: x.sym, name: String(x.name || x.sym).slice(0, 40), full: String(x.full || '').slice(0, 60), dp: Math.max(0, Math.min(8, x.dp | 0)), grp: String(x.grp || 'Other').slice(0, 30) };
            MARKETS.push(m); MK.set(m.sym, m);
        }
    }
    addMarkets(store.get('oo_mkextra', []));
    let mkFind = '';                     // what is typed in the market list's Find box
    let sym = MK.has(store.get('oo_sym', '')) ? store.get('oo_sym') : '1HZ75V';
    let tf = [10, 30, 60, 120, 180, 300, 900, 1800, 3600].includes(store.get('oo_tf', 60)) ? store.get('oo_tf', 60) : 60;
    let bars = [];                       // { t, o, h, l, c } on the chosen timeframe, oldest first
    let macd = null;                     // { main: [], sig: [] }
    let view = null;                     // { right, n } in bar-index units (right may run past the last bar)
    let tool = null;                     // null | 'long' | 'short' | 'alert'
    let sel = null;                      // { kind: 'rr'|'alert', id }
    let rr = store.get('oo_rr', {});     // sym -> [{ id, dir, t0, t1, entry, sl, tp }]
    let lines = store.get('oo_lines', {}); // sym -> [{ id, t, price }]: a line from that candle to the right edge
    let magnet = store.get('oo_magnet', true);
    let fibs = store.get('oo_fib', {});   // sym -> [{ id, t1, p1, t2, p2, tR }]: the 50% tool
    let hide = store.get('oo_hide', {});   // which drawings are hidden: lines, fifty, rr, alerts
    let crossOn = store.get('oo_cross', false), cross = null;   // the crosshair: on with the button (phone), or by holding a finger down
    let fibDraft = null;                  // the 50% tool being drawn: { a: { t, price }, b: { t, price } }
    let trendDraft = null;                // the trend line being drawn: { a: { t, price }, b: { t, price } }
    let measure = null;                   // the measure: { sym, a, b, done }. Not saved: a tap on the chart clears it
    const MEASURE_UP = '#2962ff', MEASURE_DN = '#f23645';
    // the price scale: 1 = fit the candles on screen (auto). Drag the prices on the right down to squeeze the chart (bigger),
    // up to stretch it (smaller); once it is not auto you can drag the chart up and down too (yShift). Auto puts it back.
    let yk = store.get('oo_yk', 1), yShift = 0;
    let ctype = store.get('oo_ctype', 'candles') === 'line' ? 'line' : 'candles';   // candles, or a line through the closes
    let panes = store.get('oo_panes', { l: true, r: true });          // PC: market list (l) and side panel (r) shown
    if (!panes || typeof panes !== 'object') panes = { l: true, r: true };
    if (!(yk >= 0.05 && yk <= 20)) yk = 1;
    const yAuto = () => yk === 1 && !yShift;
    function resetY() { yk = 1; yShift = 0; store.set('oo_yk', 1); dirty = true; }
    let alerts = [];
    const quotes = new Map();            // sym -> { price, prev, hourOpen }
    let dirty = true;
    // the Setup tab: MACD crosses on the 10 markets (setup.js; the same reading and settings as Scanner/cross.html)
    const setup = window.NightSetup ? window.NightSetup.create({ store, onAlert: (ev) => setupAlert(ev), onChange: () => { suDirty = true; dirty = true; } }) : null;
    let suDirty = true, setupLog = [];
    // the swing reader (marks.js): his 25% / 50% turn rule on the 30 s candles of the 10 markets. Flags only, nothing rings
    const finder = window.NightMarks ? window.NightMarks.create({ store, isOff: (s) => !!(setup && setup.S.off.includes(s)), onAlert: (ev) => finderAlert(ev), onChange: () => { fdDirty = true; if (isTick(tf) || tf === 60) dirty = true; }, mult: store.get('oo_swmult2', 20) }) : null;
    let rp = null;                       // the replay running on the chart (see REPLAY below); null = live
    const qNow = () => (rp && rp.ready ? { price: rp.price, prev: rp.price, hourOpen: NaN, dir: 0 } : quotes.get(sym));
    let fdDirty = true, fdLog = [], suView = 'marks';   // the MACD crosses view was taken off the Setup tab (1.22.1): Marks only
    const fp = (v, m = MK.get(sym)) => (Number.isFinite(v) ? v.toFixed(m.dp) : '—');

    // ---------------------------------------------------------------- connection
    let sock = null, chartStop = null, quoteStops = [], retry = 0, loadSeq = 0;
    function setConn(cls, text) { el('conn').className = `conn ${cls}`; el('conn-t').textContent = text; }
    async function connect() {
        setConn('', 'Connecting');
        try {
            sock = await D.connectPublic();
        } catch {
            setConn('bad', 'Offline'); setTimeout(connect, Math.min(15000, 2000 * ++retry)); return;
        }
        retry = 0;
        setConn('live', 'Online');      // prices from Deriv are coming in ('LIVE' is kept for real-money trading)
        sock.onClose = () => { setConn('bad', 'Reconnecting'); chartStop = null; quoteStops = []; setTimeout(connect, 2000); };
        subscribeQuotes(); loadAllMarkets();
        if (setup) setup.attach(sock);
        const k = keepOf();
        loadChart(k ? { keep: k } : { fit: true });
    }

    async function loadAllMarkets() {
        try {
            const a = (await sock.send({ active_symbols: 'brief' })).active_symbols || [], out = [];
            for (const s of a) {
                const code = s.underlying_symbol || s.symbol;
                if (!code || CORE_SYMS.has(code)) continue;
                const nm = String(s.underlying_symbol_name || s.display_name || code), pip = Number(s.pip_size), grp = GRP[s.submarket] || String(s.market || 'Other').replace(/_/g, ' ');
                out.push({ sym: code, name: nm.replace(/ Index$/, ''), full: /Index$/.test(nm) ? nm : grp, dp: pip > 0 ? Math.round(-Math.log10(pip)) : 2, grp });
            }
            if (!out.length) return;
            const rank = (g) => { const i = GRP_ORDER.indexOf(g); return i < 0 ? 99 : i; };
            out.sort((x, y) => rank(x.grp) - rank(y.grp) || x.name.localeCompare(y.name, undefined, { numeric: true }));
            store.set('oo_mkextra', out);
            const n0 = MARKETS.length; addMarkets(out);
            if (MARKETS.length !== n0) renderMarkets();
        } catch { /* the 10 are still there; tried again on the next connect */ }
    }
    function subscribeQuotes() {
        for (const s of quoteStops) try { s(); } catch { /* gone */ }
        quoteStops = [];
        for (const m of MARKETS) {
            if (m.grp && m.sym !== sym) continue;            // the other markets get a price once you open them
            try {
                quoteStops.push(sock.subscribe({ ticks_history: m.sym, style: 'candles', granularity: H1, count: 1, end: 'latest' }, (msg) => {
                    let o = null;
                    if (msg && msg.ohlc) o = { open: +msg.ohlc.open, close: +msg.ohlc.close };
                    else if (msg && msg.candles && msg.candles.length) { const c = msg.candles[msg.candles.length - 1]; o = { open: +c.open, close: +c.close }; }
                    if (o && Number.isFinite(o.close)) onQuote(m.sym, o.close, o.open);
                }));
            } catch { /* the socket closed meanwhile: connect() runs again */ }
        }
    }

    function onQuote(s, price, hourOpen) {
        const q = quotes.get(s) || {};
        const prev = q.price;
        quotes.set(s, { price, prev, hourOpen, dir: Number.isFinite(prev) ? Math.sign(price - prev) || q.dir || 0 : 0 });
        checkAlerts(s, prev, price);
        if (s === sym) { renderHeader(); dirty = true; }
        renderMarketRow(s);
    }

    // ---------------------------------------------------------------- history: the live chart, older candles as you scroll left, any date
    let liveMode = true;              // the candles run up to now and the live stream adds to them; false while you look at the past
    let loadingMore = false, noOlder = false, clockOff = 0;
    const nowS = () => Date.now() / 1000 + clockOff;
    const toBars = (cs) => (cs || []).map((c) => ({ t: +c.epoch, o: +c.open, h: +c.high, l: +c.low, c: +c.close })).filter((b) => [b.t, b.o, b.h, b.l, b.c].every(Number.isFinite));
    const fetchRange = async (s, g, a, z) => toBars((await sock.send({ ticks_history: s, style: 'candles', granularity: g, start: Math.floor(a), end: String(Math.floor(z)), count: 1000 })).candles);
    // 30 s candles: Deriv serves no 30 s candles, so they are built here from the ticks. Every price in a 30 seconds makes
    // one candle: open = its first price, high, low, close = its last. History comes 2000 ticks a page (about 33 minutes on
    // a (1s) market, 66 on the others); on the live chart every tick goes into the candle forming.
    const TICK_TF = 30, TICK_PAGE = 2000;
    const isTick = (g) => g === 10 || g === TICK_TF;      // the 10 s and 30 s charts are both built from the ticks
    const tickSec = (s) => (s.startsWith('R_') ? 2 : 1);   // V10…V100 without (1s) tick every 2 s; the rest about every second
    const pagesFor = (s, sec) => Math.min(8, Math.ceil(sec / (TICK_PAGE * tickSec(s))) + 1);
    /** One price into a candle list. A new candle starts when its 30 s begin; a 30 s with no price at all (the feed was
     *  away) is filled flat, so there is one candle per 30 s. Returns how many candles it added (-1: older than the list). */
    function addTick(list, t, p, g) {
        const b0 = t - (t % g), last = list[list.length - 1];
        if (last && b0 === last.t) { if (p > last.h) last.h = p; if (p < last.l) last.l = p; last.c = p; return 0; }
        if (last && b0 < last.t) return -1;
        let n = 0;
        if (last) for (let k = last.t + g; k < b0; k += g) { list.push({ t: k, o: last.c, h: last.c, l: last.c, c: last.c }); n++; }
        list.push({ t: b0, o: p, h: p, l: p, c: p });
        return n + 1;
    }
    /** The ticks before z, back to a little before a (at most `pages` pages), as 30 s candles. The oldest candle is dropped:
     *  it may have begun before the first tick fetched. */
    async function fetchTickBars(s, g, a, z, pages) {
        let end = Math.floor(z), T = [], P = [];
        for (let k = 0; k < pages; k++) {
            // a start is needed: without one Deriv only looks back 24 h and, for an older end, sends today's ticks instead
            const h = (await sock.send({ ticks_history: s, style: 'ticks', start: end - 2 * TICK_PAGE * tickSec(s), end: String(end), count: TICK_PAGE })).history || {};
            const t = h.times || [], p = h.prices || [];
            if (!t.length) break;
            T = t.concat(T); P = p.concat(P); end = +t[0] - 1;
            if (+t[0] < a) break;
        }
        const out = [];
        for (let i = 0; i < T.length; i++) { const t = +T[i], p = +P[i]; if (Number.isFinite(t) && Number.isFinite(p)) addTick(out, t, p, g); }
        out.shift();
        return out;
    }
    /** Two candle lists end to end, with any missing 30 s between them filled flat (the chart needs one candle per step). */
    function joinTickBars(a, b, g) {
        if (!a.length || !b.length) return a.concat(b);
        const out = a.slice(), last = out[out.length - 1];
        for (let k = last.t + g; k < b[0].t; k += g) out.push({ t: k, o: last.c, h: last.c, l: last.c, c: last.c });
        return out.concat(b);
    }
    /** The time span on screen now (to keep your place when the timeframe changes, or after a reconnect). */
    const keepOf = () => (view && bars.length ? { tL: bars[0].t + (view.right - view.n) * tf, tR: bars[0].t + view.right * tf } : null);

    /** opts: { fit } shows the current 4h block; { keep: { tL, tR } } shows that time span; { at } shows the day starting there. */
    async function loadChart(opts = {}) {
        if (rp && rp.ready) {                              // replay: the chart shows the replay's candles, on 30s or 1m only
            if (!isTick(tf) && tf !== 60) { tf = 60; store.set('oo_tf', tf); renderTf(); flashHint('Replay runs on the 10s, 30s and 1m charts.'); }
            ++loadSeq; rpShow(); el('loading').hidden = true; return;
        }
        const seq = ++loadSeq, s = sym, g = tf, tick = isTick(g);
        if (chartStop) { try { chartStop(); } catch { /* closed */ } chartStop = null; }
        el('loading').hidden = false; el('loading').textContent = 'Loading the chart…';
        if (!sock || !sock.isOpen) return;
        try {
            const now = nowS();
            const span = opts.keep ? opts.keep.tR - opts.keep.tL : Number.isFinite(opts.at) ? (view ? view.n * g : 240 * g) : 0;
            const center = opts.keep ? (opts.keep.tL + opts.keep.tR) / 2 : Number.isFinite(opts.at) ? opts.at + span / 2 : NaN;
            const right = opts.keep ? opts.keep.tR : Number.isFinite(opts.at) ? opts.at + span : NaN;
            const latest = !Number.isFinite(center) || right >= now - 300 * g;
            const need = opts.keep ? Math.min(4 * H1, Math.max(2 * H1, now - opts.keep.tL + 1800)) : 2 * H1;   // 30 s: how far back to load
            const list = tick
                ? (latest ? await fetchTickBars(s, g, now - need, now, pagesFor(s, need))
                    : await fetchTickBars(s, g, center - 120 * g, Math.min(now, center + 120 * g), pagesFor(s, 240 * g)))
                : latest
                ? toBars((await sock.send({ ticks_history: s, style: 'candles', granularity: g, count: 1000, end: 'latest' })).candles)
                : await fetchRange(s, g, center - 500 * g, Math.min(now, center + 500 * g));
            if (seq !== loadSeq) return;
            if (!list.length) { el('loading').textContent = 'No candles there. Pick another date.'; return; }
            bars = list; noOlder = false;
            liveMode = latest || bars[bars.length - 1].t >= now - 2 * g;
            computeMacd();
            if (opts.keep || Number.isFinite(opts.at)) {   // the same time span, centred on the same moment (a timeframe may need more candles)
                const n = Math.max(12, Math.min(1000, span / g));
                view = { right: (center - bars[0].t) / g + n / 2, n }; clampView();
            }
            else if (opts.fit || !view) { view = null; fit4h(); }
            el('loading').hidden = true; dirty = true;
            if (tick) {                                    // 30 s: every tick goes into the candle forming
                let lastT = 0;
                chartStop = sock.subscribe({ ticks: s }, (msg) => {
                    if (seq !== loadSeq || !msg || !msg.tick) return;
                    const t = +msg.tick.epoch, p = +msg.tick.quote;
                    if (!Number.isFinite(t) || !Number.isFinite(p) || t <= lastT) return;
                    lastT = t; clockOff = t - Date.now() / 1000; dirty = true;
                    if (!liveMode) return;
                    const last = bars[bars.length - 1];
                    if (last && t - (t % g) > last.t + g) { loadNewer(); return; }   // missed some (a reconnect): fill them first
                    const atRight = view && view.right >= bars.length - 0.5, n = addTick(bars, t, p, g);
                    if (n < 0) return;
                    if (n > 0 && atRight) view.right += n;
                    computeMacd();
                });
                return;
            }
            chartStop = sock.subscribe({ ticks_history: s, style: 'candles', granularity: g, count: 1, end: 'latest' }, (msg) => {
                if (seq !== loadSeq || !msg || !msg.ohlc) return;
                const o = msg.ohlc, t = +o.open_time, b = { t, o: +o.open, h: +o.high, l: +o.low, c: +o.close };
                if (Number.isFinite(+o.epoch)) clockOff = +o.epoch - Date.now() / 1000;
                dirty = true;
                if (!liveMode) return;                     // looking at the past: newer candles come as you scroll right
                const last = bars[bars.length - 1];
                if (last && t > last.t + g) { loadNewer(); return; }   // missed minutes (a reconnect): fill them first
                if (!last || t > last.t) { const atRight = view && view.right >= bars.length - 0.5; bars.push(b); if (atRight) view.right += 1; }
                else if (t === last.t) bars[bars.length - 1] = b;
                else return;
                computeMacd();
            });
        } catch (err) {
            if (seq !== loadSeq) return;
            el('loading').textContent = `Could not load the chart: ${err.message}`;
        }
    }
    async function loadOlder() {
        if (rp || loadingMore || noOlder || !bars.length || !sock || !sock.isOpen) return;
        loadingMore = true;
        const seq = loadSeq, s = sym, g = tf, first = bars[0].t;
        try {
            const tick = isTick(g);
            const add = tick ? (await fetchTickBars(s, g, first - 240 * g, first - 1, pagesFor(s, 240 * g))).filter((b) => b.t < first)
                : (await fetchRange(s, g, first - 1000 * g, first - 1)).filter((b) => b.t < first);
            if (seq !== loadSeq) return;
            if (!add.length) { noOlder = true; return; }
            const n0 = bars.length;
            bars = tick ? joinTickBars(add, bars, g) : add.concat(bars);
            if (view) view.right += bars.length - n0; computeMacd(); dirty = true;
        } catch { /* try again on the next scroll */ } finally { loadingMore = false; }
    }
    async function loadNewer() {
        if (rp || loadingMore || !bars.length || !sock || !sock.isOpen) return;
        loadingMore = true;
        const seq = loadSeq, s = sym, g = tf, last = bars[bars.length - 1].t, now = nowS();
        try {
            const tick = isTick(g);
            const add = tick ? (await fetchTickBars(s, g, last - g, Math.min(now, last + 240 * g), pagesFor(s, 240 * g))).filter((b) => b.t >= last)
                : (await fetchRange(s, g, last + 1, Math.min(now, last + 1000 * g))).filter((b) => b.t > last);
            if (seq !== loadSeq) return;
            if (add.length) { bars = tick ? joinTickBars(bars.filter((b) => b.t < last), add, g) : bars.concat(add); computeMacd(); }
            if (bars[bars.length - 1].t >= nowS() - 2 * g) liveMode = true;
            dirty = true;
        } catch { /* try again */ } finally { loadingMore = false; }
    }

    // ---------------------------------------------------------------- MACD (12, 26, 9) as MT5 draws it: main as bars, signal = average of the last 9
    function computeMacd() {
        const main = new Array(bars.length), sig = new Array(bars.length);
        let ef = NaN, es = NaN, sum = 0;
        for (let i = 0; i < bars.length; i++) {
            const c = bars[i].c;
            ef = Number.isNaN(ef) ? c : ef + (2 / 13) * (c - ef);
            es = Number.isNaN(es) ? c : es + (2 / 27) * (c - es);
            main[i] = ef - es;
            sum += main[i]; if (i >= 9) sum -= main[i - 9];
            sig[i] = sum / Math.min(9, i + 1);
        }
        macd = { main, sig };
    }
    /** The usual MACD bar on this chart: the average bar height of the 250 closed candles before the last one (the first 60
     *  loaded are skipped while the averages settle). The MACD height = a bar against this, 100% = a usual bar. */
    let usualMemo = { k: '', v: 0 };
    function macdUsual() {
        if (!macd || bars.length < 80) return 0;
        const n = bars.length - 1, k = `${sym}|${tf}|${n}|${bars[0].t}`;
        if (usualMemo.k === k) return usualMemo.v;
        let s = 0, c = 0;
        for (let i = Math.max(60, n - 250); i < n; i++) { s += Math.abs(macd.main[i]); c++; }
        usualMemo = { k, v: c ? s / c : 0 };
        return usualMemo.v;
    }

    // ---------------------------------------------------------------- the chance: will price touch a level before this hour ends?
    // From the market's own speed: its normal move in one minute is the spread of its last 120 closes on this chart, scaled to a
    // minute (these markets move at the same speed all day). In m minutes the normal move is that × √m, and price ends inside
    // it about 2 in 3 times. The chance of touching a level d points away by the end of the hour = 2 × (1 − Φ(d ÷ normal move)).
    let sdMemo = { k: '', v: NaN };
    function sdMin() {
        const k = `${sym}|${tf}|${bars.length}`;
        if (sdMemo.k === k) return sdMemo.v;
        const L = bars.slice(-121);
        let v = NaN;
        if (L.length >= 21) {
            const d = L.slice(1).map((b, i) => b.c - L[i].c), mu = d.reduce((s, x) => s + x, 0) / d.length;
            v = Math.sqrt(d.reduce((s, x) => s + (x - mu) ** 2, 0) / d.length) / Math.sqrt(tf / 60);
        }
        sdMemo = { k, v };
        return v;
    }
    function erf(x) {
        const s = Math.sign(x); x = Math.abs(x);
        const t = 1 / (1 + 0.3275911 * x);
        return s * (1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x));
    }
    function hourEndS() { return Math.floor(nowS() / H1) * H1 + H1; }
    function minsLeft() { return Math.max(0, (hourEndS() - nowS()) / 60); }
    /** The normal move from now to the end of the hour, in points. */
    function moveLeft() { return sdMin() * Math.sqrt(minsLeft()); }
    /** The chance price touches a level `d` points away before the hour ends (NaN when it can't be read). */
    function touchP(d) {
        const mv = moveLeft();
        if (!Number.isFinite(d)) return NaN;
        if (d <= 0) return 1;
        if (!(mv > 0)) return NaN;
        return Math.min(1, 2 * (1 - 0.5 * (1 + erf(d / mv / Math.SQRT2))));
    }
    /** 0.62 → "about 6 in 10"; 0.04 → "about 1 in 25". */
    function inTen(p) {
        if (!Number.isFinite(p)) return '—';
        if (p >= 1) return 'already there';
        if (p >= 0.95) return 'nearly always';
        if (p >= 0.095) return `about ${Math.round(p * 10)} in 10`;
        if (p >= 0.01) return `about 1 in ${Math.round(1 / p)}`;
        return 'less than 1 in 100';
    }
    const minsTxt = () => { const m = minsLeft(); return m >= 1 ? `${Math.floor(m)} min` : `${Math.round(m * 60)} s`; };

    // ---------------------------------------------------------------- view
    const idxOfT = (t) => (bars.length ? (t - bars[0].t) / tf : 0);
    const tOfIdx = (i) => (bars.length ? bars[0].t + Math.round(i) * tf : 0);
    function fit4h() {
        if (!bars.length) return;
        const last = bars[bars.length - 1];
        const span = isTick(tf) ? H1 : H4;              // 30 s: the current hour (a 4h block is 480 of them)
        const tc = view ? Math.max(bars[0].t, Math.min(last.t, tOfIdx(view.right - view.n / 2))) : last.t, b0 = tc - (tc % span), b1 = b0 + span;
        const i0 = idxOfT(b0), i1 = idxOfT(b1);
        const pad = Math.max(2, (i1 - i0) * 0.06);
        view = { right: i1 + pad, n: (i1 - i0) + pad * 2 };
        dirty = true;
    }
    function clampView() {
        view.n = Math.max(12, Math.min(1000, view.n));
        view.right = Math.max(view.n * 0.25, Math.min(bars.length + view.n * 0.7, view.right));
    }

    // ---------------------------------------------------------------- drawing
    const cv = el('chart'), cx = cv.getContext('2d');
    let G = null;           // the geometry of the last frame, for the pointer
    let col = {};
    function readColors() {
        const css = getComputedStyle(document.documentElement), v = (n) => css.getPropertyValue(n).trim();
        const dark = document.documentElement.dataset.theme === 'dark';
        col = {
            bg: v('--pan'), tx: v('--tx'), mut: v('--mut'), bd: v('--bd'), up: v('--up'), dn: v('--dn'), ac: v('--ac'), amber: v('--amber'),
            grid: dark ? 'rgba(255,255,255,.05)' : 'rgba(16,24,40,.05)',
            hourFill: dark ? 'rgba(255,255,255,.035)' : 'rgba(16,24,40,.035)',
            hourLine: dark ? 'rgba(255,255,255,.18)' : 'rgba(16,24,40,.16)',
            blockFill: dark ? 'rgba(253,176,34,.05)' : 'rgba(247,144,9,.05)',
            upZone: dark ? 'rgba(50,213,131,.16)' : 'rgba(18,183,106,.14)',
            line: dark ? '#a48afb' : '#7a5af8', day: dark ? '#f472b6' : '#db2777',
            fib: dark ? '#2ed3b7' : '#0e9384', fibZone: dark ? 'rgba(46,211,183,.08)' : 'rgba(14,147,132,.07)',
            dnZone: dark ? 'rgba(249,112,102,.16)' : 'rgba(240,68,56,.12)',
        };
    }
    readColors();

    function draw() {
        dirty = false;
        const wrap = el('chart-wrap'), W = wrap.clientWidth, H = wrap.clientHeight;
        if (!W || !H) return;
        const dpr = window.devicePixelRatio || 1;
        if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
        cx.setTransform(dpr, 0, 0, dpr, 0, 0);
        cx.fillStyle = col.bg; cx.fillRect(0, 0, W, H);
        if (!bars.length || !view) return;
        clampView();
        const phone = W < 600;
        const AX = phone ? 58 : 70, TB = 22, L = 0, R = W - AX, T = 26;
        // under the candles: the MACD and / or the Stochastic, each with its own switch in Show; none = the candles take it all
        const showM = !hide.macd, showS = !hide.stoch, nInd = (showM ? 1 : 0) + (showS ? 1 : 0);
        const indH = Math.round((H - TB - T) * (nInd === 2 ? (phone ? 0.19 : 0.17) : (phone ? 0.24 : 0.22)));
        const MB = H - TB, B = MB - nInd * (indH + 6), MT = nInd ? B + 6 : MB;
        const mT = MT, mB = showM ? MT + indH : MT, sT = showM ? mB + 6 : MT, sB = MB;
        const bw = (R - L) / view.n, left = view.right - view.n;
        const X = (i) => L + (i - left) * bw;
        const IX = (x) => left + (x - L) / bw;
        const i0 = Math.max(0, Math.floor(left) - 1), i1 = Math.min(bars.length - 1, Math.ceil(view.right) + 1);
        let hi = -Infinity, lo = Infinity;
        if (ctype === 'line') for (let i = i0; i <= i1; i++) { if (bars[i].c > hi) hi = bars[i].c; if (bars[i].c < lo) lo = bars[i].c; }
        else for (let i = i0; i <= i1; i++) { if (bars[i].h > hi) hi = bars[i].h; if (bars[i].l < lo) lo = bars[i].l; }
        if (!Number.isFinite(hi)) { const last = bars[bars.length - 1]; hi = last.h; lo = last.l; }
        const pad = (hi - lo) * 0.1 || Math.abs(hi) * 0.001 || 1; hi += pad; lo -= pad;
        if (!yAuto()) { const c = (hi + lo) / 2, h = ((hi - lo) / 2) * yk, s = yShift * h * 2; hi = c + h + s; lo = c - h + s; }   // your price scale
        const Y =(p) => T + ((hi - p) / (hi - lo)) * (B - T);
        const P = (y) => hi - ((y - T) / (B - T)) * (hi - lo);
        G = { W, H, L, R, T, B, MT, MB, bw, left, X, IX, Y, P, hi, lo, showS, sT, sB };
        // near the left end: fetch older candles; looking at the past near the right end: fetch newer ones
        if (left < 60 && !noOlder && !loadingMore) setTimeout(loadOlder, 0);
        if (!liveMode && view.right > bars.length - 40 && !loadingMore) setTimeout(loadNewer, 0);
        renderHistory();
        const m = MK.get(sym);

        // price grid
        const step = niceStep((hi - lo) / (phone ? 5 : 7));
        cx.lineWidth = 1; cx.strokeStyle = col.grid; cx.font = `${phone ? 10.5 : 11}px ui-monospace, Consolas, monospace`;
        for (let p = Math.ceil(lo / step) * step; p <= hi; p += step) { const y = Math.round(Y(p)) + 0.5; cx.beginPath(); cx.moveTo(L, y); cx.lineTo(R, y); cx.stroke(); }

        // the 4h blocks and the 1h boxes inside them
        const tL = tOfIdx(Math.floor(left)) , tR = tOfIdx(Math.ceil(view.right));
        for (let b0 = tL - (tL % H4) - H4; b0 <= tR; b0 += H4) {
            let bh = -Infinity, bl = Infinity, n = 0;
            const s0 = Math.max(0, Math.ceil(idxOfT(b0))), s1 = Math.min(bars.length - 1, Math.floor(idxOfT(b0 + H4) - 1e-9));
            for (let i = s0; i <= s1; i++) { if (bars[i].t < b0 || bars[i].t >= b0 + H4) continue; bh = Math.max(bh, bars[i].h); bl = Math.min(bl, bars[i].l); n++; }
            const xa = X(idxOfT(b0)), xb = X(idxOfT(b0 + H4));
            if (xb < L || xa > R) continue;
            const forming = bars.length && bars[bars.length - 1].t < b0 + H4 && bars[bars.length - 1].t >= b0;
            // the hour boxes
            for (let h0 = b0; tf < H1 && h0 < b0 + H4; h0 += H1) {
                let hh = -Infinity, hl = Infinity;
                const a = Math.max(0, Math.ceil(idxOfT(h0))), z = Math.min(bars.length - 1, Math.floor(idxOfT(h0 + H1) - 1e-9));
                for (let i = a; i <= z; i++) { if (bars[i].t < h0 || bars[i].t >= h0 + H1) continue; hh = Math.max(hh, bars[i].h); hl = Math.min(hl, bars[i].l); }
                const ha = X(idxOfT(h0)), hb = X(idxOfT(h0 + H1));
                if (Number.isFinite(hh)) {
                    cx.fillStyle = col.hourFill; cx.fillRect(ha, Y(hh), hb - ha, Y(hl) - Y(hh));
                    cx.strokeStyle = col.hourLine; cx.lineWidth = 1; cx.setLineDash([]); cx.strokeRect(Math.round(ha) + 0.5, Math.round(Y(hh)) + 0.5, Math.round(hb - ha) - 1, Math.round(Y(hl) - Y(hh)));
                }
                if (h0 > b0) { cx.strokeStyle = col.grid; cx.beginPath(); cx.moveTo(Math.round(ha) + 0.5, T); cx.lineTo(Math.round(ha) + 0.5, MB); cx.stroke(); }
            }
            if (n) {
                cx.fillStyle = col.blockFill; cx.fillRect(xa, Y(bh), xb - xa, Y(bl) - Y(bh));
                cx.strokeStyle = col.amber; cx.lineWidth = 1.4; cx.setLineDash(forming ? [6, 4] : []);
                cx.strokeRect(Math.round(xa) + 0.5, Math.round(Y(bh)) + 0.5, Math.round(xb - xa) - 1, Math.round(Y(bl) - Y(bh)));
                cx.setLineDash([]);
                cx.fillStyle = col.amber; cx.font = `600 ${phone ? 10.5 : 11}px "Segoe UI", system-ui, sans-serif`; cx.textBaseline = 'bottom'; cx.textAlign = 'left';
                if (xb - xa > (forming ? 110 : 62)) cx.fillText(`4h ${hhmm(b0)}${forming ? ' · forming' : ''}`, Math.max(L + 4, xa + 4), Math.max(T + 12, Y(bh) - 3));
            }
            cx.strokeStyle = col.amber; cx.globalAlpha = 0.6; cx.lineWidth = 1;
            cx.beginPath(); cx.moveTo(Math.round(xa) + 0.5, T); cx.lineTo(Math.round(xa) + 0.5, MB); cx.stroke(); cx.globalAlpha = 1;
        }

        // a new day (00:00 UTC): a pink line and its date
        for (let d = tL - (tL % 86400); d <= tR; d += 86400) {
            const x = Math.round(X(idxOfT(d))) + 0.5;
            if (d < tL - 86400 || x < L || x > R) continue;
            cx.strokeStyle = col.day; cx.lineWidth = 1.6; cx.setLineDash([]); cx.beginPath(); cx.moveTo(x, T); cx.lineTo(x, MB); cx.stroke();
            const dd = new Date(d * 1000), lab = `${DOW[dd.getUTCDay()]} ${dd.getUTCDate()} ${MON[dd.getUTCMonth()]}`;
            cx.font = `700 ${phone ? 10.5 : 11}px "Segoe UI", system-ui, sans-serif`; cx.textAlign = 'left'; cx.textBaseline = 'top';
            const tw = cx.measureText(lab).width + 10; cx.fillStyle = col.day; roundRect(x + 3, T + 2, tw, 17, 5); cx.fill();
            cx.fillStyle = '#fff'; cx.fillText(lab, x + 8, T + 4.5);
        }

        // candles, or the line chart: one line through the closes
        const body = Math.max(1, Math.min(14, bw * 0.68));
        if (ctype === 'line') {
            cx.strokeStyle = col.ac; cx.lineWidth = phone ? 1.8 : 1.6; cx.lineJoin = 'round'; cx.beginPath();
            for (let i = i0; i <= i1; i++) { const x = X(i + 0.5), y = Y(bars[i].c); if (i === i0) cx.moveTo(x, y); else cx.lineTo(x, y); }
            cx.stroke(); cx.lineJoin = 'miter';
            const lb = bars.length - 1;
            if (lb >= i0 && lb <= i1) { cx.fillStyle = col.ac; cx.beginPath(); cx.arc(X(lb + 0.5), Y(bars[lb].c), 3, 0, Math.PI * 2); cx.fill(); }
        }
        for (let i = i0; ctype !== 'line' && i <= i1; i++) {
            const b = bars[i], x = X(i + 0.5), up = b.c >= b.o;
            cx.strokeStyle = cx.fillStyle = up ? col.up : col.dn;
            cx.lineWidth = 1;
            cx.beginPath(); cx.moveTo(Math.round(x) + 0.5, Y(b.h)); cx.lineTo(Math.round(x) + 0.5, Y(b.l)); cx.stroke();
            const yo = Y(b.o), yc = Y(b.c);
            cx.fillRect(Math.round(x - body / 2), Math.min(yo, yc), Math.max(1, Math.round(body)), Math.max(1, Math.abs(yc - yo)));
        }

        // market structure: highs, lows, possible buy / sell
        drawSwingLines();
        drawReplay();
        drawRisk();
        drawStructure(phone);
        drawTempRuns(phone);   // TEMPORARY, 12 Dec 2026: see TEMP_RUNS

        // risk-to-reward boxes
        if (!hide.rr) for (const r of rr[sym] || []) drawRR(r, m);

        // your lines: from the candle you dropped them on, to the right edge
        for (const ln of hide.lines ? [] : lines[sym] || []) {
            const on = sel && sel.kind === 'line' && sel.id === ln.id;
            if (ln.kind === 'vline') { drawVline(ln, on, phone); continue; }
            if (ln.kind === 'trend') { drawTrend(ln, on, false); continue; }
            const isH = ln.kind === 'hline', y = Math.round(Y(ln.price)) + 0.5, xa = isH ? L : Math.max(L, X(idxOfT(ln.t) + 0.5));
            if (y < T || y > B || xa >= R) continue;
            cx.strokeStyle = col.line; cx.lineWidth = on ? 2.4 : 1.6; cx.beginPath(); cx.moveTo(xa, y); cx.lineTo(R, y); cx.stroke();
            if (isH) continue;
            cx.fillStyle = on ? col.line : col.bg; cx.strokeStyle = col.line; cx.lineWidth = 1.6;
            cx.beginPath(); cx.arc(xa, y, on ? 5 : 3.5, 0, Math.PI * 2); cx.fill(); cx.stroke();
        }

        // the 50% tools, and the one being drawn
        if (!hide.fifty) for (const f of fibs[sym] || []) drawFib(f, sel && sel.kind === 'fib' && sel.id === f.id, false);
        if (measure && measure.sym === sym) drawMeasure(measure, phone);
        if (trendDraft && tool === 'trend') drawTrend({ t1: trendDraft.a.t, p1: trendDraft.a.price, t2: trendDraft.b.t, p2: trendDraft.b.price }, true, true);
        if (fibDraft && tool === 'fifty') drawFib({ t1: fibDraft.a.t, p1: fibDraft.a.price, t2: fibDraft.b.t, p2: fibDraft.b.price, tR: Math.max(fibDraft.a.t, fibDraft.b.t) + 10 * tf }, true, true);

        // your open MT5 trades on this market, in their hour box; and the stop and target of a Buy / Sell being set up
        drawPositions();
        drawQuick();

        // alerts on this market
        for (const a of alerts) {
            if (hide.alerts || a.sym !== sym || a.hit) continue;
            const y = Math.round(Y(a.price)) + 0.5, off = y < T + 4 ? -1 : y > B - 4 ? 1 : 0, yy = Math.max(T + 9, Math.min(B - 9, y));
            const on = sel && sel.kind === 'alert' && sel.id === a.id;
            if (!off) { cx.strokeStyle = col.ac; cx.lineWidth = on ? 2 : 1.2; cx.setLineDash([5, 4]); cx.beginPath(); cx.moveTo(L, y); cx.lineTo(R, y); cx.stroke(); cx.setLineDash([]); }
            tag(L + 6, yy, `${off < 0 ? '▲ ' : off > 0 ? '▼ ' : ''}ALERT ${fp(a.price)}`, col.ac, 'left', on);
        }

        // the price now
        const last = bars[bars.length - 1], q = qNow(), px = q ? q.price : last.c;
        if (px >= lo && px <= hi) {
            const y = Math.round(Y(px)) + 0.5, c = px >= last.o ? col.up : col.dn;
            cx.strokeStyle = c; cx.lineWidth = 1; cx.setLineDash([2, 3]); cx.beginPath(); cx.moveTo(L, y); cx.lineTo(R, y); cx.stroke(); cx.setLineDash([]);
        }

        // price axis
        cx.fillStyle = col.bg; cx.fillRect(R, 0, AX, B + 4);
        cx.strokeStyle = col.bd; cx.beginPath(); cx.moveTo(R + 0.5, T); cx.lineTo(R + 0.5, MB); cx.stroke();
        cx.fillStyle = col.mut; cx.textAlign = 'left'; cx.textBaseline = 'middle'; cx.font = `${phone ? 10.5 : 11}px ui-monospace, Consolas, monospace`;
        for (let p = Math.ceil(lo / step) * step; p <= hi; p += step) { const y = Y(p); if (y > T + 6 && y < B - 6) cx.fillText(p.toFixed(Math.max(0, Math.min(m.dp, decimalsFor(step)))), R + 6, y); }
        if (px >= lo && px <= hi) {
            axisTag(R, Y(px), fp(px), px >= last.o ? col.up : col.dn, '#fff', AX);
            if (liveMode) {   // how long until this candle closes
                const rem = Math.max(0, Math.round(last.t + tf - nowS())), hh = Math.floor(rem / 3600), mm = Math.floor((rem % 3600) / 60), ss = rem % 60;
                const txt = hh ? `${hh}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}` : `${mm}:${String(ss).padStart(2, '0')}`;
                axisTag(R, Math.min(B - 9, Y(px) + 19), txt, col.tx, col.bg, AX);
            }
        }
        if (!hide.alerts) for (const a of alerts) if (a.sym === sym && !a.hit && a.price >= lo && a.price <= hi) axisTag(R, Y(a.price), fp(a.price), col.ac, '#fff', AX);
        if (!hide.rr) for (const r of rr[sym] || []) for (const [p, c] of [[r.tp, col.up], [r.sl, col.dn], [r.entry, col.mut]]) if (p >= lo && p <= hi) axisTag(R, Y(p), fp(p), c, '#fff', AX);
        if (!hide.lines) for (const ln of lines[sym] || []) if (ln.price >= lo && ln.price <= hi && (ln.kind === 'hline' || X(idxOfT(ln.t) + 0.5) < R)) axisTag(R, Y(ln.price), fp(ln.price), col.line, '#fff', AX);
        if (!hide.fifty) for (const f of fibs[sym] || []) { const mid = (f.p1 + f.p2) / 2; if (mid >= lo && mid <= hi) axisTag(R, Y(mid), fp(mid), col.fib, '#fff', AX); }
        for (const p of nmPositions(sym)) { const e = posNow(p); for (const [v, c] of [[e.tp, col.up], [e.soft, col.dn], [p.price_open, col.mut]]) if (v != null && v >= lo && v <= hi) axisTag(R, Y(v), fp(v), c, '#fff', AX); }
        // you have squeezed, stretched or moved the price scale: Auto puts it back to fit the candles
        G.autoBtn = null;
        if (!yAuto()) {
            const bx = R + 4, by = B - 25, bW = AX - 8, bH = 21;
            cx.fillStyle = col.ac; roundRect(bx, by, bW, bH, 5); cx.fill();
            cx.fillStyle = '#fff'; cx.font = `700 ${phone ? 10.5 : 11}px "Segoe UI", system-ui, sans-serif`; cx.textAlign = 'center'; cx.textBaseline = 'middle';
            cx.fillText('Auto', bx + bW / 2, by + bH / 2 + 0.5);
            G.autoBtn = { x: bx - 2, y: by - 4, w: bW + 4, h: bH + 8 };     // a little bigger than drawn, for a finger
        }

        // MACD
        if (showM) { drawMacd(i0, i1, X, L, R, mT, mB, AX, phone); drawSetupMark(X, L, R, mT, mB, phone); }
        if (showS) drawStoch(i0, i1, X, L, R, sT, sB, AX, phone);

        // time axis
        cx.fillStyle = col.bg; cx.fillRect(0, MB, W, TB);
        cx.fillStyle = col.mut; cx.textAlign = 'center'; cx.textBaseline = 'middle'; cx.font = `${phone ? 10.5 : 11}px "Segoe UI", system-ui, sans-serif`;
        const every = tf < 60 ? [300, 900, 1800, H1, H4, 86400].find((st) => bw * (st / tf) >= 56) || 86400
            : bw * (H1 / tf) < 46 ? (bw * (H4 / tf) < 46 ? 86400 : H4) : H1;
        for (let t = tL - (tL % every); t <= tR + every; t += every) {
            const x = X(idxOfT(t));
            if (x <= L + 16 || x >= R - 16) continue;
            const day = t % 86400 === 0, dd = new Date(t * 1000);
            cx.fillStyle = day ? col.day : col.mut; cx.fillText(day ? `${dd.getUTCDate()} ${MON[dd.getUTCMonth()]}` : hhmm(t), x, MB + TB / 2);
        }

        // the crosshair (TradingView style)
        const ch = cross || (hover && !drag ? hover : null);
        if (ch && ch.x < R && ch.y > T && ch.y < MB) {
            const { x, y } = ch;
            cx.strokeStyle = col.tx; cx.globalAlpha = 0.45; cx.lineWidth = 1; cx.setLineDash([4, 4]);
            cx.beginPath(); cx.moveTo(Math.round(x) + 0.5, T); cx.lineTo(Math.round(x) + 0.5, MB); cx.stroke();
            if (y < B) { cx.beginPath(); cx.moveTo(L, Math.round(y) + 0.5); cx.lineTo(R, Math.round(y) + 0.5); cx.stroke(); }
            cx.setLineDash([]); cx.globalAlpha = 1;
            if (y < B) axisTag(R, y, fp(P(y)), col.tx, col.bg, AX);
            if (y < B && liveMode) {     // the chance price touches this level before the hour ends
                const d = Math.abs(P(y) - px), pr = touchP(d);
                if (Number.isFinite(pr) && d > 0) {
                    const t = phone ? `${fp(d)} away · by ${hhmm(hourEndS())}: ${inTen(pr)}` : `${fp(d)} points away · touched by ${hhmm(hourEndS())}: ${inTen(pr)}`;
                    cx.font = `600 ${phone ? 10.5 : 11}px "Segoe UI", system-ui, sans-serif`;
                    const w = cx.measureText(t).width + 12, ty = y - 15 < T + 10 ? y + 15 : y - 15;
                    cx.fillStyle = col.tx; roundRect(Math.max(L + 2, R - w - 4), ty - 9, w, 18, 5); cx.fill();
                    cx.fillStyle = col.bg; cx.textAlign = 'left'; cx.textBaseline = 'middle'; cx.fillText(t, Math.max(L + 2, R - w - 4) + 6, ty + 0.5);
                }
            }
            if ((tool === 'line' || tool === 'hline' || tool === 'fifty' || tool === 'trend' || tool === 'measure') && y < B) { const sn = snapAt(x, y, 8); if (sn.snapped) { cx.strokeStyle = col.line; cx.lineWidth = 2; cx.beginPath(); cx.arc(X(idxOfT(sn.t) + 0.5), Y(sn.price), 6, 0, Math.PI * 2); cx.stroke(); } }
            cx.font = `${phone ? 10.5 : 11}px "Segoe UI", system-ui, sans-serif`;
            const lab = barTime(tOfIdx(Math.floor(IX(x)))), w = cx.measureText(lab).width + 12, lx = Math.max(w / 2, Math.min(R - w / 2, x));
            cx.fillStyle = col.tx; roundRect(lx - w / 2, MB + 2, w, TB - 4, 4); cx.fill(); cx.fillStyle = col.bg; cx.textAlign = 'center'; cx.textBaseline = 'middle'; cx.fillText(lab, lx, MB + TB / 2);
        }
        // the candle under the crosshair (or the newest): its time, open, high, low, close
        {
            const ri = ch && ch.x < R ? Math.max(0, Math.min(bars.length - 1, Math.floor(IX(ch.x)))) : bars.length - 1, c = bars[ri];
            if (c) {
                const parts = [[`${barTime(c.t)}`, col.mut], [`O ${fp(c.o)}`, null], [`H ${fp(c.h)}`, null], [`L ${fp(c.l)}`, null], [`C ${fp(c.c)}`, null]];
                cx.font = `600 ${phone ? 10.5 : 11.5}px ui-monospace, Consolas, monospace`; cx.textAlign = 'left'; cx.textBaseline = 'middle';
                let x = L + 6; const cc = c.c >= c.o ? col.up : col.dn;
                for (const [t, k] of parts) { cx.fillStyle = k || cc; cx.fillText(t, x, 13); x += cx.measureText(t).width + (phone ? 7 : 10); }
            }
        }
    }

    function drawRR(r, m) {
        const { X, Y, L, R } = G;
        const xa = Math.max(L, X(idxOfT(r.t0))), xb = Math.min(R, X(idxOfT(r.t1)));
        if (xb <= L || xa >= R) return;
        const on = sel && sel.kind === 'rr' && sel.id === r.id;
        const ye = Y(r.entry), yt = Y(r.tp), ys = Y(r.sl);
        cx.fillStyle = col.upZone; cx.fillRect(xa, Math.min(ye, yt), xb - xa, Math.abs(yt - ye));
        cx.fillStyle = col.dnZone; cx.fillRect(xa, Math.min(ye, ys), xb - xa, Math.abs(ys - ye));
        const line = (y, c, w) => { cx.strokeStyle = c; cx.lineWidth = w; cx.beginPath(); cx.moveTo(xa, Math.round(y) + 0.5); cx.lineTo(xb, Math.round(y) + 0.5); cx.stroke(); };
        line(yt, col.up, on ? 2 : 1.2); line(ys, col.dn, on ? 2 : 1.2); line(ye, col.tx, on ? 1.6 : 1);
        const risk = Math.abs(r.entry - r.sl), rew = Math.abs(r.tp - r.entry), ratio = risk > 0 ? rew / risk : 0;
        const pct = (d) => `${((d / r.entry) * 100).toFixed(3)}%`;
        const ph = G.W < 600;
        cx.font = `600 ${ph ? 10 : 11.5}px "Segoe UI", system-ui, sans-serif`; cx.textAlign = 'center';
        const mid = (xa + xb) / 2;
        const lab = (y, text, c, below) => { const w = cx.measureText(text).width + 12, h = ph ? 16 : 18, yy = below ? y + 4 : y - h - 4; cx.fillStyle = c; roundRect(mid - w / 2, yy, w, h, 5); cx.fill(); cx.fillStyle = '#fff'; cx.textBaseline = 'middle'; cx.fillText(text, mid, yy + h / 2 + 0.5); };
        const tpAbove = yt < ye;
        lab(yt, ph ? `TP ${fp(rew, m)} · ${ratio.toFixed(1)}R` : `Target ${fp(rew, m)} (${pct(rew)}) · ${ratio.toFixed(2)}R`, col.up, !tpAbove);
        lab(ys, ph ? `SL ${fp(risk, m)}` : `Stop ${fp(risk, m)} (${pct(risk)})`, col.dn, tpAbove);
        lab(ye, ph ? `${r.dir > 0 ? 'Long' : 'Short'} 1:${ratio.toFixed(1)}` : `${r.dir > 0 ? 'Long' : 'Short'} · R:R 1 : ${ratio.toFixed(2)}`, '#475467', tpAbove);
        if (on) {
            cx.fillStyle = col.bg; cx.strokeStyle = col.ac; cx.lineWidth = 2;
            for (const [x, y] of [[xa, yt], [xa, ys], [xa, ye], [xb, ye], [xb, yt], [xb, ys]]) { cx.beginPath(); cx.arc(x, y, ph ? 8 : 6, 0, Math.PI * 2); cx.fill(); cx.stroke(); }
        }
    }

    /** The 50% tool: point A to point B (a candle's high to a candle's low, or the other way), with 0%, 50% and 100% carried
     *  to the right edge you drag, and the reading of the price now against the 50%. */
    /** A vertical line: straight up and down at a candle, through the MACD too, with its time at the bottom. */
    function drawVline(ln, on, phone) {
        const { X, L, R, T, B, MB } = G, x = Math.round(X(idxOfT(ln.t) + 0.5)) + 0.5;
        if (x < L || x > R) return;
        cx.strokeStyle = col.line; cx.lineWidth = on ? 2.2 : 1.4; cx.setLineDash([]);
        cx.beginPath(); cx.moveTo(x, T); cx.lineTo(x, MB); cx.stroke();
        const lab = tf < 60 ? barTime(ln.t).slice(-8) : hhmm(ln.t);
        cx.font = `600 ${phone ? 10 : 10.5}px "Segoe UI", system-ui, sans-serif`; cx.textAlign = 'left'; cx.textBaseline = 'middle';
        const w = cx.measureText(lab).width + 10, lx = x + 3 + w > R ? x - 3 - w : x + 3;
        cx.fillStyle = col.line; roundRect(lx, B - 22, w, 16, 4); cx.fill();
        cx.fillStyle = '#fff'; cx.fillText(lab, lx + 5, B - 14);
    }
    /** A trend line's two ends on screen (left one first) and, when it runs on, where it leaves the chart. */
    function trendGeo(ln) {
        let ia = idxOfT(ln.t1) + 0.5, ib = idxOfT(ln.t2) + 0.5, pa = ln.p1, pb = ln.p2;
        if (ia > ib) { [ia, ib] = [ib, ia]; [pa, pb] = [pb, pa]; }
        const at = (i) => (ib > ia ? pa + ((pb - pa) * (i - ia)) / (ib - ia) : pb);   // the line's price at a candle
        const ie = ln.ext && ib > ia ? Math.max(ib, G.IX(G.R)) : ib;
        return { ia, ib, at, xa: G.X(ia), ya: G.Y(pa), xe: G.X(ie), ye: G.Y(at(ie)),
            hA: { x: G.X(idxOfT(ln.t1) + 0.5), y: G.Y(ln.p1) }, hB: { x: G.X(idxOfT(ln.t2) + 0.5), y: G.Y(ln.p2) } };
    }
    /** A trend line: from one point to the other (or on to the right edge when it runs on), with a dot at each end. */
    function drawTrend(ln, on, draft) {
        const g = trendGeo(ln);
        cx.save(); cx.beginPath(); cx.rect(G.L, G.T, G.R - G.L, G.B - G.T); cx.clip();
        cx.strokeStyle = col.line; cx.lineWidth = on ? 2.4 : 1.8; cx.setLineDash(draft ? [6, 4] : []);
        cx.beginPath(); cx.moveTo(g.xa, g.ya); cx.lineTo(g.xe, g.ye); cx.stroke(); cx.setLineDash([]);
        for (const h of [g.hA, g.hB]) { cx.fillStyle = on || draft ? col.line : col.bg; cx.strokeStyle = col.line; cx.lineWidth = 1.6; cx.beginPath(); cx.arc(h.x, h.y, on ? 5 : 3.5, 0, Math.PI * 2); cx.fill(); cx.stroke(); }
        cx.restore();
    }
    /** How long a stretch of time is: 45s, 12m, 2m 30s, 1h 05m, 2d 3h. */
    function spanTxt(s) {
        if (s < 60) return `${s}s`;
        if (s < 3600) return s % 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s / 60}m`;
        if (s < 86400) { const m = Math.floor((s % 3600) / 60); return `${Math.floor(s / 3600)}h${m ? ` ${String(m).padStart(2, '0')}m` : ''}`; }
        const h = Math.floor((s % 86400) / 3600); return `${Math.floor(s / 86400)}d${h ? ` ${h}h` : ''}`;
    }
    /** The measure, like TradingView's: a shaded box from one point to the other, arrows across it, and how far it went. */
    function drawMeasure(ms, phone) {
        const { X, Y, L, R, T, B } = G;
        const xa = X(idxOfT(ms.a.t) + 0.5), xb = X(idxOfT(ms.b.t) + 0.5), ya = Y(ms.a.price), yb = Y(ms.b.price);
        const d = ms.b.price - ms.a.price, up = d >= 0, c = up ? MEASURE_UP : MEASURE_DN, xm = (xa + xb) / 2, ym = (ya + yb) / 2;
        const arrow = (x1, y1, x2, y2) => {
            cx.beginPath(); cx.moveTo(x1, y1); cx.lineTo(x2, y2); cx.stroke();
            const len = Math.hypot(x2 - x1, y2 - y1); if (len < 12) return;
            const ux = (x2 - x1) / len, uy = (y2 - y1) / len;
            cx.beginPath(); cx.moveTo(x2 - ux * 7 - uy * 4, y2 - uy * 7 + ux * 4); cx.lineTo(x2, y2); cx.lineTo(x2 - ux * 7 + uy * 4, y2 - uy * 7 - ux * 4); cx.stroke();
        };
        cx.save(); cx.beginPath(); cx.rect(L, T, R - L, B - T); cx.clip();
        cx.globalAlpha = 0.15; cx.fillStyle = c; cx.fillRect(Math.min(xa, xb), Math.min(ya, yb), Math.abs(xb - xa), Math.abs(yb - ya)); cx.globalAlpha = 1;
        cx.strokeStyle = c; cx.lineWidth = 1.4; cx.setLineDash([]);
        arrow(xm, ya, xm, yb); arrow(xa, ym, xb, ym);
        cx.restore();
        const bars = Math.round(idxOfT(ms.b.t) - idxOfT(ms.a.t)), secs = ms.b.t - ms.a.t, n = Math.abs(bars), sg = up ? '+' : '−';
        const l1 = `${sg}${fp(Math.abs(d))} points (${sg}${(Math.abs(d / ms.a.price) * 100).toFixed(2)}%)`;
        const l2 = `${n} candle${n === 1 ? '' : 's'}, ${spanTxt(Math.abs(secs))}${secs < 0 ? ' back' : ''}`;
        cx.font = `600 ${phone ? 11 : 12}px "Segoe UI", system-ui, sans-serif`; cx.textAlign = 'center'; cx.textBaseline = 'middle';
        const w = Math.max(cx.measureText(l1).width, cx.measureText(l2).width) + 18, h = 38;
        const lx = Math.max(L + 2, Math.min(R - w - 2, xm - w / 2));
        const top = T + 36;                         // under the Sell / Buy buttons
        const above = Math.min(ya, yb) - h - 8 >= top, below = Math.max(ya, yb) + 8 + h <= B - 2;
        let ly = (up ? above || !below : !below && above) ? Math.min(ya, yb) - h - 8 : Math.max(ya, yb) + 8;   // up: over the box, down: under it, unless there's no room
        ly = Math.max(top, Math.min(B - h - 2, ly));
        cx.fillStyle = c; roundRect(lx, ly, w, h, 6); cx.fill();
        cx.fillStyle = '#fff'; cx.fillText(l1, lx + w / 2, ly + 12); cx.fillText(l2, lx + w / 2, ly + 27);
    }
    const segDist = (px, py, x1, y1, x2, y2) => {
        const dx = x2 - x1, dy = y2 - y1, l2 = dx * dx + dy * dy, k = l2 ? Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / l2)) : 0;
        return Math.hypot(px - (x1 + k * dx), py - (y1 + k * dy));
    };

    function drawFib(f, on, draft) {
        const { X, Y, L, R } = G;
        const i1 = idxOfT(f.t1) + 0.5, i2 = idxOfT(f.t2) + 0.5;
        const xa = Math.max(L, X(Math.min(i1, i2))), xr = Math.min(R, X(idxOfT(f.tR) + 0.5));
        if (xr <= L || xa >= R) return;
        const mid = (f.p1 + f.p2) / 2, y1 = Y(f.p1), y2 = Y(f.p2), ym = Y(mid), w = Math.max(1, xr - xa);
        cx.fillStyle = col.fibZone; cx.fillRect(xa, Math.min(y1, y2), w, Math.abs(y2 - y1));
        const hl = (y, lw) => { cx.strokeStyle = col.fib; cx.lineWidth = lw; cx.beginPath(); cx.moveTo(xa, Math.round(y) + 0.5); cx.lineTo(xa + w, Math.round(y) + 0.5); cx.stroke(); };
        hl(y1, 1.2); hl(y2, 1.2); hl(ym, on ? 2.8 : 2.2);
        const q1 = f.p1 + (f.p2 - f.p1) * 0.25, q3 = f.p1 + (f.p2 - f.p1) * 0.75;   // the 25% and the 75%: a quarter in from each end
        cx.setLineDash([5, 4]); hl(Y(q1), 1.1); hl(Y(q3), 1.1); cx.setLineDash([]);
        cx.strokeStyle = col.fib; cx.lineWidth = 1; cx.setLineDash([4, 4]); cx.beginPath(); cx.moveTo(X(i1), y1); cx.lineTo(X(i2), y2); cx.stroke(); cx.setLineDash([]);
        cx.font = `600 ${G.W < 600 ? 10.5 : 11}px "Segoe UI", system-ui, sans-serif`; cx.textAlign = 'right'; cx.textBaseline = 'bottom'; cx.fillStyle = col.fib;
        for (const [p, lab] of [[f.p1, '0%'], [q1, '25%'], [mid, '50%'], [q3, '75%'], [f.p2, '100%']]) cx.fillText(`${lab}  ${fp(p)}`, xa + w - 4, Y(p) - 3);
        if (!draft) {
            const q = qNow(), px = q ? q.price : bars[bars.length - 1].c, above = px > mid;
            const text = above ? '▲ above 50% · potential bullish' : '▼ below 50% · potential bearish';
            const tw = cx.measureText(text).width + 14, tx = Math.max(L + 4, xa + w - tw - 4);
            cx.fillStyle = above ? col.up : col.dn; roundRect(tx, ym + 4, tw, 19, 6); cx.fill();
            cx.fillStyle = '#fff'; cx.textAlign = 'left'; cx.textBaseline = 'middle'; cx.fillText(text, tx + 7, ym + 14);
        }
        if (on || draft) {
            cx.fillStyle = col.bg; cx.strokeStyle = col.fib; cx.lineWidth = 2;
            for (const [x, y] of [[X(i1), y1], [X(i2), y2], [xa + w, ym]]) { cx.beginPath(); cx.arc(x, y, 6, 0, Math.PI * 2); cx.fill(); cx.stroke(); }
        }
    }


    // ---------------------------------------------------------------- market structure (1.20.0): his 25% / 50% swing rule, 12 Dec 2026
    // Read from the LINE chart (the closes), written on the candles.
    //   Price falls from a high to a low and starts back up. Measure that fall. When price has taken back 25% of it the low is
    //   POSSIBLE (faded label with a ?). At 50% the low is CONFIRMED and gets its label. Then the rise from that low to the next top
    //   is measured the same way for the high. And so on, swing after swing.
    //   HH / LH = against the confirmed high before; LL / HL = against the confirmed low before.
    //   A move back smaller than ST_MIN usual candles never counts, so the small wiggles are left out; one of ST_MAX usual candles always counts.
    // Divergence (30s chart only), at a LL: price is lower but the MACD's bottom is HIGHER, either than its own earlier bottom inside the
    // same move down, or than its bottom at the low before. Mirror at a HH.
    // A confirmed label never moves. The candle still forming is never used. Shown on 30s to 5m.
    const ST_MAYBE = 0.25, ST_SURE = 0.5, ST_MIN = 2, ST_MAX = 5;
    let stCache = { k: '', P: [], maybe: null };
    function structure() {
        const none = { P: [], maybe: null }, n = bars.length - 1;
        if (!macd || n < 60 || tf > 300) return none;
        const key = `${sym}|${tf}|${bars[0].t}|${n}|${bars[n - 1].t}|${hide.dvg ? 1 : 0}`;
        if (stCache.k === key) return stCache;
        const P = [], c = (i) => bars[i].c, m = macd.main, wantDiv = tf === TICK_TF && !hide.dvg;   // divergence has its own switch in Show
        let last = null, cand = 0, hi = 0, lo = 0, sum = 0, prevH = null, prevL = null, u = 0;
        // how far back price must come: that share of the swing, but never under ST_MIN usual candles, and never more than ST_MAX of them
        // (a long straight run has no 50% pullback for hours; a clear turn there still counts)
        const need = (share, leg, uu) => Math.min(Math.max(share * leg, (share / ST_SURE) * ST_MIN * uu), (share / ST_SURE) * ST_MAX * uu);
        const ext = (from, to, up) => { let k = from; for (let j = from; j <= to; j++) if (up ? c(j) > c(k) : c(j) < c(k)) k = j; return k; };
        const add = (up, k, at) => {
            const prev = up ? prevH : prevL, from = last ? last.i : Math.max(0, k - 10);
            let mi = from; for (let j = from; j <= at; j++) if (up ? m[j] > m[mi] : m[j] < m[mi]) mi = j;     // the MACD's own top / bottom on this swing
            const p = { kind: up ? 'H' : 'L', i: k, at, v: c(k), mi, mv: m[mi], tag: !prev ? (up ? 'H' : 'L') : up ? (c(k) > prev.v ? 'HH' : 'LH') : (c(k) < prev.v ? 'LL' : 'HL') };
            p.div = null;
            if (wantDiv && (p.tag === 'HH' || p.tag === 'LL')) {
                // 1) inside this one move: the MACD made its bottom earlier, bounced, and its bottom AT the new low is higher (price lower, MACD higher)
                let k2 = Math.max(from, k - 2); for (let j = k2; j <= Math.min(at, k + 2); j++) if (up ? m[j] > m[k2] : m[j] < m[k2]) k2 = j;
                let mid = up ? Infinity : -Infinity; for (let j = mi + 1; j < k2; j++) mid = up ? Math.min(mid, m[j]) : Math.max(mid, m[j]);
                if (mi < k2 - 3 && (up ? m[k2] < m[mi] && mid < m[k2] && c(k) > c(mi) : m[k2] > m[mi] && mid > m[k2] && c(k) < c(mi))) p.div = { pa: mi, a: mi, ma: m[mi], b: k2, mb: m[k2] };
                // 2) against the swing before: a lower low whose MACD bottom is higher than the last low's MACD bottom
                else if (up ? p.mv < prev.mv : p.mv > prev.mv) p.div = { pa: prev.i, a: prev.mi, ma: prev.mv, b: mi, mb: m[mi] };
            }
            P.push(p); if (up) prevH = p; else prevL = p;
            last = p; cand = ext(k + 1, at, !up);
        };
        for (let i = 1; i < n; i++) {
            sum += Math.abs(c(i) - c(i - 1)); if (i > 50) sum -= Math.abs(c(i - 50) - c(i - 51));
            u = sum / Math.min(i, 50);                                // a usual candle's move, on the 50 before
            if (!last) {                                             // the very first swing on the chart: a turn of 3 usual candles
                if (c(i) > c(hi)) hi = i; if (c(i) < c(lo)) lo = i;
                if (hi < i && c(hi) - c(i) >= 3 * u) add(true, hi, i); else if (lo < i && c(i) - c(lo) >= 3 * u) add(false, lo, i);
                continue;
            }
            const up = last.kind === 'L';                             // after a low we are waiting for the next high
            if (up ? c(i) > c(cand) : c(i) < c(cand)) cand = i;
            const leg = Math.abs(c(cand) - last.v), back = Math.abs(c(i) - c(cand));
            if (cand < i && back >= need(ST_SURE, leg, u)) add(up, cand, i);
        }
        let maybe = null;                                            // the swing still forming: 25% back = possible
        if (last && n - 1 > cand) {
            const up = last.kind === 'L', leg = Math.abs(c(cand) - last.v), back = Math.abs(c(n - 1) - c(cand)), prev = up ? prevH : prevL;
            if (cand > last.i && back >= need(ST_MAYBE, leg, u) && (up ? c(n - 1) < c(cand) : c(n - 1) > c(cand)))
                maybe = { kind: up ? 'H' : 'L', i: cand, v: c(cand), pct: leg > 0 ? back / leg : 0, tag: `${!prev ? (up ? 'H' : 'L') : up ? (c(cand) > prev.v ? 'HH' : 'LH') : (c(cand) < prev.v ? 'LL' : 'HL')}?` };
        }
        stCache = { k: key, P, maybe };
        return stCache;
    }
    function drawStructure(phone) {
        const S = hide.struct ? { P: [], maybe: null } : structure();
        if (!S.P.length) return;
        const { X, Y, L, R, T, B } = G, i0 = G.left - 2, i1 = G.left + (R - L) / G.bw + 2, used = [];
        cx.save(); cx.beginPath(); cx.rect(L, T, R - L, B - T); cx.clip();
        const fs = phone ? 9 : 10, GAP = 7;                // small text, always a clear gap from the candles and from the other labels
        cx.font = `700 ${fs}px "Segoe UI", system-ui, sans-serif`; cx.textAlign = 'center'; cx.textBaseline = 'bottom';
        const put = (p, text, fade) => {
            const up = p.kind === 'H', w = cx.measureText(text).width, x = X(p.i + 0.5);
            // clear of every candle the words sit over, not only the swing's own candle
            const span = Math.ceil((w / 2 + 2) / G.bw); let edge = up ? -Infinity : Infinity;
            for (let j = Math.max(0, p.i - span); j <= Math.min(bars.length - 1, p.i + span); j++) edge = up ? Math.max(edge, bars[j].h) : Math.min(edge, bars[j].l);
            const y = up ? Y(edge) - GAP : Y(edge) + GAP + fs;
            const box = { x0: x - w / 2 - 5, x1: x + w / 2 + 5, y0: y - fs - 4, y1: y + 4 };
            if (used.some((q) => box.x0 < q.x1 && box.x1 > q.x0 && box.y0 < q.y1 && box.y1 > q.y0)) return;
            used.push(box);
            cx.globalAlpha = fade ? 0.55 : 1;
            cx.fillStyle = p.div ? col.amber : /^(HH|HL)/.test(text) ? col.up : /^(LL|LH)/.test(text) ? col.dn : col.mut;
            cx.fillText(text, x, y); cx.globalAlpha = 1;
        };
        if (S.maybe && S.maybe.i >= i0 && S.maybe.i <= i1) put(S.maybe, S.maybe.tag, true);
        for (let n = S.P.length - 1; n >= 0; n--) {      // newest first: an older one that would sit on a newer one is left out
            const p = S.P[n];
            if (p.i < i0) break;
            if (p.i > i1 && !(p.div && p.div.pa <= i1)) continue;
            if (p.div) {                                 // divergence: a line from the low before to this low (the MACD panel draws its own)
                cx.strokeStyle = col.amber; cx.lineWidth = 1; cx.globalAlpha = 0.8; cx.beginPath();
                const yy = (q) => (q.kind === 'H' ? Y(bars[q.i].h) : Y(bars[q.i].l));
                cx.moveTo(X(p.div.pa + 0.5), yy({ kind: p.kind, i: p.div.pa })); cx.lineTo(X(p.i + 0.5), yy(p)); cx.stroke(); cx.globalAlpha = 1;
            }
            if (p.i <= i1) put(p, p.div ? `${p.tag} DVG` : p.tag, false);
        }
        cx.restore();
    }
    // ---------------------------------------------------------------- the swings of the rule (marks.js) on the chart
    // On the 1m and the 30s chart, for the last 12 hours of the market you have open: every swing as a faint dashed line with
    // its 25% (amber) and 50% (blue), a short dashed line with an X where structure broke, and for the swing running now the
    // live 25% and 50%, plus the stop, the target and the entry arrow while a trade is flagged.
    function drawSwingLines() {
        if (hide.swing || !G || !bars.length || (!isTick(tf) && tf !== 60)) return;   // its own switch in Show: Swings 25% / 50%
        const m = finder && finder.M.get(sym), s = rp ? rp.sig : m && m.ready ? m.sig : null;   // replay: only what has played so far
        if (!s) return;
        if (!rp) finder.deepen(sym);                                     // once per market: fetch the 12 hours behind it
        const { X, Y, L, R, T, B } = G, xi = (t) => X(idxOfT(t) + 0.5), xNow = X(bars.length), T0 = s.tr, t0 = bars[0].t, BLUE = '#378ADD';
        cx.save(); cx.beginPath(); cx.rect(L, T, R - L, B - T); cx.clip();
        cx.font = '600 10px "Segoe UI", system-ui, sans-serif'; cx.textAlign = 'right'; cx.textBaseline = 'bottom';
        const line = (x0, x1, p, color, text, dash, alpha) => {
            const y = Math.round(Y(p)) + 0.5;
            cx.globalAlpha = alpha; cx.strokeStyle = color; cx.fillStyle = color; cx.lineWidth = 1.3; cx.setLineDash(dash);
            cx.beginPath(); cx.moveTo(Math.max(L, x0), y); cx.lineTo(x1, y); cx.stroke(); cx.setLineDash([]);
            if (text && x1 - x0 > 30) cx.fillText(text, x1 - 3, y - 2);
        };
        for (const g of s.legs) {                               // the past swings, faint
            if (g.bt < t0) continue;
            const xa = xi(Math.max(g.at, t0)), xb = xi(g.bt), xe = Math.max(xi(g.et), xb + 8);
            if (xe < L || xa > R) continue;
            cx.globalAlpha = 0.5; cx.strokeStyle = col.mut; cx.lineWidth = 1; cx.setLineDash([3, 3]);
            if (g.at >= t0) { cx.beginPath(); cx.moveTo(xa, Y(g.ap)); cx.lineTo(xb, Y(g.bp)); cx.stroke(); }
            cx.setLineDash([]);
            line(xb, xe, g.bp - 0.25 * (g.bp - g.ap), col.amber, '25%', [], 0.9);
            line(xb, xe, g.bp - 0.5 * (g.bp - g.ap), BLUE, '50%', [], 0.9);
        }
        cx.globalAlpha = 0.85; cx.strokeStyle = col.mut; cx.lineWidth = 1; cx.setLineDash([3, 3]);
        if (s.turnT >= t0) { cx.beginPath(); cx.moveTo(xi(s.turnT), Y(s.turnP)); cx.lineTo(xi(s.extT), Y(s.extP)); cx.stroke(); }
        cx.setLineDash([]);
        cx.lineWidth = 1.2; cx.textAlign = 'center'; cx.textBaseline = 'middle'; cx.font = '700 11px "Segoe UI", system-ui, sans-serif';
        for (const k of s.brk) {                                // where structure broke: a short dashed line with an X in its centre
            if (k.pt < t0) continue;
            const x0 = xi(k.pt), x1 = xi(k.t), y = Math.round(Y(k.p)) + 0.5;
            if (x1 < L || x0 > R) continue;
            cx.globalAlpha = 0.85; cx.strokeStyle = cx.fillStyle = k.up ? col.up : col.dn; cx.setLineDash([2, 3]);
            const xm = (x0 + x1) / 2;
            cx.beginPath(); cx.moveTo(x0, y); cx.lineTo(xm - 6, y); cx.moveTo(xm + 6, y); cx.lineTo(x1, y); cx.stroke(); cx.setLineDash([]);
            cx.fillText('✕', xm, y);
        }
        cx.textAlign = 'right'; cx.textBaseline = 'bottom'; cx.font = '600 10px "Segoe UI", system-ui, sans-serif';
        if (s.ok) {                                             // the swing running now: its 25% and 50%, recalculated on every 30s candle
            line(xi(s.extT), xNow, s.p25, col.amber, `25% ${fp(s.p25)}`, [], s.state === 'amber' ? 1 : 0.85);
            line(xi(s.extT), xNow, s.p50, BLUE, `50% ${fp(s.p50)}`, [], 0.85);
        }
        if (T0 && T0.alive) {
            const xe = xi(T0.t), up = T0.side > 0, ye = Y(T0.price);
            line(xe, xNow, T0.stop, col.dn, `stop ${fp(T0.stop)}`, [5, 3], 0.9);
            line(xe, xNow, T0.tp, col.up, `target ${fp(T0.tp)}`, [5, 3], 0.9);
            cx.globalAlpha = 1; cx.fillStyle = up ? col.up : col.dn; cx.beginPath();
            cx.moveTo(xe, ye + (up ? 6 : -6)); cx.lineTo(xe - 6, ye + (up ? 16 : -16)); cx.lineTo(xe + 6, ye + (up ? 16 : -16)); cx.closePath(); cx.fill();
        }
        cx.globalAlpha = 1; cx.restore();
    }
    // ---------------------------------------------------------------- TEMPORARY (1.21.1, 12 Dec 2026)
    // The 14 swings on V10, 30s chart, 12 Dec, that ran 5+ points after the mark was formed. A dot where the mark formed, a dashed
    // line to where the run reversed, and its number + points. V10 only, 30s and 1m only.
    // To remove: delete this block and the one drawTempRuns() call in draw().
    // [ candle where the mark formed, candle of the reversal, +1 up / -1 down, points run, price at the mark, price at the reversal ]
    const TEMP_RUNS = [[1797035490, 1797036990, -1, 5.6, 4959.78, 4954.19], [1797039390, 1797040200, 1, 6.3, 4954.28, 4960.6], [1797041310, 1797042630, 1, 5.7, 4958.13, 4963.79],
        [1797045090, 1797046020, -1, 5.9, 4962.26, 4956.38], [1797051480, 1797052770, -1, 8.5, 4956.56, 4948.03], [1797053100, 1797055140, -1, 10.3, 4948.64, 4938.33],
        [1797056460, 1797058380, 1, 6.2, 4937.06, 4943.22], [1797060000, 1797062250, -1, 7.4, 4939.05, 4931.62], [1797065940, 1797068580, 1, 12.1, 4934.22, 4946.32],
        [1797071970, 1797073380, -1, 7.2, 4945.12, 4937.87], [1797074250, 1797075090, 1, 5.2, 4940.41, 4945.66], [1797082050, 1797083400, 1, 5.5, 4946.52, 4952.01],
        [1797096300, 1797097080, 1, 5.5, 4952.93, 4958.45], [1797097560, 1797099510, -1, 5.4, 4955.38, 4949.97]];
    function drawTempRuns(phone) {
        if (sym !== 'R_10' || tf > 60 || !bars.length) return;
        const { X, Y, L, R, T, B } = G;
        cx.save(); cx.beginPath(); cx.rect(L, T, R - L, B - T); cx.clip();
        cx.font = `700 ${phone ? 10 : 11}px "Segoe UI", system-ui, sans-serif`; cx.textAlign = 'left'; cx.textBaseline = 'middle';
        TEMP_RUNS.forEach((r, k) => {
            const xa = X(Math.floor(idxOfT(r[0])) + 0.5), xb = X(Math.floor(idxOfT(r[1])) + 0.5);
            if (xb < L - 40 || xa > R + 40) return;
            const up = r[2] > 0, ya = Y(r[4]), yb = Y(r[5]), c = up ? col.up : col.dn;
            cx.strokeStyle = c; cx.fillStyle = c; cx.lineWidth = 2; cx.setLineDash([6, 4]);
            cx.beginPath(); cx.moveTo(xa, ya); cx.lineTo(xb, yb); cx.stroke(); cx.setLineDash([]);
            cx.beginPath(); cx.arc(xa, ya, 4.5, 0, Math.PI * 2); cx.fill();
            cx.beginPath(); cx.arc(xb, yb, 4.5, 0, Math.PI * 2); cx.lineWidth = 2; cx.stroke();
            const text = `#${k + 1} ${up ? 'UP' : 'DOWN'} ${r[3]}`, w = cx.measureText(text).width + 10, ly = up ? ya + 16 : ya - 16;
            cx.globalAlpha = 0.9; roundRect(xa - 6, ly - 8, w, 16, 4); cx.fill(); cx.globalAlpha = 1;
            cx.fillStyle = '#fff'; cx.fillText(text, xa - 1, ly);
        });
        cx.restore();
    }

    /** In the MACD panel: the same divergence, drawn between the two MACD lows (or highs). */
    function drawDivMacd(X, MY, L, R, MT, MB) {
        const S = hide.struct ? null : structure();
        if (!S || !S.P.length) return;
        cx.save(); cx.beginPath(); cx.rect(L, MT, R - L, MB - MT); cx.clip();
        cx.strokeStyle = col.amber; cx.fillStyle = col.amber; cx.lineWidth = 1;
        for (const p of S.P) {
            if (!p.div) continue;
            const xa = X(p.div.a + 0.5), xb = X(p.div.b + 0.5);
            if (xb < L || xa > R) continue;
            cx.beginPath(); cx.moveTo(xa, MY(p.div.ma)); cx.lineTo(xb, MY(p.div.mb)); cx.stroke();
            for (const [x, v] of [[xa, p.div.ma], [xb, p.div.mb]]) { cx.beginPath(); cx.arc(x, MY(v), 2.5, 0, Math.PI * 2); cx.fill(); }
        }
        cx.restore();
    }

    /** An open trade's box: from its candle to the end of the hour (the hour now, if it has run past its own). */
    function posGeo(p) {
        const end = Math.max(Math.floor(p.time / H1), Math.floor(nowS() / H1)) * H1 + H1;
        const xa = Math.max(G.L, G.X(Math.floor(idxOfT(p.time)) + 0.5)), xb = Math.min(G.R, G.X(idxOfT(end)));
        return xb > G.L && xa < G.R && xb > xa ? { xa, xb } : null;
    }
    /** A trade's stop and target as drawn: the line being dragged, else what the bridge holds. */
    const posNow = (p) => (posEdit && posEdit.ticket === p.ticket ? posEdit : p);
    function drawPositions() {
        const ps = nmPositions(sym);
        if (!ps.length) return;
        const { Y, L, R, T, B } = G, ph = G.W < 600;
        cx.save(); cx.beginPath(); cx.rect(L, T, R - L, B - T); cx.clip();
        for (const p of ps) {
            const g = posGeo(p);
            if (!g) continue;
            const { xa, xb } = g, e = posNow(p), on = sel && sel.kind === 'pos' && sel.id === p.ticket, sell = p.dir < 0;
            const ye = Y(p.price_open);     // the $ on the lines: posGain (all ten pay $1 per 1.00 per lot)
            if (e.soft != null) { cx.fillStyle = col.dnZone; cx.fillRect(xa, Math.min(ye, Y(e.soft)), xb - xa, Math.abs(Y(e.soft) - ye)); }
            if (e.tp != null) { cx.fillStyle = col.upZone; cx.fillRect(xa, Math.min(ye, Y(e.tp)), xb - xa, Math.abs(Y(e.tp) - ye)); }
            const hl = (y, c, w, dash) => { cx.strokeStyle = c; cx.lineWidth = w; cx.setLineDash(dash || []); cx.beginPath(); cx.moveTo(xa, Math.round(y) + 0.5); cx.lineTo(xb, Math.round(y) + 0.5); cx.stroke(); cx.setLineDash([]); };
            if (p.hard != null && p.hard !== e.soft) hl(Y(p.hard), col.dn, 1, [3, 3]);
            if (e.tp != null) hl(Y(e.tp), col.up, on ? 2.8 : 2);
            if (e.soft != null) hl(Y(e.soft), col.dn, on ? 2.8 : 2);
            hl(ye, col.tx, 1.2);
            // the words: at the right end of each line, and the trade with its $ now at the start
            cx.font = `700 ${ph ? 10 : 11}px "Segoe UI", system-ui, sans-serif`;
            // right: x is the pill's right edge (it may run out of a narrow box to the left); else its left edge, or just left of the box when the box is too narrow
            const pill = (x, y, text, bg, right) => { const w = cx.measureText(text).width + 12; let x0 = right ? x - w : xb - xa > w + 8 ? x : xa - w - 4; x0 = Math.max(L + 2, x0); cx.fillStyle = bg; roundRect(x0, y - 9, w, 18, 5); cx.fill(); cx.fillStyle = '#fff'; cx.textAlign = 'left'; cx.textBaseline = 'middle'; cx.fillText(text, x0 + 6, y + 0.5); };
            const up = e.tp != null && Y(e.tp) < ye;
            const slTxt = e.soft != null ? (ph ? `SL ${signed(posGain(p, e.soft))}` : `Your stop ${fp(e.soft)} · ${signed(posGain(p, e.soft))}`) : '';
            const slY = e.soft != null ? Y(e.soft) + (up ? 12 : -12) : NaN, slW = slTxt ? cx.measureText(slTxt).width + 12 : 0;
            if (slTxt) pill(xb - 4, slY, slTxt, col.dn, true);
            const pk = posK(p, e), pkT = Number.isFinite(pk) ? ` · 1:${pk.toFixed(1)}` : '';
            if (e.tp != null) pill(xb - 4, Y(e.tp) + (up ? -12 : 12), ph ? `TP ${signed(posGain(p, e.tp))}${pkT}` : `Target ${fp(e.tp)} · ${signed(posGain(p, e.tp))}${pkT}`, col.up, true);
            if (p.hard != null && !ph) {               // the protective stop's words: under / over its line, or beside your stop's pill when the two lines are close
                cx.font = `600 10.5px "Segoe UI", system-ui, sans-serif`; cx.fillStyle = col.dn; cx.textAlign = 'right';
                const ht = `protective ${fp(p.hard)}`, yh = Y(p.hard), hw = cx.measureText(ht).width;
                if (!(Math.abs(yh + (up ? 8.5 : -8.5) - slY) < 18)) { cx.textBaseline = up ? 'top' : 'bottom'; cx.fillText(ht, xb - 4, yh + (up ? 3 : -3)); }
                else if (xb - 12 - slW - hw >= L + 4) { cx.textBaseline = 'middle'; cx.fillText(ht, xb - 12 - slW, slY + 0.5); }
            }
            cx.font = `700 ${ph ? 10 : 11}px "Segoe UI", system-ui, sans-serif`;
            pill(xa + 4, ye + (up ? 12 : -12), `${sell ? 'SELL' : 'BUY'} ${p.volume} · ${signed(p.profit)}`, p.profit >= 0 ? col.up : col.dn, false);
            if (on) for (const v of [e.soft, e.tp]) if (v != null) { cx.fillStyle = col.bg; cx.strokeStyle = col.ac; cx.lineWidth = 2; cx.beginPath(); cx.arc((xa + xb) / 2, Y(v), ph ? 8 : 6, 0, Math.PI * 2); cx.fill(); cx.stroke(); }
        }
        cx.restore();
    }

    /** A trade being set up from Buy / Sell (no box): your stop and target as dashed lines across the chart, to drag. */
    function drawQuick() {
        if (!quick || !ticket || ticket.rrId !== QUICK) return;
        const { Y, L, R, T, B } = G, q = ticket.q, ph = G.W < 600;
        cx.save(); cx.beginPath(); cx.rect(L, T, R - L, B - T); cx.clip();
        const one = (v, c, text) => {
            if (v == null || !Number.isFinite(v)) return;
            const y = Math.round(Y(v)) + 0.5;
            cx.strokeStyle = c; cx.lineWidth = 2; cx.setLineDash([6, 4]); cx.beginPath(); cx.moveTo(L, y); cx.lineTo(R, y); cx.stroke(); cx.setLineDash([]);
            cx.font = `700 ${ph ? 10 : 11}px "Segoe UI", system-ui, sans-serif`;
            const w = cx.measureText(text).width + 12, x0 = Math.max(L + 2, R - w - 6);
            cx.fillStyle = c; roundRect(x0, y - 9, w, 18, 5); cx.fill(); cx.fillStyle = '#fff'; cx.textAlign = 'left'; cx.textBaseline = 'middle'; cx.fillText(text, x0 + 6, y + 0.5);
            cx.fillStyle = col.bg; cx.strokeStyle = c; cx.lineWidth = 2; cx.beginPath(); cx.arc(L + (R - L) * 0.45, y, ph ? 8 : 6, 0, Math.PI * 2); cx.fill(); cx.stroke();
        };
        one(quick.sl, col.dn, `${ph ? 'SL' : 'Your stop'} ${fp(quick.sl)}${q && q.soft_usd != null ? ` · −${money(q.soft_usd)}` : ''}`);
        one(quick.tp, col.up, `${ph ? 'TP' : 'Target'} ${fp(quick.tp)}${q && q.tp_usd != null ? ` · +${money(q.tp_usd)}` : ''}`);
        cx.restore();
    }

    function drawMacd(i0, i1, X, L, R, MT, MB, AX, phone) {
        if (!macd) return;
        cx.strokeStyle = col.bd; cx.lineWidth = 1; cx.beginPath(); cx.moveTo(L, MT - 3.5); cx.lineTo(R + AX, MT - 3.5); cx.stroke();
        let amp = 0;
        for (let i = i0; i <= i1; i++) amp = Math.max(amp, Math.abs(macd.main[i] || 0), Math.abs(macd.sig[i] || 0));
        const U = macdUsual(), hLine = setup && setup.S.h > 0 ? setup.S.h : 0, lvl = hLine && U > 0 ? (hLine / 100) * U : 0;
        amp = Math.max(amp, lvl * 1.15) || 1;                       // the height lines always fit in the panel
        const mid = (MT + MB) / 2, k = (MB - MT) / 2 - 6, Y = (v) => mid - (v / amp) * k;
        cx.strokeStyle = col.grid; cx.beginPath(); cx.moveTo(L, Math.round(mid) + 0.5); cx.lineTo(R, Math.round(mid) + 0.5); cx.stroke();
        if (lvl) {                                                   // your MACD height line, above and below 0
            cx.save(); cx.setLineDash([5, 4]); cx.strokeStyle = col.mut; cx.lineWidth = 1; cx.globalAlpha = 0.85;
            for (const v of [lvl, -lvl]) { const y = Math.round(Y(v)) + 0.5; cx.beginPath(); cx.moveTo(L, y); cx.lineTo(R, y); cx.stroke(); }
            cx.restore();
        }
        const bw = Math.max(1, G.bw * 0.68);
        for (let i = i0; i <= i1; i++) {
            const v = macd.main[i], pv = macd.main[i - 1];
            const grow = i > 0 && Math.abs(v) > Math.abs(pv);
            cx.fillStyle = v >= 0 ? col.up : col.dn; cx.globalAlpha = grow ? 0.95 : 0.5;
            const x = X(i + 0.5), y = Y(v);
            cx.fillRect(Math.round(x - bw / 2), Math.min(y, mid), Math.max(1, Math.round(bw)), Math.max(1, Math.abs(y - mid)));
        }
        cx.globalAlpha = 1;
        drawDivMacd(X, Y, L, R, MT, MB);
        cx.strokeStyle = col.amber; cx.lineWidth = 1.4; cx.beginPath();
        for (let i = i0; i <= i1; i++) { const x = X(i + 0.5), y = Y(macd.sig[i]); if (i === i0) cx.moveTo(x, y); else cx.lineTo(x, y); }
        cx.stroke();
        const v = macd.main[bars.length - 1], pv = macd.main[bars.length - 2];
        cx.font = `600 ${phone ? 10.5 : 11}px "Segoe UI", system-ui, sans-serif`; cx.textAlign = 'left'; cx.textBaseline = 'top'; cx.fillStyle = col.mut;
        const hNow = U > 0 ? Math.round((Math.abs(v) / U) * 100) : null, short = hLine && hNow != null && hNow < hLine;
        const head = `MACD 12 26 9  ${v >= 0 ? 'over' : 'under'} 0 · ${Math.abs(v) > Math.abs(pv) ? 'rising' : 'fading'}${hNow != null ? ` · height ${hNow}%` : ''}`;
        cx.fillText(head, L + 6, MT + 2);
        if (short) { const w = cx.measureText(head).width; cx.fillStyle = col.amber; cx.fillText(phone ? ' short' : ' · short, under your line', L + 6 + w, MT + 2); }
        if (lvl) {                                                   // the line's name, at its right end
            cx.font = `600 ${phone ? 9.5 : 10}px "Segoe UI", system-ui, sans-serif`; cx.fillStyle = col.mut; cx.textAlign = 'right'; cx.textBaseline = 'bottom';
            const yl = Y(lvl) - 2;
            if (yl > MT + 16) cx.fillText(`height ${hLine}%`, R - 6, yl);
            cx.textAlign = 'left';
        }
        cx.fillStyle = col.bg; cx.fillRect(R, MT - 3, AX, MB - MT + 3);
        cx.strokeStyle = col.bd; cx.beginPath(); cx.moveTo(R + 0.5, MT); cx.lineTo(R + 0.5, MB); cx.stroke();
        cx.fillStyle = col.mut; cx.textBaseline = 'middle'; cx.font = `${phone ? 10 : 10.5}px ui-monospace, Consolas, monospace`;
        cx.fillText(v.toFixed(Math.abs(v) < 1 ? 3 : 2), R + 6, Math.max(MT + 8, Math.min(MB - 8, Y(v))));
    }

    /** This market's MACD cross of this hour (the Setup tab's), marked under its candle in the MACD panel: ▲ bars above, ▼ below. */
    function drawSetupMark(X, L, R, MT, MB, phone) {
        if (!setup || !liveMode) return;
        const m = setup.M.get(sym), x = m && setup.active(m);
        if (!x || x.t < setup.hourOf(setup.nowS())) return;
        const g = setup.G, i = g >= tf ? idxOfT(x.t) + g / tf / 2 : Math.floor(idxOfT(x.t)) + 0.5, cxp = X(i);
        if (cxp < L + 4 || cxp > R - 4) return;
        const up = x.side > 0, c = up ? col.up : col.dn, y = up ? MB - 5 : MT + 5, s = phone ? 6 : 7;
        cx.fillStyle = c; cx.globalAlpha = x.forming ? 0.55 : 1;
        cx.beginPath();
        if (up) { cx.moveTo(cxp, y - s * 1.6); cx.lineTo(cxp - s, y); cx.lineTo(cxp + s, y); }
        else { cx.moveTo(cxp, y + s * 1.6); cx.lineTo(cxp - s, y); cx.lineTo(cxp + s, y); }
        cx.closePath(); cx.fill(); cx.globalAlpha = 1;
        const w = setup.where(m), pct = w.chance != null ? Math.round(w.chance * 100) : null;
        const ht = x.h != null ? ` · MACD ${x.h}%${setup.tall(x) ? '' : ' short'}` : '';
        const lab = phone ? `${setup.TFN[g]} cross${x.forming ? ' forming' : ''}${pct != null ? ` · ${pct}%` : ''}${ht}`
            : `${setup.TFN[g]} cross${x.forming ? ' forming' : ''}${pct != null ? ` · ${pct}% new ${up ? 'high' : 'low'}` : ''}${ht}`;
        cx.font = `700 ${phone ? 10 : 10.5}px "Segoe UI", system-ui, sans-serif`; cx.fillStyle = c; cx.textBaseline = 'middle'; cx.textAlign = 'left';
        const tw = cx.measureText(lab).width;
        let x0 = cxp + s + 4;                                     // right of the arrow; else left of it; always inside the chart
        if (x0 + tw > R - 4) x0 = cxp - s - 4 - tw;
        x0 = Math.max(L + 4, Math.min(R - 4 - tw, x0));
        cx.fillText(lab, x0, up ? y - s * 0.8 : y + s * 0.8);
    }

    function axisTag(R, y, text, bg, fg, AX) {
        cx.font = `600 ${G.W < 600 ? 10.5 : 11}px ui-monospace, Consolas, monospace`;
        cx.fillStyle = bg; roundRect(R + 2, y - 9, AX - 4, 18, 4); cx.fill();
        cx.fillStyle = fg; cx.textAlign = 'left'; cx.textBaseline = 'middle'; cx.fillText(text, R + 6, y + 0.5);
    }
    function tag(x, y, text, c, align, on) {
        cx.font = `600 ${G.W < 600 ? 10.5 : 11}px "Segoe UI", system-ui, sans-serif`;
        const w = cx.measureText(text).width + 12;
        cx.fillStyle = on ? c : col.bg; roundRect(x, y - 9, w, 18, 5); cx.fill();
        cx.strokeStyle = c; cx.lineWidth = 1; roundRect(x + 0.5, y - 8.5, w - 1, 17, 5); cx.stroke();
        cx.fillStyle = on ? '#fff' : c; cx.textAlign = 'left'; cx.textBaseline = 'middle'; cx.fillText(text, x + 6, y + 0.5);
    }
    function roundRect(x, y, w, h, r) { cx.beginPath(); cx.moveTo(x + r, y); cx.arcTo(x + w, y, x + w, y + h, r); cx.arcTo(x + w, y + h, x, y + h, r); cx.arcTo(x, y + h, x, y, r); cx.arcTo(x, y, x + w, y, r); cx.closePath(); }
    function niceStep(raw) { const p = 10 ** Math.floor(Math.log10(raw)), f = raw / p; return (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * p; }
    function decimalsFor(step) { return Math.max(0, -Math.floor(Math.log10(step) + 1e-9)); }

    window.addEventListener('resize', () => { dirty = true; });
    new ResizeObserver(() => { dirty = true; }).observe(el('chart-wrap'));

    // ---------------------------------------------------------------- pointer: pan, pinch, tools, drag handles
    let hover = null, drag = null, lastPointerType = 'mouse', holdTimer = null;
    const pts = new Map();
    const pos = (e) => { const r = cv.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    const touchSlop = (e) => (e.pointerType === 'touch' ? 14 : 8);

    /** Where a tap lands: the candle under it, and with the magnet on its nearest open/high/low/close when that is close. */
    function snapAt(x, y, slop) {
        const i = Math.floor(G.IX(x)), raw = G.P(y);
        if (!bars.length) return { t: 0, price: raw, snapped: false };
        const ic = Math.max(0, Math.min(bars.length - 1, i)), t = i > bars.length - 1 ? tOfIdx(i) : bars[ic].t;
        if (!magnet || i < 0 || i > bars.length - 1) return { t, price: raw, snapped: false };
        let best = null;
        for (let k = Math.max(0, ic - 1); k <= Math.min(bars.length - 1, ic + 1); k++) {
            const b = bars[k];
            for (const p of ctype === 'line' ? [b.c] : [b.h, b.l, b.o, b.c]) { const d = Math.abs(G.Y(p) - y) + (k === ic ? 0 : 6); if (!best || d < best.d) best = { d, p, t: b.t }; }
        }
        const reach = Math.max(14, slop * 2.2);
        return best && best.d <= reach ? { t: best.t, price: best.p, snapped: true } : { t, price: raw, snapped: false };
    }

    function hitTest(x, y, slop) {
        if (!G) return null;
        if (quick && ticket && ticket.rrId === QUICK && x >= G.L && x <= G.R) {     // a Buy / Sell being set up: its stop and target lines
            for (const part of ['sl', 'tp']) if (quick[part] != null && Math.abs(y - G.Y(quick[part])) <= slop) return { kind: 'quick', id: QUICK, part };
        }
        for (const p of nmPositions(sym)) {             // your open trades first: their stop and target lines drag
            const g = posGeo(p);
            if (!g || x < g.xa - slop || x > g.xb + slop) continue;
            const e = posNow(p);
            if (e.soft != null && Math.abs(y - G.Y(e.soft)) <= slop) return { kind: 'pos', id: p.ticket, part: 'soft' };
            if (e.tp != null && Math.abs(y - G.Y(e.tp)) <= slop) return { kind: 'pos', id: p.ticket, part: 'tp' };
            if (Math.abs(y - G.Y(p.price_open)) <= slop) return { kind: 'pos', id: p.ticket, part: 'open' };
        }
        for (const r of hide.rr ? [] : (rr[sym] || []).slice().reverse()) {
            const xa = G.X(idxOfT(r.t0)), xb = G.X(idxOfT(r.t1)), ye = G.Y(r.entry), yt = G.Y(r.tp), ys = G.Y(r.sl);
            const top = Math.min(yt, ys), bot = Math.max(yt, ys);
            if (x < xa - slop || x > xb + slop || y < top - slop || y > bot + slop) continue;
            if (Math.abs(x - xb) <= slop && Math.abs(y - ye) <= slop * 1.6) return { kind: 'rr', id: r.id, part: 'right' };
            if (Math.abs(y - yt) <= slop) return { kind: 'rr', id: r.id, part: 'tp' };
            if (Math.abs(y - ys) <= slop) return { kind: 'rr', id: r.id, part: 'sl' };
            if (Math.abs(y - ye) <= slop) return { kind: 'rr', id: r.id, part: 'entry' };
            return { kind: 'rr', id: r.id, part: 'move' };
        }
        for (const f of hide.fifty ? [] : (fibs[sym] || []).slice().reverse()) {
            const xA = G.X(idxOfT(f.t1) + 0.5), xB = G.X(idxOfT(f.t2) + 0.5), xa = Math.min(xA, xB), xr = G.X(idxOfT(f.tR) + 0.5);
            const y1 = G.Y(f.p1), y2 = G.Y(f.p2), ym = G.Y((f.p1 + f.p2) / 2), near = (x0, y0) => Math.hypot(x - x0, y - y0) <= slop * 1.5;
            if (near(xA, y1)) return { kind: 'fib', id: f.id, part: 'a' };
            if (near(xB, y2)) return { kind: 'fib', id: f.id, part: 'b' };
            if (near(xr, ym)) return { kind: 'fib', id: f.id, part: 'right' };
            if (x >= xa - slop && x <= xr + slop && [y1, y2, ym].some((yy) => Math.abs(y - yy) <= slop)) return { kind: 'fib', id: f.id, part: 'move' };
        }
        for (const ln of hide.lines ? [] : (lines[sym] || []).slice().reverse()) {
            if (ln.kind === 'vline') {
                if (Math.abs(x - G.X(idxOfT(ln.t) + 0.5)) <= slop && y >= G.T && y <= G.MB) return { kind: 'line', id: ln.id, part: 'move' };
                continue;
            }
            if (ln.kind === 'trend') {
                const g = trendGeo(ln);
                if (Math.hypot(x - g.hA.x, y - g.hA.y) <= slop * 1.5) return { kind: 'line', id: ln.id, part: 'a' };
                if (Math.hypot(x - g.hB.x, y - g.hB.y) <= slop * 1.5) return { kind: 'line', id: ln.id, part: 'b' };
                if (segDist(x, y, g.xa, g.ya, g.xe, g.ye) <= slop) return { kind: 'line', id: ln.id, part: 'move' };
                continue;
            }
            const isH = ln.kind === 'hline', xa = isH ? G.L : G.X(idxOfT(ln.t) + 0.5), y0 = G.Y(ln.price);
            if (Math.abs(y - y0) > slop || x < xa - slop || x > G.R) continue;
            return { kind: 'line', id: ln.id, part: !isH && Math.abs(x - xa) <= slop * 1.6 ? 'start' : 'move' };
        }
        for (const a of hide.alerts ? [] : alerts) {
            if (a.sym !== sym || a.hit) continue;
            if (Math.abs(y - G.Y(a.price)) <= slop && x < G.R) return { kind: 'alert', id: a.id, part: 'price' };
        }
        return null;
    }

    cv.addEventListener('pointerdown', (e) => {
        cv.setPointerCapture(e.pointerId);
        const p = pos(e);
        lastPointerType = e.pointerType;
        pts.set(e.pointerId, p);
        clearTimeout(holdTimer);
        if (pts.size === 2) { if (drag && drag.kind === 'cross' && drag.temp) cross = null; const [a, b] = [...pts.values()]; drag = { kind: 'pinch', d0: Math.hypot(a.x - b.x, a.y - b.y), n0: view.n, mid: (a.x + b.x) / 2 }; return; }
        if (!G || !view) return;
        // the time axis: drag sideways to stretch or squeeze the candles (anchored at the right edge)
        if (p.y > G.MB && p.x < G.R) { drag = { kind: 'tscale', x0: p.x, y0: p.y, n0: view.n, r0: view.right, moved: false }; return; }
        // the price scale: Auto puts it back; dragging the prices up or down stretches or squeezes the chart
        const ab = G.autoBtn;
        if (ab && p.x >= ab.x && p.x <= ab.x + ab.w && p.y >= ab.y && p.y <= ab.y + ab.h) { resetY(); return; }
        if (p.x > G.R && p.y < G.B) { drag = { kind: 'yscale', x0: p.x, y0: p.y, k0: yk, moved: false }; return; }
        if (e.shiftKey && e.pointerType === 'mouse' && !tool) setTool('measure');   // Shift + click measures, like TradingView
        if (tool === 'measure') {
            const first = !measure || measure.done || measure.sym !== sym, a = first ? snapAt(p.x, p.y, touchSlop(e)) : measure.a;
            if (first) measure = { sym, a, b: a, done: false };
            drag = { kind: 'measure-new', x0: p.x, y0: p.y, moved: false, first }; dirty = true; return;
        }
        if (tool === 'trend') {
            const first = !trendDraft, a = first ? snapAt(p.x, p.y, touchSlop(e)) : trendDraft.a;
            if (first) trendDraft = { a, b: a };
            drag = { kind: 'trend-new', x0: p.x, y0: p.y, moved: false, first }; dirty = true; return;
        }
        if (tool === 'fifty') {
            const first = !fibDraft, a = first ? snapAt(p.x, p.y, touchSlop(e)) : fibDraft.a;
            if (first) fibDraft = { a, b: a };
            drag = { kind: 'fib-new', x0: p.x, y0: p.y, moved: false, first }; dirty = true; return;
        }
        if (tool) { drag = { kind: 'tap', x0: p.x, y0: p.y, moved: false }; return; }
        if (crossOn && e.pointerType !== 'mouse') { cross = p; drag = { kind: 'cross', x0: p.x, y0: p.y, moved: false }; dirty = true; return; }
        const hit = hitTest(p.x, p.y, touchSlop(e));
        if (hit && hit.kind === 'quick') { drag = { kind: 'edit', hit, x0: p.x, y0: p.y, moved: false, slop: touchSlop(e), snap: null }; dirty = true; return; }
        if (hit) {
            if (!sel || sel.id !== hit.id) { sel = { kind: hit.kind, id: hit.id }; renderSel(); }
            const r = hit.kind === 'rr' ? (rr[sym] || []).find((z) => z.id === hit.id) : null;
            const a = hit.kind === 'alert' ? alerts.find((z) => z.id === hit.id) : null;
            const ln = hit.kind === 'line' ? (lines[sym] || []).find((z) => z.id === hit.id) : null;
            const fb = hit.kind === 'fib' ? (fibs[sym] || []).find((z) => z.id === hit.id) : null;
            if (hit.kind === 'pos') renderSel();
            drag = { kind: 'edit', hit, x0: p.x, y0: p.y, moved: false, slop: touchSlop(e), snap: r ? { ...r } : a ? { price: a.price } : ln ? { ...ln } : fb ? { ...fb } : null };
        } else {
            drag = { kind: 'pan', x0: p.x, y0: p.y, r0: view.right, s0: yShift, moved: false };
            // a finger held still for a moment shows the crosshair until it lifts
            if (e.pointerType !== 'mouse') holdTimer = setTimeout(() => { if (drag && drag.kind === 'pan' && !drag.moved) { drag = { kind: 'cross', x0: p.x, y0: p.y, moved: false, temp: true }; cross = p; dirty = true; try { navigator.vibrate && navigator.vibrate(12); } catch { /* none */ } } }, 450);
        }
        dirty = true;
    });
    cv.addEventListener('pointermove', (e) => {
        const p = pos(e);
        if (e.pointerType === 'mouse') {
            hover = p; dirty = true;
            if (tool === 'fifty' && fibDraft && !drag && G) fibDraft.b = snapAt(p.x, p.y, 8);
            if (tool === 'trend' && trendDraft && !drag && G) trendDraft.b = snapAt(p.x, p.y, 8);
            if (tool === 'measure' && measure && !measure.done && !drag && G) measure.b = snapAt(p.x, p.y, 8);
            if (G && !drag) {
                const ab = G.autoBtn, onAuto = ab && p.x >= ab.x && p.x <= ab.x + ab.w && p.y >= ab.y && p.y <= ab.y + ab.h;
                cv.style.cursor = onAuto ? 'pointer' : p.y > G.MB && p.x < G.R ? 'ew-resize' : p.x > G.R && p.y < G.B ? 'ns-resize' : tool ? 'crosshair' : 'default';
            }
        }
        if (!pts.has(e.pointerId)) return;
        pts.set(e.pointerId, p);
        if (!drag) return;
        if (drag.kind === 'pinch' && pts.size === 2) {
            const [a, b] = [...pts.values()], d = Math.hypot(a.x - b.x, a.y - b.y);
            if (drag.d0 > 0) { const n = drag.n0 * (drag.d0 / d), anchor = G.IX(drag.mid); view.right = anchor + (view.right - anchor) * (n / view.n); view.n = n; clampView(); dirty = true; }
            return;
        }
        if (drag.kind === 'cross') { cross = p; dirty = true; return; }
        if (drag.kind === 'tscale') { view.n = drag.n0 * Math.exp(-(p.x - drag.x0) / 160); view.right = drag.r0; clampView(); dirty = true; return; }
        if (drag.kind === 'yscale') { yk = Math.max(0.05, Math.min(20, drag.k0 * Math.exp((p.y - drag.y0) / 160))); dirty = true; return; }   // down = squeeze, up = stretch
        if (Math.hypot(p.x - drag.x0, p.y - drag.y0) > 6) { drag.moved = true; clearTimeout(holdTimer); }
        if (drag.kind === 'pan' && drag.moved) {
            view.right = drag.r0 - (p.x - drag.x0) / G.bw; clampView();
            if (!yAuto()) yShift = drag.s0 + (p.y - drag.y0) / (G.B - G.T);   // not auto: the chart moves up and down with your finger too
            dirty = true;
        }
        if (drag.kind === 'edit' && drag.moved) { applyEdit(drag, p); dirty = true; }
        if (drag.kind === 'fib-new' && drag.moved && fibDraft) { fibDraft.b = snapAt(p.x, p.y, touchSlop(e)); dirty = true; }
        if (drag.kind === 'trend-new' && drag.moved && trendDraft) { trendDraft.b = snapAt(p.x, p.y, touchSlop(e)); dirty = true; }
        if (drag.kind === 'measure-new' && drag.moved && measure) { measure.b = snapAt(p.x, p.y, touchSlop(e)); dirty = true; }
    });
    const end = (e) => {
        const p = pos(e);
        pts.delete(e.pointerId);
        if (!drag) return;
        clearTimeout(holdTimer);
        if (drag.kind === 'pinch') { if (!pts.size) drag = null; return; }
        if (drag.kind === 'cross') { if (drag.temp) cross = null; drag = null; dirty = true; return; }
        if (drag.kind === 'tscale') { drag = null; dirty = true; return; }
        if (drag.kind === 'yscale') { store.set('oo_yk', yk); drag = null; dirty = true; return; }
        if (drag.kind === 'measure-new') {
            if (measure && (drag.moved || !drag.first)) {
                measure.b = snapAt(p.x, p.y, lastPointerType === 'touch' ? 14 : 8); measure.done = true; setTool(null);
                flashHint('Tap the chart anywhere to clear the measure.');
            } else flashHint('Now tap where the measure ends.', true);
            drag = null; dirty = true; return;
        }
        if (drag.kind === 'trend-new') {
            if (trendDraft && (drag.moved || !drag.first)) finishTrend(trendDraft.a, snapAt(p.x, p.y, lastPointerType === 'touch' ? 14 : 8));
            else flashHint('Now tap where the trend line ends.', true);
            drag = null; dirty = true; return;
        }
        if (drag.kind === 'fib-new') {
            if (fibDraft && (drag.moved || !drag.first)) finishFib(fibDraft.a, snapAt(p.x, p.y, lastPointerType === 'touch' ? 14 : 8));
            else flashHint('Now tap the other end of the move: the low (or the high).', true);
            drag = null; dirty = true; return;
        }
        if (drag.kind === 'tap' && !drag.moved && tool) placeTool(p);
        else if (drag.kind === 'pan' && !drag.moved) { sel = null; measure = null; renderSel(); }
        else if (drag.kind === 'edit' && drag.moved) {
            if (drag.hit.kind === 'pos') { if (sel && sel.kind === 'pos' && sel.edit && sel.id === drag.hit.id) renderSel(); else commitPos(drag.hit); }   // with SL / TP open, a drag fills the boxes; Adjust sends
            else if (drag.hit.kind === 'quick') tkSoon();
            else if (drag.hit.kind === 'rr') saveRR(); else if (drag.hit.kind === 'line') saveLines(); else if (drag.hit.kind === 'fib') saveFibs(); else { writeAlerts(alerts); renderAlerts(); }
        }
        drag = null; dirty = true;
    };
    cv.addEventListener('pointerup', end);
    cv.addEventListener('pointercancel', end);
    cv.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') { hover = null; dirty = true; } });
    cv.addEventListener('wheel', (e) => {
        e.preventDefault();
        if (!G || !view) return;
        const p = pos(e), f = Math.exp(e.deltaY * 0.0015);
        if (p.x > G.R && p.y < G.B) { yk = Math.max(0.05, Math.min(20, yk * f)); store.set('oo_yk', yk); dirty = true; return; }   // the wheel on the prices: squeeze / stretch
        const anchor = G.IX(p.x), n = view.n * f;
        view.right = anchor + (view.right - anchor) * f; view.n = n; clampView(); dirty = true;
    }, { passive: false });
    cv.addEventListener('dblclick', (e) => { const p = pos(e); if (G && p.x > G.R && p.y < G.B) resetY(); else fit4h(); });   // on the prices: back to auto

    function applyEdit(d, p) {
        const price = G.P(p.y);
        if (d.hit.kind === 'quick') { if (quick) { quick[d.hit.part] = +price.toFixed(MK.get(sym).dp); renderTicket(); tkSoon(); } return; }
        if (d.hit.kind === 'pos') {                     // your stop stays on the losing side of the price, the target on the winning side
            const ps = nmPos(d.hit.id);
            if (!ps || d.hit.part === 'open') return;
            const q = qNow(), px = q ? q.price : bars[bars.length - 1].c, sell = ps.dir < 0, v = +price.toFixed(MK.get(sym).dp);
            if (!posEdit || posEdit.ticket !== ps.ticket) posEdit = { ticket: ps.ticket, soft: ps.soft, tp: ps.tp };
            if (d.hit.part === 'soft' && (sell ? v > px : v < px)) posEdit.soft = v;
            if (d.hit.part === 'tp' && (sell ? v < px : v > px)) posEdit.tp = v;
            return;
        }
        if (d.hit.kind === 'line') {
            const ln = (lines[sym] || []).find((z) => z.id === d.hit.id);
            if (!ln) return;
            if (ln.kind === 'vline') { ln.t = tOfIdx(Math.floor(G.IX(p.x))); renderSel(); return; }
            if (ln.kind === 'trend') {
                const s0 = d.snap, sn2 = snapAt(p.x, p.y, d.slop);
                if (d.hit.part === 'a') { ln.t1 = sn2.t; ln.p1 = sn2.price; }
                else if (d.hit.part === 'b') { ln.t2 = sn2.t; ln.p2 = sn2.price; }
                else { const dp = price - G.P(d.y0), dt = Math.round((p.x - d.x0) / G.bw) * tf; ln.p1 = s0.p1 + dp; ln.p2 = s0.p2 + dp; ln.t1 = s0.t1 + dt; ln.t2 = s0.t2 + dt; }
                renderSel(); return;
            }
            const sn = snapAt(p.x, p.y, d.slop);
            if (ln.kind === 'hline') ln.price = sn.price;
            else if (d.hit.part === 'start') { ln.t = sn.t; ln.price = sn.price; }
            else ln.price = snapAt(G.X(idxOfT(ln.t) + 0.5), p.y, d.slop).snapped && magnet ? snapAt(G.X(idxOfT(ln.t) + 0.5), p.y, d.slop).price : price;
            renderSel(); return;
        }
        if (d.hit.kind === 'fib') {
            const f = (fibs[sym] || []).find((z) => z.id === d.hit.id), s0 = d.snap;
            if (!f) return;
            const sn = snapAt(p.x, p.y, d.slop), part = d.hit.part;
            if (part === 'a') { f.t1 = sn.t; f.p1 = sn.price; }
            else if (part === 'b') { f.t2 = sn.t; f.p2 = sn.price; }
            else if (part === 'right') { const t = tOfIdx(Math.round(G.IX(p.x))); if (t > Math.max(f.t1, f.t2)) f.tR = t; }
            else { const dp = price - G.P(d.y0), dt = Math.round((p.x - d.x0) / G.bw) * tf; f.p1 = s0.p1 + dp; f.p2 = s0.p2 + dp; f.t1 = s0.t1 + dt; f.t2 = s0.t2 + dt; f.tR = s0.tR + dt; }
            if (f.tR <= Math.max(f.t1, f.t2)) f.tR = Math.max(f.t1, f.t2) + 5 * tf;
            renderSel(); return;
        }
        if (d.hit.kind === 'alert') {
            const a = alerts.find((z) => z.id === d.hit.id);
            if (!a) return;
            a.price = +price.toFixed(MK.get(sym).dp);
            const q = quotes.get(sym); if (q) a.dir = a.price > q.price ? 1 : -1;
            return;
        }
        const r = (rr[sym] || []).find((z) => z.id === d.hit.id), s = d.snap;
        if (!r) return;
        const part = d.hit.part;
        if (part === 'tp') { if (r.dir > 0 ? price > r.entry : price < r.entry) r.tp = price; }
        else if (part === 'sl') { if (r.dir > 0 ? price < r.entry : price > r.entry) r.sl = price; }
        else if (part === 'right') { const t = tOfIdx(Math.round(G.IX(p.x))); if (t > r.t0 + tf) r.t1 = t; }
        else {
            const dp = price - G.P(d.y0), dt = Math.round((p.x - d.x0) / G.bw) * tf;
            r.entry = s.entry + dp; r.tp = s.tp + dp; r.sl = s.sl + dp;
            if (part === 'move') { r.t0 = s.t0 + dt; r.t1 = s.t1 + dt; }
        }
        renderSel();
        if (ticket && ticket.rrId === r.id) tkSoon();
    }

    function placeTool(p) {
        if (!G) return;
        if (p.x > G.R || p.y > G.B || p.y < G.T) return;
        const price = G.P(p.y), m = MK.get(sym);
        if (tool === 'vline') {
            const ln = { id: `ln-${Date.now()}`, kind: 'vline', t: tOfIdx(Math.floor(G.IX(p.x))) };
            (lines[sym] = lines[sym] || []).push(ln); saveLines(); unhide('lines');
            sel = { kind: 'line', id: ln.id }; renderSel(); setTool(null);
            flashHint(`Vertical line at ${barTime(ln.t)}. It runs through the MACD too, so you can read both at that candle. Drag it sideways to move it.`);
            return;
        }
        if (tool === 'line' || tool === 'hline') {
            const sn = snapAt(p.x, p.y, lastPointerType === 'touch' ? 14 : 8);
            const ln = { id: `ln-${Date.now()}`, t: sn.t, price: sn.price, ...(tool === 'hline' ? { kind: 'hline' } : {}) };
            (lines[sym] = lines[sym] || []).push(ln); saveLines(); unhide('lines');
            sel = { kind: 'line', id: ln.id }; renderSel(); setTool(null);
            flashHint(`${ln.kind === 'hline' ? 'Horizontal line' : 'Line'} at ${fp(ln.price)}${sn.snapped ? ' (on the candle)' : ''}. Drag it to move it${ln.kind === 'hline' ? '' : ', or drag its dot to move where it starts'}.`);
            return;
        }
        if (tool === 'alert') {
            if (rp && rp.ready) { rpAlert(price); setTool(null); return; }   // replay: the alert watches the replay price
            const q = qNow(), last = q ? q.price : bars[bars.length - 1].c;
            const pr = +price.toFixed(m.dp);
            if (pr === +last.toFixed(m.dp)) { flashHint('That is the price now. Tap above or below it.'); return; }
            const a = { id: `${sym}-${Date.now()}`, sym, name: m.name, price: pr, dir: pr > last ? 1 : -1, dp: m.dp, t: Math.floor(nowS()), hit: null };
            alerts.push(a); writeAlerts(alerts); unhide('alerts');
            sel = { kind: 'alert', id: a.id };
            renderAlerts(); renderSel(); setTool(null);
            flashHint(`Alert set: ${m.name} ${a.dir > 0 ? 'rises to' : 'falls to'} ${fp(a.price)}. Tap Alert again for another.`);
            return;
        }
        // a risk-to-reward box: entry where you tapped, a stop about 2 average candles away, the target at 2R
        const n = Math.min(30, bars.length), avg = bars.slice(-n).reduce((s, b) => s + (b.h - b.l), 0) / n || price * 0.001;
        const dir = tool === 'long' ? 1 : -1, risk = avg * 2;
        const t0 = tOfIdx(Math.floor(G.IX(p.x)));
        const r = { id: `rr-${Date.now()}`, dir, t0, t1: t0 + Math.max(12, Math.round(view.n * 0.25)) * tf, entry: price, sl: price - dir * risk, tp: price + dir * 2 * risk };
        (rr[sym] = rr[sym] || []).push(r); saveRR(); unhide('rr');
        sel = { kind: 'rr', id: r.id }; renderSel(); setTool(null);
        flashHint('Drag the green line (target), the red line (stop), the middle line (entry) or the right edge.');
    }
    function saveRR() { store.set('oo_rr', rr); }
    function saveLines() { store.set('oo_lines', lines); }
    function saveFibs() { store.set('oo_fib', fibs); }
    function finishTrend(a, b) {
        if (!a || !b || a.t === b.t) { flashHint('Pick two different candles: tap where the trend line starts, then where it ends.', true); trendDraft = null; return; }
        const ln = { id: `ln-${Date.now()}`, kind: 'trend', t1: a.t, p1: a.price, t2: b.t, p2: b.price, ext: false };
        (lines[sym] = lines[sym] || []).push(ln); saveLines(); unhide('lines');
        trendDraft = null; sel = { kind: 'line', id: ln.id }; setTool(null); renderSel();
        flashHint('Trend line drawn. Drag a dot to move that end, or the line to move it all. "Extend right" runs it on past the last candle.');
    }
    function finishFib(a, b) {
        if (!a || !b || a.price === b.price) { flashHint('The two ends are at the same price. Tap the high and then the low.', true); fibDraft = null; return; }
        const f = { id: `fib-${Date.now()}`, t1: a.t, p1: a.price, t2: b.t, p2: b.price, tR: Math.max(a.t, b.t) + Math.max(10, Math.round(view.n * 0.2)) * tf };
        (fibs[sym] = fibs[sym] || []).push(f); saveFibs(); unhide('fifty');
        fibDraft = null; sel = { kind: 'fib', id: f.id }; setTool(null); renderSel();
        flashHint(`50% at ${fp((f.p1 + f.p2) / 2)}. Drag the right dot to stretch it. A candle forming above the 50% = potential bullish, below = potential bearish.`);
    }

    // the bar under the chart for what is selected. It is built once for each thing (and way of setting the target); after
    // that only its words, and the boxes you are not typing in, change: a tap or a half-typed number is never lost to a refresh.
    let rrMode = store.get('oo_rrmode', 'rr') === 'pct' ? 'pct' : 'rr';    // the target by R:R (1 : k) or by % (risk % → target %)
    const num = (s) => (String(s).trim() === '' ? NaN : Number(String(s).trim().replace(',', '.')));
    const rrK = (r) => Math.abs(r.tp - r.entry) / Math.abs(r.entry - r.sl);
    const boxRisk = (r) => (Number.isFinite(r.risk) ? r.risk : nm.st ? nm.st.settings.risk : 1);   // the % of the balance this box risks
    const setK = (r, k) => { r.tp = r.entry + r.dir * k * Math.abs(r.entry - r.sl); };
    const bal = () => (nm.st && nm.st.balance > 0 ? nm.st.balance : NaN);
    const posGain = (p, v) => p.dir * (v - p.price_open) * p.volume;       // $ at that price (all ten pay $1 per 1.00 per lot): + made, − lost
    /** An open trade's R:R from its entry: target distance ÷ stop distance. NaN when there is no target, or the stop or target is past the entry. */
    function posK(p, e) {
        const risk = e.soft != null ? p.dir * (p.price_open - e.soft) : NaN, gain = e.tp != null ? p.dir * (e.tp - p.price_open) : NaN;
        return risk > 0 && gain > 0 ? gain / risk : NaN;
    }
    const kTxt = (k, d = 2) => (Number.isFinite(k) ? `1 : ${k.toFixed(d)}` : '');
    const PK_BTNS = '<button data-a="pk1">1:1</button><button data-a="pk2">1:2</button><button data-a="pk3">1:3</button>';
    /** A number into a box, unless you are typing in it or it already says the same to the shown decimals. */
    function setIn(inp, v, prec, plain) {
        if (!inp || inp === document.activeElement) return;
        const ok = v != null && Number.isFinite(v), cur = num(inp.value);
        if (!ok) { if (inp.value !== '') inp.value = ''; return; }
        if (Number.isFinite(cur) && Math.abs(cur - v) < 0.5 * 10 ** -prec) return;
        inp.value = plain ? String(+v.toFixed(prec)) : v.toFixed(prec);
    }
    const MSEG = () => `<span class="mseg"><button data-a="m-rr"${rrMode === 'rr' ? ' class="on"' : ''}>R:R</button><button data-a="m-pct"${rrMode === 'pct' ? ' class="on"' : ''}>%</button></span>`;
    const qIn = (f, before, after) => `<label>${before}<input class="q" type="number" step="0.1" min="0" inputmode="decimal" data-f="${f}">${after}</label>`;
    function setRRMode(m) { rrMode = m; store.set('oo_rrmode', m); renderSel(); }
    function renderSel() {
        const bar = el('sel-bar');
        if (posEdit && posEdit.form && !(sel && sel.kind === 'pos' && sel.edit && sel.id === posEdit.ticket)) { posEdit = null; dirty = true; }
        const off = () => { sel = null; bar.hidden = true; bar.dataset.k = ''; };
        if (!sel) { off(); return; }
        const dp = MK.get(sym).dp;
        const build = (key, html) => { if (bar.dataset.k !== key) { bar.innerHTML = html; bar.dataset.k = key; } };
        const say = (t) => { const s = bar.querySelector('[data-t]'); if (s && s.textContent !== t) s.textContent = t; };
        const box = (f) => bar.querySelector(`[data-f="${f}"]`);
        if (sel.kind === 'pos') {                       // an open trade: what it is making now; SL / TP to change them; Close
            const p = nmPos(sel.id);
            if (!p && !nm.st && sel.edit) { bar.hidden = true; return; }     // the bridge missed a beat: keep what you typed until it is back
            if (!p) { off(); return; }
            const head =`${nm.st && !nm.st.demo ? 'LIVE · ' : ''}${p.dir < 0 ? 'Sell' : 'Buy'} ${p.volume} lots · ${signed(p.profit)}`;
            const px = pxNow(), touched = (e) => (e.soft == null && e.tp == null ? ''     // the chance each line is touched before the hour ends
                : ` · touched by ${hhmm(hourEndS())}: ${e.soft != null ? `stop ${inTen(touchP(p.dir * (px - e.soft)))}` : ''}${e.soft != null && e.tp != null ? ', ' : ''}${e.tp != null ? `target ${inTen(touchP(p.dir * (e.tp - px)))}` : ''}`);
            if (!sel.edit) {
                build(`pos|${p.ticket}`, `<span data-t></span><button class="trade" data-a="pedit" title="Change the R:R, your stop and the target">Edit R:R</button>${PK_BTNS}<button class="del" data-a="close">Close trade</button>`);
                const k = posK(p, posNow(p));
                say(`${head}${Number.isFinite(k) ? ` · R:R ${kTxt(k)}` : ''} · your stop ${fp(posNow(p).soft)}${posNow(p).tp != null ? ` · target ${fp(posNow(p).tp)}` : ''}${touched(posNow(p))}`);
            } else {
                if (!posEdit || posEdit.ticket !== p.ticket) posEdit = { ticket: p.ticket, soft: p.soft, tp: p.tp, form: true };
                posEdit.form = true;
                const e = posEdit, b = bal();
                build(`pos-edit|${p.ticket}|${rrMode}`, '<span data-t></span>'
                    + '<label>Stop<input type="number" step="any" inputmode="decimal" data-f="psl"></label>'
                    + '<label>Target<input type="number" step="any" inputmode="decimal" data-f="ptp" placeholder="none"></label>'
                    + MSEG() + (rrMode === 'rr' ? qIn('pk', '1 :', '') + PK_BTNS : qIn('psp', 'Risk', '%') + qIn('pgp', 'Target', '%'))
                    + '<button class="trade" data-a="adjust">Adjust</button><button data-a="pcancel">Cancel</button><span class="err" data-err></span>');
                const at = (v, none) => { if (v == null) return none; const g = posGain(p, v); return `${signed(g)}${Number.isFinite(b) ? ` (${g < 0 ? "−" : "+"}${Math.abs(g / b * 100).toFixed(1)}%)` : ''}`; };
                say(`${head} · at your stop ${at(e.soft, 'no stop')} · at the target ${at(e.tp, 'no target')}${touched(e)}`);
                const risk = e.soft != null ? p.dir * (p.price_open - e.soft) : NaN;
                setIn(box('psl'), e.soft, dp); setIn(box('ptp'), e.tp, dp);
                setIn(box('pk'), e.tp != null && risk > 0 && p.dir * (e.tp - p.price_open) > 0 ? p.dir * (e.tp - p.price_open) / risk : NaN, 2, true);   // blank when the stop or target is past the entry
                setIn(box('psp'), e.soft != null && b > 0 ? -posGain(p, e.soft) / b * 100 : NaN, 2, true);
                setIn(box('pgp'), e.tp != null && b > 0 ? posGain(p, e.tp) / b * 100 : NaN, 2, true);
            }
            bar.hidden = false; return;
        }
        if (sel.kind === 'rr') {
            const r = (rr[sym] || []).find((z) => z.id === sel.id);
            if (!r) { off(); return; }
            const k = rrK(r);
            if (sel.edit) {
                build(`rr-edit|${r.id}`, '<label>Entry<input type="number" step="any" data-f="entry"></label><label>Stop<input type="number" step="any" data-f="sl"></label><label>Target<input type="number" step="any" data-f="tp"></label><button data-a="save">Save</button><button data-a="cancel">Cancel</button><span class="err" data-err></span>');
                setIn(box('entry'), r.entry, dp); setIn(box('sl'), r.sl, dp); setIn(box('tp'), r.tp, dp);
            } else {
                build(`rr|${r.id}|${rrMode}`, '<span data-t></span><button class="trade" data-a="trade">Trade</button>' + MSEG()
                    + (rrMode === 'rr' ? qIn('k', '1 :', '') + '<button data-a="r2">1:2</button><button data-a="r3">1:3</button>' : qIn('rp', 'Risk', '%') + qIn('gp', 'Target', '%'))
                    + '<button data-a="flip">Flip</button><button data-a="edit">Edit</button><button class="del" data-a="del">Delete</button>');
                say(`${r.dir > 0 ? 'Long' : 'Short'}${rrMode === 'pct' ? ` · 1 : ${k.toFixed(2)}` : ''} · stop ${fp(Math.abs(r.entry - r.sl))}`);
                setIn(box('k'), k, 2, true); setIn(box('rp'), boxRisk(r), 2, true); setIn(box('gp'), boxRisk(r) * k, 2, true);
            }
        } else if (sel.kind === 'line') {
            const ln = (lines[sym] || []).find((z) => z.id === sel.id);
            if (!ln) { off(); return; }
            if (ln.kind === 'vline') {
                build(`vline|${ln.id}`, '<span data-t></span><button class="del" data-a="del">Delete</button>');
                say(`Vertical line · ${barTime(ln.t)}`);
            } else if (ln.kind === 'trend') {
                build(`trend|${ln.id}|${ln.ext ? 1 : 0}`, `<span data-t></span><button data-a="ext">${ln.ext ? 'Stop at the end' : 'Extend right'}</button><button class="del" data-a="del">Delete</button>`);
                const g = G ? trendGeo(ln) : null, il = bars.length - 0.5, now = g && (ln.ext ? il >= g.ia : il >= g.ia && il <= g.ib) && g.ib > g.ia ? g.at(il) : NaN;
                say(`Trend line · ${fp(Math.min(ln.t1, ln.t2) === ln.t1 ? ln.p1 : ln.p2)} → ${fp(Math.min(ln.t1, ln.t2) === ln.t1 ? ln.p2 : ln.p1)}${Number.isFinite(now) ? ` · at the last candle ${fp(now)}` : ''}`);
            } else {
                build(`line|${ln.id}`, '<span data-t></span><button data-a="alert">Alert here</button><button class="del" data-a="del">Delete</button>');
                say(`${ln.kind === 'hline' ? 'Horizontal line' : 'Line'} · ${fp(ln.price)}`);
            }
        } else if (sel.kind === 'fib') {
            const f = (fibs[sym] || []).find((z) => z.id === sel.id);
            if (!f) { off(); return; }
            build(`fib|${f.id}`, '<span data-t></span><button data-a="alert">Alert at 50%</button><button class="del" data-a="del">Delete</button>');
            say(`50% · ${fp((f.p1 + f.p2) / 2)}`);
        } else {
            const a = alerts.find((z) => z.id === sel.id);
            if (!a || a.hit) { off(); return; }
            build(`alert|${a.id}`, '<span data-t></span><button class="del" data-a="del">Delete</button>');
            say(`Alert · ${a.dir > 0 ? 'rises to' : 'falls to'} ${fp(a.price)}`);
        }
        bar.hidden = false;
    }
    el('sel-bar').addEventListener('keydown', (e) => { if (e.key === 'Enter') el('sel-bar').querySelector('[data-a="save"]')?.click(); e.stopPropagation(); });
    // typing a ratio or a %: the target (and on an open trade, the stop) moves as you type; nothing is sent to MT5 until Adjust
    el('sel-bar').addEventListener('input', (e) => {
        const f = e.target.dataset && e.target.dataset.f;
        if (!f || !sel) return;
        const v = num(e.target.value), dp = MK.get(sym).dp;
        if (sel.kind === 'rr' && !sel.edit) {
            const r = (rr[sym] || []).find((z) => z.id === sel.id);
            if (!r || !Number.isFinite(v)) return;
            if (f === 'k') { if (!(v > 0)) return; setK(r, v); }
            else if (f === 'rp') {                       // a new risk %: the target % you typed stays, so the target moves
                if (v < 0.05 || v > 10) return;
                const want = boxRisk(r) * rrK(r); r.risk = v; setK(r, want / v);
                if (ticket && ticket.rrId === r.id) { ticket.risk = v; setIn(el('tk-risk'), v, 2, true); }
            } else if (f === 'gp') { if (!(v > 0)) return; setK(r, v / boxRisk(r)); }
            else return;
            saveRR(); renderSel(); dirty = true;
            if (ticket && ticket.rrId === r.id) tkSoon();
            return;
        }
        if (sel.kind === 'pos' && sel.edit && posEdit && posEdit.ticket === sel.id) {
            const p = nmPos(sel.id), b = bal();
            if (!p) return;
            if (f === 'psl') { if (!Number.isFinite(v)) return; posEdit.soft = v; }
            else if (f === 'ptp') { if (e.target.value.trim() === '') posEdit.tp = null; else if (Number.isFinite(v)) posEdit.tp = v; else return; }
            else if (f === 'pk') { const risk = posEdit.soft != null ? p.dir * (p.price_open - posEdit.soft) : NaN; if (!(v > 0) || !(risk > 0)) return; posEdit.tp = +(p.price_open + p.dir * v * risk).toFixed(dp); }
            else if (f === 'psp') { if (!Number.isFinite(v) || !(b > 0)) return; posEdit.soft = +(p.price_open - p.dir * (v / 100) * b / p.volume).toFixed(dp); }
            else if (f === 'pgp') { if (!(v > 0) || !(b > 0)) return; posEdit.tp = +(p.price_open + p.dir * (v / 100) * b / p.volume).toFixed(dp); }
            else return;
            const er = el('sel-bar').querySelector('[data-err]'); if (er) er.textContent = '';
            renderSel(); dirty = true;
        }
    });
    el('sel-bar').addEventListener('click', (e) => {
        const b = e.target.closest('[data-a]');
        if (!b || !sel) return;
        const act = b.dataset.a;
        if (act === 'm-rr' || act === 'm-pct') { setRRMode(act === 'm-pct' ? 'pct' : 'rr'); dirty = true; return; }
        if (sel.kind === 'pos') {
            if (act === 'close') closePos(sel.id);
            else if (act === 'pedit') { sel.edit = true; posEdit = null; renderSel(); }
            else if (act === 'pcancel') { sel.edit = false; renderSel(); }
            else if (/^pk[123]$/.test(act)) {          // the target at 1:k from the entry; shown on the chart, sent only with Adjust
                if (!sel.edit) { sel.edit = true; posEdit = null; renderSel(); }
                const p = nmPos(sel.id), e2 = posEdit, k = Number(act[2]), dp = MK.get(sym).dp;
                const risk = p && e2 && e2.soft != null ? p.dir * (p.price_open - e2.soft) : NaN;
                const er = el('sel-bar').querySelector('[data-err]');
                if (!(risk > 0)) { if (er) er.textContent = 'Your stop is at or past the entry, so there is no R:R: type the target instead.'; }
                else { e2.tp = +(p.price_open + p.dir * k * risk).toFixed(dp); if (er) er.textContent = ''; renderSel(); }
            }
            else if (act === 'adjust') adjustPos();
            dirty = true; return;
        }
        if (sel.kind === 'rr') {
            const list = rr[sym] || [], r = list.find((z) => z.id === sel.id);
            if (!r) return;
            if (act === 'trade') { openTicket(r.id); return; }
            if (act === 'del') { rr[sym] = list.filter((z) => z !== r); sel = null; }
            if (act === 'flip') { r.dir = -r.dir; const k = Math.abs(r.tp - r.entry) / Math.abs(r.entry - r.sl); const risk = Math.abs(r.entry - r.sl); r.sl = r.entry - r.dir * risk; r.tp = r.entry + r.dir * k * risk; }
            if (act === 'r2' || act === 'r3') { const k = act === 'r2' ? 2 : 3; r.tp = r.entry + r.dir * k * Math.abs(r.entry - r.sl); }
            if (act === 'edit') { sel.edit = true; renderSel(); el('sel-bar').querySelector('input')?.focus(); return; }
            if (act === 'cancel') { sel.edit = false; }
            if (act === 'save') {
                const v = (f) => Number(String(el('sel-bar').querySelector(`[data-f="${f}"]`).value).replace(',', '.'));
                const en = v('entry'), sl = v('sl'), tp = v('tp'), ok = [en, sl, tp].every(Number.isFinite) && (r.dir > 0 ? sl < en && en < tp : tp < en && en < sl);
                if (!ok) { el('sel-bar').querySelector('[data-err]').textContent = r.dir > 0 ? 'For a long: stop under entry, target over it.' : 'For a short: stop over entry, target under it.'; return; }
                r.entry = en; r.sl = sl; r.tp = tp; sel.edit = false;
            }
            saveRR();
            if (ticket && ticket.rrId === r.id) { if (act === 'del') closeTicket(); else tkSoon(); }
        } else if (sel.kind === 'line') {
            const list = lines[sym] || [], ln = list.find((z) => z.id === sel.id);
            if (!ln) return;
            if (act === 'del') { lines[sym] = list.filter((z) => z !== ln); sel = null; saveLines(); }
            if (act === 'alert' && Number.isFinite(ln.price)) { addAlert(ln.price); }
            if (act === 'ext') { ln.ext = !ln.ext; saveLines(); }
        } else if (sel.kind === 'fib') {
            const list = fibs[sym] || [], f = list.find((z) => z.id === sel.id);
            if (!f) return;
            if (act === 'del') { fibs[sym] = list.filter((z) => z !== f); sel = null; saveFibs(); }
            if (act === 'alert') addAlert((f.p1 + f.p2) / 2);
        } else if (act === 'del') { removeAlert(sel.id); sel = null; }
        renderSel(); dirty = true;
    });

    // ---------------------------------------------------------------- tools and timeframes
    const DRAW_NAME = { measure: 'Measure', line: 'Line', hline: 'H-line', vline: 'V-line', trend: 'Trend', fifty: '50%', long: 'Long', short: 'Short' };
    function setTool(t) {
        tool = t;
        if (t !== 'fifty') fibDraft = null;
        if (t !== 'trend') trendDraft = null;
        if (t !== 'measure' && measure && !measure.done) measure = null;
        for (const b of document.querySelectorAll('#tools [data-tool]')) b.classList.toggle('on', b.dataset.tool === t);
        el('draw-btn').classList.toggle('on', !!DRAW_NAME[t]); el('draw-lbl').textContent = DRAW_NAME[t] || 'Draw';
        el('drawer').hidden = true; el('draw-btn').setAttribute('aria-expanded', 'false');
        cv.style.cursor = t ? 'crosshair' : '';
        if (t === 'alert') flashHint('Tap the chart at the price you want to be told about.', true);
        else if (t === 'hline') flashHint(`Tap a price. The line goes straight across the chart.${magnet ? ' The magnet puts it on the nearest high, low, open or close.' : ''}`, true);
        else if (t === 'measure') flashHint(`Tap where the move starts, then where it ends. Or drag from one to the other.${innerWidth < 1024 ? '' : ' Shift + click does it too.'}`, true);
        else if (t === 'vline') flashHint('Tap a candle. The line goes straight up and down, through the MACD too.', true);
        else if (t === 'trend') flashHint(`Tap where the trend line starts, then where it ends. Or drag from one to the other.${magnet ? ' The magnet puts each end on the nearest high, low, open or close.' : ''}`, true);
        else if (t === 'fifty') flashHint('Tap the candle high (or low) where the move starts, then the other end. Or drag from one to the other.', true);
        else if (t === 'line') flashHint(`Tap where the line starts. It runs to the right.${magnet ? ' The magnet puts it on the nearest high, low, open or close.' : ''}`, true);
        else if (t) flashHint(`Tap the chart where you would enter the ${t === 'long' ? 'buy' : 'sell'}.`, true);
        else if (!hintTimer) el('hint').hidden = true;
    }
    let hintTimer = null;
    function flashHint(text, stay) {
        const h = el('hint'); h.textContent = text; h.hidden = false;
        clearTimeout(hintTimer); hintTimer = null;
        if (!stay) hintTimer = setTimeout(() => { hintTimer = null; if (!tool) h.hidden = true; }, 4000);
    }
    el('tools').addEventListener('click', (e) => {
        const b = e.target.closest('[data-tool]');
        if (b) { unlockSound(); setTool(tool === b.dataset.tool ? null : b.dataset.tool); }
    });
    el('draw-btn').addEventListener('click', (e) => {
        e.stopPropagation();
        if (DRAW_NAME[tool]) { setTool(null); return; }      // a drawing tool is on: the button turns it off
        const open = el('drawer').hidden; el('drawer').hidden = !open; el('draw-btn').setAttribute('aria-expanded', String(open));
    });
    document.addEventListener('pointerdown', (e) => { if (!el('drawer').hidden && !e.target.closest('#drawer') && !e.target.closest('#draw-btn')) { el('drawer').hidden = true; el('draw-btn').setAttribute('aria-expanded', 'false'); } });
    el('fit').addEventListener('click', () => fit4h());
    function renderMagnet() { el('magnet').classList.toggle('on', magnet); el('magnet').title = magnet ? 'Magnet on: lines snap to the candles' : 'Magnet off'; }
    el('magnet').addEventListener('click', () => { magnet = !magnet; store.set('oo_magnet', magnet); renderMagnet(); flashHint(magnet ? 'Magnet on: lines snap to the nearest high, low, open or close.' : 'Magnet off: lines go exactly where you tap.'); });
    el('tf').addEventListener('click', (e) => {
        const b = e.target.closest('[data-tf]');
        if (!b || Number(b.dataset.tf) === tf) return;
        const keep = keepOf();
        tf = Number(b.dataset.tf); store.set('oo_tf', tf); renderTf();
        bars = []; dirty = true; loadChart(keep ? { keep } : { fit: true });
    });
    // dates: pick a day, or go back to now
    function renderHistory() {
        if (!view || !bars.length) return;
        const tc = tOfIdx(view.right - view.n / 2), d = new Date(tc * 1000), back = rp ? view.right < bars.length - 3 : !liveMode || view.right < bars.length - 3;
        const txt = rp ? 'Back to the replay ›' : !liveMode ? `Viewing ${DOW[d.getUTCDay()]} ${d.getUTCDate()} ${MON[d.getUTCMonth()]} · Back to now ›` : 'Back to now ›';
        const chip = el('hist');
        if (chip.hidden === back || chip.textContent !== txt) { chip.hidden = !back; chip.textContent = txt; }
        const iso = d.toISOString().slice(0, 10), inp = el('date-in');
        if (document.activeElement !== inp && inp.value !== iso) inp.value = iso;
    }
    function goNow() { if (liveMode) { view = null; fit4h(); } else loadChart({ fit: true }); }
    el('hist').addEventListener('click', goNow);
    el('now-btn').addEventListener('click', goNow);
    el('date-in').max = new Date().toISOString().slice(0, 10);
    el('date-in').addEventListener('click', () => { try { el('date-in').showPicker(); } catch { /* the browser opens its own */ } });
    el('date-in').addEventListener('change', () => {
        const v = el('date-in').value;
        if (!v) return;
        const at = Date.parse(`${v}T00:00:00Z`) / 1000;
        if (Number.isFinite(at)) loadChart({ at });
    });
    // the crosshair button (on a phone it turns a drag into the crosshair; on a computer the mouse already shows it)
    function renderCross() { el('cross-btn').classList.toggle('on', crossOn); }
    el('cross-btn').addEventListener('click', () => {
        crossOn = !crossOn; store.set('oo_cross', crossOn); if (!crossOn) cross = null; renderCross(); dirty = true;
        flashHint(crossOn ? 'Crosshair on: touch and drag the chart to read any candle. Turn it off to pan again.' : 'Crosshair off. (Holding a finger still also shows it.)');
    });
    // show / hide each kind of drawing
    const HIDE_KINDS = ['struct', 'lines', 'fifty', 'rr', 'alerts'];
    function renderHide() {
        for (const b of document.querySelectorAll('#eye-menu [data-hide]')) { const off = !!hide[b.dataset.hide]; b.classList.toggle('off', off); b.querySelector('em').textContent = off ? 'Hidden' : 'Shown'; }
        el('eye-btn').classList.toggle('on', HIDE_KINDS.some((k) => hide[k]));
    }
    /** You just drew one: that kind of drawing is shown again, or it would vanish the moment you place it. */
    function unhide(k) { if (hide[k]) { hide[k] = false; store.set('oo_hide', hide); renderHide(); } }
    el('eye-btn').addEventListener('click', (e) => { e.stopPropagation(); const m = el('eye-menu'); m.hidden = !m.hidden; el('eye-btn').setAttribute('aria-expanded', String(!m.hidden)); });
    el('eye-menu').addEventListener('click', (e) => {
        const b = e.target.closest('[data-hide]');
        if (!b) return;
        const k = b.dataset.hide; hide[k] = !hide[k]; store.set('oo_hide', hide);
        if (sel && hide[{ line: 'lines', fib: 'fifty', rr: 'rr', alert: 'alerts' }[sel.kind]]) { sel = null; renderSel(); }
        renderHide(); dirty = true;
    });
    document.addEventListener('pointerdown', (e) => { if (!el('eye-menu').hidden && !e.target.closest('#eye-menu') && !e.target.closest('#eye-btn')) el('eye-menu').hidden = true; });
    setInterval(() => { if (liveMode && bars.length) dirty = true; if (sel && sel.kind === 'line') renderSel(); }, 1000);   // the countdown; a trend line's price at the last candle

    /** Phone: the timeframe row scrolls sideways; the one in use is brought into sight (once the row has its size). */
    function tfInView() {
        setTimeout(() => { const on = document.querySelector('#tf .on'), box = el('tf'); if (on && box.scrollWidth > box.clientWidth + 1) box.scrollLeft = on.offsetLeft - box.offsetLeft - (box.clientWidth - on.offsetWidth) / 2; }, 0);
    }
    window.addEventListener('load', tfInView); window.addEventListener('resize', tfInView);
    for (const ms of [300, 1200, 3000]) setTimeout(tfInView, ms);   // at the start the row may not have its size yet
    function renderTf() {
        for (const b of document.querySelectorAll('#tf [data-tf]')) b.classList.toggle('on', Number(b.dataset.tf) === tf);
        tfInView();
        el('fit').querySelector('span').textContent = isTick(tf) ? '1h' : '4h';
        el('fit').title = isTick(tf) ? 'Show the whole current hour' : 'Show the whole current 4h block';
    }
    // the chart type: candles, or a line through the closes (like MT5's line chart)
    function renderCtype() {
        const on = ctype === 'line', b = el('ctype-btn');
        b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on));
        b.title = on ? 'Line chart on: tap for candles' : 'Line chart';
    }
    el('ctype-btn').addEventListener('click', () => {
        ctype = ctype === 'line' ? 'candles' : 'line'; store.set('oo_ctype', ctype); renderCtype(); dirty = true;
        flashHint(ctype === 'line' ? 'Line chart: one line through the closes. Tap Line again for candles.' : 'Candles.');
    });

    // ---------------------------------------------------------------- markets
    function setSym(s, opts) {
        if (!MK.has(s)) return;
        if (rp && s !== sym) rpQuit();                      // another market ends the replay
        const was = sym;
        if (s !== sym) { sym = s; store.set('oo_sym', s); sel = null; posEdit = null; closeTicket(); setTool(null); renderSel(); view = null; bars = []; macd = null; yShift = 0; dirty = true; loadChart(opts || { fit: true }); }
        else if (opts) loadChart(opts);
        if (s !== was && (MK.get(s).grp || MK.get(was).grp) && sock && sock.isOpen) subscribeQuotes();
        if (s !== was && el('rk-btn').classList.contains('on')) setTimeout(() => rkShow(), 1500);   // the risk calculator follows the market   // its price in the list
        renderHeader(); for (const m of MARKETS) renderMarketRow(m.sym);
        if (isPhone()) setView('chart');
    }
    // your flags on the market list: a colour, a note ("Waiting for sells"), and your own order of the markets.
    // Tap the flag for the menu; drag the flag to move the market up or down. Kept on this device (oo_mkmark, oo_mkorder).
    const FLAGS = { red: '#f23645', green: '#089981', blue: '#2962ff', orange: '#ff9800', purple: '#9c27b0' };
    const FLAG_NAME = { red: 'Red', green: 'Green', blue: 'Blue', orange: 'Orange', purple: 'Purple' };
    const NOTES = ['Waiting for sells', 'Waiting for buys', 'Watching'];
    const FLAG_IC = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 21V4"/><path class="fl" d="M5 4h13l-3 4.5 3 4.5H5z"/></svg>';
    let mkMarks = store.get('oo_mkmark', {}); if (!mkMarks || typeof mkMarks !== 'object' || Array.isArray(mkMarks)) mkMarks = {};
    let mkOrder = store.get('oo_mkorder', []); if (!Array.isArray(mkOrder)) mkOrder = [];
    let mkMenu = null;                                     // the market whose flag menu is open
    const markOf = (s) => { const k = mkMarks[s]; return k && (FLAGS[k.c] || k.note) ? k : null; };
    function orderedMarkets() { const o = mkOrder.filter((s, i) => MK.has(s) && mkOrder.indexOf(s) === i); return [...o.map((s) => MK.get(s)), ...MARKETS.filter((m) => !o.includes(m.sym))]; }
    function setMark(s, patch) {
        const k = { ...(mkMarks[s] || {}), ...patch };
        if (!FLAGS[k.c]) delete k.c;
        if (!k.note) delete k.note;
        if (k.c || k.note) mkMarks[s] = k; else delete mkMarks[s];
        store.set('oo_mkmark', mkMarks);
    }
    function setOrder(list) { mkOrder = list; store.set('oo_mkorder', list); }
    function menuHtml(s) {
        const k = mkMarks[s] || {}, order = orderedMarkets(), i = order.findIndex((x) => x.sym === s), last = order.length - 1;
        return `<div class="mk-menu" data-menu="${s}">`
            + `<div class="mm-row">${Object.keys(FLAGS).map((c) => `<button class="sw${k.c === c ? ' on' : ''}" data-mc="${c}" style="--sw:${FLAGS[c]}" title="${FLAG_NAME[c]}" aria-label="${FLAG_NAME[c]} flag"></button>`).join('')}`
            + `<button class="sw none${!FLAGS[k.c] ? ' on' : ''}" data-mc="" title="No flag" aria-label="No flag">×</button></div>`
            + `<div class="mm-row">${NOTES.map((t) => `<button class="chip${k.note === t ? ' on' : ''}" data-mn="${t}">${t}</button>`).join('')}</div>`
            + `<input class="mm-in" data-mtext maxlength="60" placeholder="Or type your own note…" value="${esc(k.note || '')}">`
            + `<div class="mm-row"><button data-mo="top"${i <= 0 ? ' disabled' : ''}>Move to top</button><button data-mo="up"${i <= 0 ? ' disabled' : ''} aria-label="Move up">▲ Up</button><button data-mo="down"${i >= last ? ' disabled' : ''} aria-label="Move down">▼ Down</button>`
            + `<button data-mo="clear"${markOf(s) ? '' : ' disabled'}>Clear</button><button class="done" data-mo="done">Done</button></div></div>`;
    }
    el('mk-find').addEventListener('input', () => { mkFind = el('mk-find').value; renderMarkets(); });
    function renderMarkets() {
        const q = mkFind.trim().toLowerCase(), list = q ? orderedMarkets().filter((m) => `${m.name} ${m.full} ${m.sym} ${m.grp || ''}`.toLowerCase().includes(q)) : orderedMarkets();
        let lastG = '';
        el('mk-list').innerHTML = (list.length ? '' : '<div class="mk-grp">No market with that name</div>') + list.map((m) => {
            const k = markOf(m.sym), c = k && FLAGS[k.c], head = !q && m.grp && m.grp !== lastG ? `<div class="mk-grp">${esc(m.grp)}</div>` : '';
            if (m.grp) lastG = m.grp;
            return `${head}<div class="mk${c ? ' flagged' : ''}" data-sym="${m.sym}" role="button" tabindex="0"${c ? ` style="--fc:${c}"` : ''}>`
                + `<button class="mk-flag${c ? ' on' : ''}${mkMenu === m.sym ? ' open' : ''}" data-flag="${m.sym}" title="Tap: flag and note · Drag: move ${esc(m.name)} up or down" aria-label="Flag, note and order for ${esc(m.name)}">${FLAG_IC}</button>`
                + `<span><span class="nm">${esc(m.name)}</span> <span class="al" data-al></span><span class="${k && k.note ? 'note' : 'sub'}" data-sub>${esc(k && k.note ? k.note : m.full)}</span></span>`
                + `<span><span class="px" data-px>—</span><br><span class="ch" data-ch></span></span></div>`
                + (mkMenu === m.sym ? menuHtml(m.sym) : '');
        }).join('');
        el('mk-count').textContent = `${MARKETS.length} markets`;
        for (const m of MARKETS) renderMarketRow(m.sym);
    }
    function renderMarketRow(s) {
        const row = el('mk-list').querySelector(`[data-sym="${s}"]`);
        if (!row) return;
        const q = quotes.get(s), m = MK.get(s);
        row.classList.toggle('on', s === sym);
        if (q) {
            const px = row.querySelector('[data-px]'), txt = q.price.toFixed(m.dp);
            if (px.textContent !== txt) { px.textContent = txt; px.classList.remove('flash-up', 'flash-dn'); void px.offsetWidth; if (q.dir) px.classList.add(q.dir > 0 ? 'flash-up' : 'flash-dn'); }
            const ch = q.hourOpen ? ((q.price - q.hourOpen) / q.hourOpen) * 100 : 0, c = row.querySelector('[data-ch]');
            c.textContent = `1h ${ch >= 0 ? '+' : ''}${ch.toFixed(3)}%`; c.className = `ch ${ch >= 0 ? 'up' : 'dn'}`;
        }
        const n = alerts.filter((a) => a.sym === s && !a.hit).length;
        row.querySelector('[data-al]').innerHTML = n ? `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/></svg>${n}` : '';
    }
    el('mk-list').addEventListener('click', (e) => {
        const mn = e.target.closest('[data-menu]');
        if (mn) {                                      // the flag menu under a market
            const s = mn.dataset.menu, b = e.target.closest('button');
            if (!b || b.disabled) return;
            const k = mkMarks[s] || {};
            if (b.dataset.mc != null) setMark(s, { c: b.dataset.mc });
            else if (b.dataset.mn) {                   // a note: tap it again to take it off; it brings its colour if there is none yet
                const t = b.dataset.mn, off = k.note === t;
                setMark(s, { note: off ? '' : t, ...(!off && !FLAGS[k.c] && t === 'Waiting for sells' ? { c: 'red' } : {}), ...(!off && !FLAGS[k.c] && t === 'Waiting for buys' ? { c: 'green' } : {}) });
            } else if (b.dataset.mo) {
                const mo = b.dataset.mo, list = orderedMarkets().map((m) => m.sym), i = list.indexOf(s);
                if (mo === 'done') mkMenu = null;
                else if (mo === 'clear') setMark(s, { c: '', note: '' });
                else {
                    list.splice(i, 1);
                    list.splice(mo === 'top' ? 0 : mo === 'up' ? Math.max(0, i - 1) : Math.min(list.length, i + 1), 0, s);
                    setOrder(list);
                }
            }
            renderMarkets(); renderHeader(); return;
        }
        if (e.target.closest('[data-flag]')) return;    // the flag: a tap opens its menu, a drag moves the market (pointer events below)
        const b = e.target.closest('[data-sym]'); if (b) setSym(b.dataset.sym);
    });
    el('mk-list').addEventListener('keydown', (e) => {
        if (e.target.matches('[data-mtext]')) { if (e.key === 'Enter' || e.key === 'Escape') { mkMenu = null; renderMarkets(); } return; }
        if (e.key === 'Enter' && e.target.matches('.mk[data-sym]')) setSym(e.target.dataset.sym);
    });
    el('mk-list').addEventListener('input', (e) => {      // your own note: saved as you type, the row shows it straight away
        if (!e.target.matches('[data-mtext]')) return;
        const s = e.target.closest('[data-menu]').dataset.menu, t = e.target.value.trim(), m = MK.get(s);
        setMark(s, { note: t });
        const sub = el('mk-list').querySelector(`.mk[data-sym="${s}"] [data-sub]`);
        if (sub) { sub.className = t ? 'note' : 'sub'; sub.textContent = t || m.full; }
        for (const c of e.target.closest('[data-menu]').querySelectorAll('[data-mn]')) c.classList.toggle('on', c.dataset.mn === t);
        renderHeader();
    });
    // the flag as a handle: tap = the menu; press and drag = move the market up or down the list
    let mkDrag = null;
    el('mk-list').addEventListener('pointerdown', (e) => {
        const f = e.target.closest('[data-flag]');
        if (!f || (e.pointerType === 'mouse' && e.button !== 0)) return;
        e.preventDefault();
        mkDrag = { s: f.dataset.flag, row: f.closest('.mk'), y: e.clientY, id: e.pointerId, moved: false };
    });
    window.addEventListener('pointermove', (e) => {
        const d = mkDrag;
        if (!d || e.pointerId !== d.id) return;
        if (!d.moved) {
            if (Math.abs(e.clientY - d.y) < 7) return;
            d.moved = true; d.row.classList.add('dragging');
            const mn = el('mk-list').querySelector('.mk-menu'); if (mn) { mn.remove(); mkMenu = null; }
        }
        e.preventDefault();
        const list = el('mk-list'), next = [...list.querySelectorAll('.mk')].find((r) => r !== d.row && (() => { const b = r.getBoundingClientRect(); return b.top + b.height / 2 > e.clientY; })());
        if (next ? d.row.nextElementSibling !== next : list.lastElementChild !== d.row) list.insertBefore(d.row, next || null);
    }, { passive: false });
    const mkDrop = (e) => {
        const d = mkDrag;
        if (!d || e.pointerId !== d.id) return;
        mkDrag = null;
        if (d.moved) { setOrder([...el('mk-list').querySelectorAll('.mk')].map((r) => r.dataset.sym)); renderMarkets(); }
        else if (e.type === 'pointerup') { mkMenu = mkMenu === d.s ? null : d.s; setTimeout(renderMarkets, 0); }   // after the click, so the tap lands on the flag
        else renderMarkets();
    };
    window.addEventListener('pointerup', mkDrop);
    window.addEventListener('pointercancel', mkDrop);
    function renderHeader() {
        const m = MK.get(sym), q = qNow();
        el('mkt-name').textContent = m.name;
        const k = markOf(sym), fl = el('mkt-flag'), fc = k && FLAGS[k.c];
        fl.hidden = !fc; if (fc) { fl.style.color = fc; if (!fl.firstChild) fl.innerHTML = FLAG_IC; }
        el('mkt-pick').title = k && k.note ? `${m.name}: ${k.note}` : '';
        const p = el('mkt-price');
        p.textContent = q ? q.price.toFixed(m.dp) : '—';
        p.className = `mkt-price ${q && q.hourOpen ? (q.price >= q.hourOpen ? 'up' : 'dn') : ''}`;
        document.title = q ? `${m.name} ${q.price.toFixed(m.dp)} · Oracle of Omaha` : 'Oracle of Omaha';
    }

    // ---------------------------------------------------------------- alerts (shared with the Scanner and HourMap)
    const readAlerts = () => { const a = store.get(ALERT_KEY, []); return Array.isArray(a) ? a : []; };
    function writeAlerts(a) { store.set(ALERT_KEY, a); }
    function addAlert(price) {
        if (rp && rp.ready) return rpAlert(price);          // replay: the alert belongs to the replay and watches the replay price
        const m = MK.get(sym), q = quotes.get(sym), last = q ? q.price : bars[bars.length - 1].c, pr = +price.toFixed(m.dp);
        if (pr === +last.toFixed(m.dp)) { flashHint('That is the price now.'); return null; }
        const a = { id: `${sym}-${Date.now()}`, sym, name: m.name, price: pr, dir: pr > last ? 1 : -1, dp: m.dp, t: Math.floor(nowS()), hit: null };
        alerts.push(a); writeAlerts(alerts); renderAlerts(); dirty = true;
        flashHint(`Alert set: ${m.name} ${a.dir > 0 ? 'rises to' : 'falls to'} ${fp(a.price)}.`);
        return a;
    }
    function removeAlert(id) { alerts = readAlerts().filter((x) => x.id !== id); writeAlerts(alerts); renderAlerts(); dirty = true; }
    const rung = new Set(store.get('oo_rung', []));
    let unseen = store.get('oo_unseen', 0);

    function checkAlerts(s, prev, price) {
        let changed = false;
        for (const a of alerts) {
            if (a.sym !== s || a.hit) continue;
            const crossed = Number.isFinite(prev) && ((prev < a.price && price >= a.price) || (prev > a.price && price <= a.price));
            const past = a.dir > 0 ? price >= a.price : price <= a.price;
            if (crossed || past) { a.hit = { t: nowSec(), price }; changed = true; ring(a); }
        }
        if (changed) {
            const all = readAlerts();
            for (const a of alerts) if (a.hit) { const x = all.find((y) => y.id === a.id); if (x && !x.hit) x.hit = a.hit; }
            writeAlerts(all);
            renderAlerts(); renderSel(); dirty = true;
        }
    }
    // another page (the Scanner or HourMap, same browser) saw one first, or changed the list
    window.addEventListener('storage', (e) => {
        if (e.key === ALERT_KEY) {
            const before = new Map(alerts.map((a) => [a.id, a]));
            alerts = readAlerts();
            for (const a of alerts) { const b = before.get(a.id); if (a.hit && (!b || !b.hit) && !rung.has(a.id)) ring(a); }
            renderAlerts(); renderSel(); dirty = true;
        }
        if (e.key === 'scanner_v1') renderTrades();
        if (setup && e.key && e.key.startsWith('cx_') && e.key !== 'cx_sent') { setup.reload(); renderSetupForm(); suDirty = true; dirty = true; }   // changed on the crosses page
    });

    function ring(a) {
        if (rung.has(a.id)) return;
        rung.add(a.id); store.set('oo_rung', [...rung].slice(-200));
        unseen++; store.set('oo_unseen', unseen); renderBell();
        const text = `${a.name} ${a.dir > 0 ? 'rose to' : 'fell to'} ${Number(a.price).toFixed(a.dp ?? 2)}`;
        startAlarm(text);
        notify(`Price alert · ${a.name}`, `${text} at ${hhmm(nowSec())} UTC`, a.id);
        try { if (navigator.vibrate) navigator.vibrate([500, 200, 500, 200, 500]); } catch { /* no vibration */ }
    }

    function renderAlerts() {
        const wait = alerts.filter((a) => !a.hit).sort((x, y) => x.sym.localeCompare(y.sym) || x.price - y.price);
        const hit = alerts.filter((a) => a.hit).sort((x, y) => y.hit.t - x.hit.t).slice(0, 30);
        const bellIc = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/></svg>';
        const xIc = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
        const row = (a, done) => `<div class="row${done ? ' hit' : ''}"><span class="ic ${a.dir > 0 ? 'up' : 'dn'}">${bellIc}</span>`
            + `<span><b>${esc(a.name)} ${a.dir > 0 ? 'rises to' : 'falls to'} ${Number(a.price).toFixed(a.dp ?? 2)}</b>`
            + `<small>${done ? `rang ${dayHHMM(a.hit.t)} UTC` : `set ${dayHHMM(a.t)} UTC`}</small></span>`
            + `<button class="x" data-del="${esc(a.id)}" aria-label="Remove">${xIc}</button></div>`;
        el('al-wait').innerHTML = wait.length ? wait.map((a) => row(a, false)).join('') : '<p class="empty">No alerts yet. On the chart press Alert, then tap a price. As many as you like, on any market.</p>';
        el('al-hit').innerHTML = hit.length ? hit.map((a) => row(a, true)).join('') : '<p class="empty">None yet.</p>';
        el('al-n').textContent = wait.length ? String(wait.length) : '';
        for (const m of MARKETS) renderMarketRow(m.sym);
    }
    for (const id of ['al-wait', 'al-hit']) el(id).addEventListener('click', (e) => { const b = e.target.closest('[data-del]'); if (b) removeAlert(b.dataset.del); });

    function renderBell() {
        const n = el('bell-n');
        n.hidden = !unseen; n.textContent = unseen > 9 ? '9+' : String(unseen);
        el('bell').classList.toggle('bell-ring', !!alarmTimer);
    }
    el('bell').addEventListener('click', () => { unseen = 0; store.set('oo_unseen', 0); renderBell(); openSide('alerts'); });

    // ---------------------------------------------------------------- the alarm: a siren until you tap
    let actx = null, alarmTimer = null, alarmText = '';
    function unlockSound() { try { if (!actx) actx = new (window.AudioContext || window.webkitAudioContext)(); if (actx.state === 'suspended') actx.resume(); } catch { actx = null; } }
    document.addEventListener('pointerdown', unlockSound, true);
    function siren(secs) {
        if (!actx) return;
        try {
            const t = actx.currentTime, o = actx.createOscillator(), g = actx.createGain();
            o.type = 'square';
            for (let k = 0; k * 0.25 < secs; k++) o.frequency.setValueAtTime(k % 2 ? 1400 : 950, t + k * 0.25);
            g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.8, t + 0.03);
            g.gain.setValueAtTime(0.8, t + secs - 0.05); g.gain.exponentialRampToValueAtTime(0.0001, t + secs);
            o.connect(g).connect(actx.destination); o.start(t); o.stop(t + secs + 0.02);
        } catch { /* no sound */ }
    }
    function startAlarm(text) {
        alarmText = alarmText ? `${alarmText} · ${text}` : text;
        const box = el('alarm');
        box.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/></svg><span>${esc(alarmText)}<small>${actx && actx.state === 'running' ? 'Tap to stop the ringing' : 'Tap here. (Sound starts after you have tapped this page once.)'}</small></span>`;
        box.hidden = false;
        if (alarmTimer) return;
        const began = Date.now();
        siren(1.4);
        alarmTimer = setInterval(() => { if (Date.now() - began > 10 * 60000) { stopAlarm(); return; } siren(1.4); }, 1600);
        renderBell();
    }
    function stopAlarm() { clearInterval(alarmTimer); alarmTimer = null; alarmText = ''; el('alarm').hidden = true; renderBell(); }
    el('alarm').addEventListener('click', () => { stopAlarm(); unseen = 0; store.set('oo_unseen', 0); renderBell(); openSide('alerts'); });

    // ---------------------------------------------------------------- notifications (through the service worker, so they work installed on a phone)
    let swReg = null;
    if ('serviceWorker' in navigator && window.isSecureContext) {
        navigator.serviceWorker.register('sw.js').then((r) => { swReg = r; }).catch(() => { swReg = null; });
        navigator.serviceWorker.addEventListener('message', (e) => { if (e.data && e.data.type === 'open-alerts') { stopAlarm(); openSide('alerts'); } });
    }
    function notify(title, body, tagId) {
        if (!('Notification' in window) || Notification.permission !== 'granted') return;
        const opt = { body, tag: tagId, renotify: true, requireInteraction: true, icon: 'icons/icon-192.png', badge: 'icons/icon-192.png', vibrate: [500, 200, 500, 200, 500] };
        if (swReg && swReg.showNotification) swReg.showNotification(title, opt).catch(() => {});
        else try { new Notification(title, opt); } catch { /* not allowed here */ }
    }
    function renderNotify() {
        const box = el('notify-box');
        if (!('Notification' in window)) { box.className = 'note-box'; box.innerHTML = '<span>This browser cannot show pop-up notifications. The bell and the siren still work while the app is open.</span>'; return; }
        if (Notification.permission === 'granted') { box.className = 'note-box ok'; box.innerHTML = '<span>Pop-up notifications are on. An alert rings here and pops up on your screen.</span><button data-test>Test</button>'; return; }
        if (Notification.permission === 'denied') { box.className = 'note-box'; box.innerHTML = '<span>Notifications are blocked for this app. Allow them in the browser\'s site settings, then come back.</span>'; return; }
        box.className = 'note-box'; box.innerHTML = '<span>Turn on pop-up notifications so alerts show even when this app is behind another one.</span><button data-on>Turn on</button>';
    }
    el('notify-box').addEventListener('click', async (e) => {
        if (e.target.closest('[data-on]')) { unlockSound(); try { await Notification.requestPermission(); } catch { /* old browser */ } renderNotify(); }
        if (e.target.closest('[data-test]')) { unlockSound(); notify('Oracle of Omaha', 'This is how an alert pops up.', 'test'); startAlarm('Test alarm. Tap to stop.'); }
    });

    // ---------------------------------------------------------------- trading: MT5 through the bridge (Scanner\mt5_bridge.py), demo, or live once you turn Live on
    // You mark the trade with a Long / Short box (or press Trade this setup), press Trade, read the ticket, press Approve.
    // The bridge sends a market order with a protective stop beyond yours and watches your own (soft) stop next to MT5, so it
    // works with this page closed. The trades carry their own magic number, so the Scanner never moves or closes them.
    const BRIDGE = store.get('oo_bridge', 'http://127.0.0.1:8139');
    const nm = { up: null, err: '', st: null };          // st: the bridge's /nm/state (account, settings, hour count, trades)
    let ticket = null;                                     // the ticket open now: { rrId, risk, q, err, busy, seq }
    let posEdit = null;                                    // an open trade's stop / target being dragged or typed: { ticket, soft, tp, form }
    const nmPositions = (s) => (nm.st ? nm.st.positions.filter((p) => !s || p.sym === s) : []);
    const nmPos = (tk) => nmPositions().find((p) => p.ticket === tk);
    const money = (v) => `$${Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    const signed = (v) => `${v >= 0 ? '+' : '−'}${money(v)}`;
    const X_IC = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
    const NO_BRIDGE = 'The MT5 bridge is not running. Start START.bat (the "Scanner MT5 bridge" window) and MT5.';
    const OLD_BRIDGE = 'The MT5 bridge window is still running the old version. Close the "Scanner MT5 bridge" window and start it again (START.bat).';

    async function bridgeCall(path, body) {
        const r = await fetch(`${BRIDGE}${path}`, body === undefined ? { cache: 'no-store', signal: AbortSignal.timeout(6000) }
            : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) });
        const j = await r.json().catch(() => ({}));
        if (r.status === 404 && path.startsWith('/nm/')) { const e = new Error(OLD_BRIDGE); e.http = 404; throw e; }
        if (!r.ok) { const e = new Error(j.error || `HTTP ${r.status}`); e.http = r.status; throw e; }
        return j;
    }
    let nmBusy = false;
    async function pollBridge() {
        if (nmBusy) return;
        nmBusy = true;
        const before = nm.st && JSON.stringify(nm.st.settings);
        try { nm.st = await bridgeCall('/nm/state'); nm.up = true; nm.err = ''; }
        catch (e) { nm.st = null; nm.up = false; nm.err = e.http ? e.message : ''; }
        finally { nmBusy = false; }
        if ((nm.st && JSON.stringify(nm.st.settings)) !== before && !el('nm-set').open) renderNmSettings();
        renderNmStatus(); renderTrades();
        if (sel && sel.kind === 'pos') renderSel();
        dirty = true;
    }
    function renderNmStatus() {
        const box = el('nm-status'), s = nm.st;
        const n = nmPositions().length;
        el('tr-n').textContent = n ? String(n) : '';
        renderLive();
        if (nm.up === null) { box.className = 'note-box'; box.innerHTML = '<span>Looking for the MT5 bridge…</span>'; return; }
        if (!nm.up) { box.className = 'note-box bad'; box.innerHTML = `<span class="eng-t"><b>${nm.err === OLD_BRIDGE ? 'Restart the bridge' : nm.err ? 'MT5 is not ready' : 'Trading is off'}</b><span>${esc(nm.err || NO_BRIDGE)}</span></span>`; return; }
        const real = !s.demo, liveOk = real && !s.block;
        const bad = real && s.block ? `MT5 is on a real account (${s.login}): new chart trades are blocked.` : !s.connected ? 'MT5 has lost its connection to Deriv.' : !s.algo ? 'Algo Trading is off in MT5: press its button in the MT5 toolbar.' : '';
        const h = s.hour;
        box.className = `note-box ${bad ? 'bad' : liveOk ? 'real' : 'live'}`;
        box.innerHTML = `${bad ? '' : '<i class="dot"></i>'}<span class="eng-t" style="flex:1"><b>${bad ? esc(bad) : liveOk ? `MT5 LIVE · account ${s.login} · balance ${money(s.balance)}` : `MT5 demo · balance ${money(s.balance)}`}</b><span>${h.count} of ${h.limit} trades this hour${h.full ? ` · the next can go at ${hhmm(h.next)} UTC` : ''}</span></span>`;
    }

    // LIVE: the bridge only puts a new chart trade on a real account when you have turned Live on for that account number.
    // A red LIVE badge in the header and on every ticket says when approving uses real money. Closing and moving a trade work
    // on any account. The switch lives in the bridge (Scanner\nightmare.json), not in this page.
    function renderLive() {
        const s = nm.up && nm.st, real = !!(s && !s.demo), lv = (s && s.live) || {}, ok = real && !s.block;
        const b = el('live-badge');
        b.hidden = !real; b.classList.toggle('off', !ok);
        const bt = ok ? 'LIVE' : 'REAL<span class="lb-x"> · Live off</span>';   // a phone shows just REAL
        if (b.dataset.t !== bt) { b.innerHTML = bt; b.dataset.t = bt; }
        b.title = ok ? `Live: approved chart trades on account ${s.login} use real money` : real ? 'MT5 is on a real account, but Live is off: new chart trades are blocked' : '';
        let key, html;
        if (!s) { key = 'none'; html = ''; }
        else if (ok) {
            key = `on|${s.login}`;
            html = `<div class="live-box on"><span><b>LIVE is on for account ${s.login}</b><small>${esc(s.server)} · approved chart trades use real money</small></span><button type="button" data-live="off">Turn Live off</button></div>`;
        } else if (real) {
            key = `off|${s.login}|${lv.on ? lv.login : ''}`;
            html = `<div class="live-box warn"><span><b>MT5 is on your real account ${s.login}</b><small>${esc(s.server)} · ${lv.on ? `Live is on for account ${lv.login}, not this one` : 'Live is off'}: new chart trades are blocked. Closing or moving a trade you have still works.</small></span>`
                + `<button type="button" data-live="on">Turn on Live for ${s.login}</button>${lv.on ? '<button type="button" data-live="off" class="ghost">Turn Live off</button>' : ''}</div>`;
        } else if (lv.on) {
            key = `demo-on|${lv.login}`;
            html = `<div class="live-box"><span><b>Live is on for account ${lv.login}</b><small>MT5 is on demo now, so new chart trades go on demo.</small></span><button type="button" data-live="off" class="ghost">Turn Live off</button></div>`;
        } else { key = 'demo'; html = '<p class="muted small-t live-off">Live is off: chart trades only go on demo. To trade real money, log MT5 in to your real account, then turn Live on here.</p>'; }
        const box = el('nm-live');
        if (box.dataset.k !== key) { box.innerHTML = html; box.dataset.k = key; }
    }
    el('nm-live').addEventListener('click', async (e) => {
        const b = e.target.closest('[data-live]'), s = nm.st;
        if (!b || !s || b.disabled) return;
        const on = b.dataset.live === 'on';
        if (on) {
            const typed = window.prompt(`Turn on LIVE for account ${s.login} (${s.server})?\n\nApproved chart trades will use REAL MONEY on this account. You still approve every trade yourself.\n\nType LIVE to confirm:`);
            if (typed == null) return;
            if (typed.trim() !== 'LIVE') { flashHint('Live stays off: type LIVE in capitals to turn it on.'); return; }
        }
        b.disabled = true;
        try {
            await bridgeCall('/nm/live', on ? { on: true, confirm: 'LIVE', login: s.login } : { on: false });
            flashHint(on ? `LIVE is on for account ${s.login}. Every ticket now says LIVE, and Approve uses real money.` : 'Live is off. New chart trades only go on demo.');
        } catch (err) { flashHint(`Not changed: ${err.message || NO_BRIDGE}`); }
        el('nm-live').dataset.k = ''; await pollBridge();
    });

    // the ticket: everything about the trade before you approve it, read again from MT5 every second and a half
    // It opens from a Long / Short box (Trade), or straight from the Buy / Sell buttons on the chart: then there is no box,
    // only your stop and target, typed in the ticket or dragged as two lines on the chart.
    const QUICK = 'quick';
    let quick = null;                                      // a Buy / Sell trade being set up: { id, dir, sl, tp, risk, entry = the price now }
    const pxNow = () => { const q = qNow(); return q ? q.price : bars.length ? bars[bars.length - 1].c : NaN; };
    function openQuick(dir) {
        if (rp) { rpOpen(dir); return; }                    // replay: a practice trade on paper, never the ticket
        if (ticket && ticket.rrId === QUICK && quick) { if (quick.dir !== dir) flipQuick(); return; }
        const px = pxNow();
        if (!Number.isFinite(px)) { flashHint('Wait for the price, then try again.'); return; }
        closeTicket();
        // a first stop about 2 average candles away and the target at 2R (like a new box); type or drag them to where you want
        const n = Math.min(30, bars.length), avg = (n ? bars.slice(-n).reduce((a, b) => a + (b.h - b.l), 0) / n : 0) || px * 0.001, dp = MK.get(sym).dp;
        quick = { id: QUICK, dir, sl: +(px - dir * 2 * avg).toFixed(dp), tp: +(px + dir * 4 * avg).toFixed(dp), risk: nm.st ? nm.st.settings.risk : 1, get entry() { return pxNow(); } };
        sel = null; setTool(null); renderSel();
        openTicket(QUICK); dirty = true;
    }
    function flipQuick() {                               // Buy <-> Sell: the stop and target swap sides around the price now
        if (!quick) return;
        const e = quick.entry, dp = MK.get(sym).dp;
        quick.dir = -quick.dir; quick.sl = +(2 * e - quick.sl).toFixed(dp); if (quick.tp != null) quick.tp = +(2 * e - quick.tp).toFixed(dp);
        renderTicket(); tkSoon(); dirty = true;
    }
    function openTicket(rrId) {
        const r = rrId === QUICK ? quick : (rr[sym] || []).find((z) => z.id === rrId);
        ticket = { rrId, risk: r ? boxRisk(r) : nm.st ? nm.st.settings.risk : 1, q: null, err: '', busy: false, seq: 0 };
        document.body.classList.add('tk-open');
        renderTicket(true); quoteTicket();
    }
    function closeTicket() { ticket = null; quick = null; clearTimeout(tkTimer); el('ticket').hidden = true; document.body.classList.remove('tk-open'); dirty = true; }
    const tkBox = () => (ticket ? (ticket.rrId === QUICK ? quick : (rr[sym] || []).find((z) => z.id === ticket.rrId)) : null);
    const tkAsk = (r) => { const dp = MK.get(sym).dp; return { sym, dir: r.dir, sl: +r.sl.toFixed(dp), tp: r.tp == null ? null : +r.tp.toFixed(dp), risk: ticket.risk }; };
    let tkTimer = null, tkDeb = null;
    function tkSoon() { clearTimeout(tkDeb); tkDeb = setTimeout(quoteTicket, 250); }
    async function quoteTicket() {
        clearTimeout(tkTimer);
        if (!ticket) return;
        const r = tkBox();
        if (!r) { closeTicket(); return; }
        const seq = ++ticket.seq, ask = tkAsk(r);
        try {
            const q = await bridgeCall('/nm/quote', ask);
            if (ticket && seq === ticket.seq) { ticket.q = q; ticket.asked = JSON.stringify(ask); ticket.err = ''; }
        } catch (e) { if (ticket && seq === ticket.seq) { ticket.q = null; ticket.err = e.http ? e.message : NO_BRIDGE; } }
        if (ticket && seq === ticket.seq) { renderTicket(); tkTimer = setTimeout(quoteTicket, 1500); }
    }
    function renderTicket(first) {
        const box = el('ticket');
        if (!ticket) { box.hidden = true; return; }
        const r = tkBox();
        if (!r) { closeTicket(); return; }
        const m = MK.get(sym), sell = r.dir < 0, side = sell ? 'SELL' : 'BUY', q = ticket.q, isQ = ticket.rrId === QUICK;
        if (first || !el('tk-risk') || ticket.dir !== r.dir || ticket.mode !== rrMode) {   // built once (again on a flip); after that only the numbers change
            ticket.dir = r.dir; ticket.mode = rrMode;
            const qn = (id, step, ph) => `<input id="${id}" type="number" step="${step}" inputmode="decimal"${ph ? ` placeholder="${ph}"` : ''}>`;
            box.innerHTML = `<div class="tk-h"><b class="${sell ? 'dn' : 'up'}">${side}</b><span>${esc(m.name)}</span><small id="tk-acct">MT5 · at the price now</small><button class="x" data-tk="x" aria-label="Close the ticket">${X_IC}</button></div>`
                + '<div class="tk-live" id="tk-live" hidden></div>'
                + (isQ ? `<div class="tk-side"><button data-tk="side" data-d="-1" class="${sell ? 'on dn' : ''}">Sell</button><button data-tk="side" data-d="1" class="${sell ? '' : 'on up'}">Buy</button></div>` : '')
                + `<label class="tk-risk">Risk <input id="tk-risk" type="number" min="0.05" max="10" step="0.1" inputmode="decimal" value="${ticket.risk}">% of the balance <b id="tk-want"></b></label>`
                + (isQ ? `<div class="tk-q"><label>Stop${qn('tk-sl', 'any')}</label><label>Target${qn('tk-tp', 'any', 'none')}</label>`
                    + `<span class="mseg"><button data-tk="m-rr"${rrMode === 'rr' ? ' class="on"' : ''}>R:R</button><button data-tk="m-pct"${rrMode === 'pct' ? ' class="on"' : ''}>%</button></span>`
                    + (rrMode === 'rr' ? `<label class="sm">1 :${qn('tk-k', '0.1')}</label>` : `<label class="sm">Target${qn('tk-gp', '0.1')}%</label>`) + '</div>' : '')
                + '<div id="tk-body"></div>'
                + `<div class="tk-btns"><button class="tk-go ${sell ? 'dn' : 'up'}" data-tk="go" disabled>Approve ${side}</button><button data-tk="x">Cancel</button></div>`
                + (isQ ? '<p class="tk-note">Type your stop and target here, or drag their lines on the chart. Once placed, the bridge closes the trade at your stop, and MT5 holds the protective stop in case this PC or the bridge stops.</p>'
                    : '<p class="tk-note">Drag the red line of the box to move your stop: this follows. Once placed, the bridge closes the trade at your stop, and MT5 holds the protective stop in case this PC or the bridge stops.</p>');
        }
        if (isQ) {                                       // the boxes you are not typing in follow the lines (and the price, for the R:R and %)
            const k = r.tp != null ? rrK(r) : NaN;
            setIn(el('tk-sl'), r.sl, m.dp); setIn(el('tk-tp'), r.tp, m.dp);
            setIn(el('tk-k'), k > 0 ? k : NaN, 2, true); setIn(el('tk-gp'), k > 0 ? r.risk * k : NaN, 2, true);
        }
        const f = (v) => (v == null ? '—' : Number(v).toFixed(q ? q.digits : m.dp));
        const pc = (usd, sign) => (usd != null && q && q.balance > 0 ? ` · ${sign}${(usd / q.balance * 100).toFixed(2)}%` : '');   // of the balance, at the price now
        const row =(name, val, sub, usd, cls) => `<div class="${cls || ''}"><dt>${name}</dt><dd>${val}${sub ? `<small>${sub}</small>` : ''}</dd><span class="usd">${usd || ''}</span></div>`;
        el('tk-want').textContent = q ? `= ${money(q.risk_want)} of ${money(q.balance)}` : '';
        let html = '';
        if (q) {
            // the chance your stop and your target are touched before this hour ends (from the price now and the market's speed)
            const px = pxNow(), mv = moveLeft(), end = hhmm(hourEndS());
            const pS = q.soft != null ? touchP(r.dir * (px - q.soft)) : NaN, pT = q.tp != null ? touchP(r.dir * (q.tp - px)) : NaN;
            const chance = row(`Touched by ${end}`, `stop ${inTen(pS)}${q.tp != null ? `<br>target ${inTen(pT)}` : ''}`, `${minsTxt()} left · a normal move in that time: ${Number.isFinite(mv) ? f(mv) : '—'} points`, '', 'tk-ch');
            html += '<dl class="tk-rows">'
                + row('Price now', f(q.price), `spread ${f(q.spread)}`)
                + row('Lot', String(q.lot), q.lot_min ? `smallest ${q.lot_min}` : '')
                + row('Your stop', f(q.soft), `${f(q.soft_pts)} points${pc(q.soft_usd, '−')}`, q.soft_usd != null ? `−${money(q.soft_usd)}` : '', 'dn')
                + row('Protective stop', f(q.hard), `${f(q.hard_pts)} points · held by MT5`, q.hard_usd != null ? `−${money(q.hard_usd)}` : '', 'dn2')
                + (q.tp != null ? row('Target', f(q.tp), `${f(q.tp_pts)} points${q.rr ? ` · 1:${q.rr}` : ''}${pc(q.tp_usd, '+')}`, q.tp_usd != null ? `+${money(q.tp_usd)}` : '', 'up') : '')
                + chance
                + row('Trades this hour', `${q.hour.count} of ${q.hour.limit}`, q.hour.full ? `next at ${hhmm(q.hour.next)} UTC` : '')
                + '</dl>';
        }
        const probs = ticket.err ? [ticket.err] : q ? q.problems : [];
        if (probs.length) html += `<ul class="tk-prob">${probs.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>`;
        if (!q && !ticket.err) html += '<p class="tk-note">Asking MT5…</p>';
        const body = el('tk-body');
        if (body.dataset.h !== html) { body.innerHTML = html; body.dataset.h = html; }
        // the button itself is never replaced, so a tap is never lost to a refresh
        const real = !!(q && q.live), live = real && !q.block;   // real: MT5 is on a real account; live: and Live is on for it
        box.classList.toggle('live', live);
        const acct = !q ? 'MT5 · at the price now' : live ? `MT5 LIVE · account ${q.login}` : real ? `MT5 real account ${q.login} · Live off` : 'MT5 demo · at the price now';
        if (el('tk-acct').textContent !== acct) el('tk-acct').textContent = acct;
        const lt = live ? `LIVE · real money · account ${q.login} (${q.server})` : real ? `Real account ${q.login} · Live is off, so this can't be placed` : '', tl = el('tk-live');
        if (tl.textContent !== lt) tl.textContent = lt;
        tl.hidden = !real; tl.classList.toggle('off', real && !live);
        const go = box.querySelector('[data-tk="go"]'), ok = !!(q && q.ok && !ticket.err && !ticket.busy);
        const label = ticket.busy ? 'Sending…' : `Approve ${live ? 'LIVE ' : ''}${side}${q && q.ok ? ` ${q.lot} lots` : ''}`;
        if (go.textContent !== label) go.textContent = label;
        if (go.disabled !== !ok) go.disabled = !ok;
        box.hidden = false;
    }
    el('ticket').addEventListener('input', (e) => {
        if (!ticket) return;
        const id = e.target.id, v = num(e.target.value);
        if (id === 'tk-risk') {
            if (!(Number.isFinite(v) && v >= 0.05 && v <= 10)) return;
            const r = tkBox();
            if (r) {                                     // the box keeps the same risk %; in % mode your target % stays, so the target moves
                if (rrMode === 'pct' && r.tp != null) { const want = boxRisk(r) * rrK(r); if (want > 0) setK(r, want / v); }
                r.risk = v; if (r !== quick) saveRR(); if (sel && sel.kind === 'rr' && sel.id === r.id) renderSel(); dirty = true;
            }
            ticket.risk = v; if (quick) renderTicket(); tkSoon(); return;
        }
        if (ticket.rrId !== QUICK || !quick) return;    // Buy / Sell: the stop and target typed here (by price, R:R or %)
        const dp = MK.get(sym).dp, ent = quick.entry, dist = Math.abs(ent - quick.sl);
        if (id === 'tk-sl') { if (!Number.isFinite(v)) return; quick.sl = v; }
        else if (id === 'tk-tp') { if (e.target.value.trim() === '') quick.tp = null; else if (Number.isFinite(v)) quick.tp = v; else return; }
        else if (id === 'tk-k') { if (!(v > 0) || !(dist > 0)) return; quick.tp = +(ent + quick.dir * v * dist).toFixed(dp); }
        else if (id === 'tk-gp') { if (!(v > 0) || !(dist > 0)) return; quick.tp = +(ent + quick.dir * (v / quick.risk) * dist).toFixed(dp); }
        else return;
        dirty = true; renderTicket(); tkSoon();
    });
    el('ticket').addEventListener('click', (e) => {
        const b = e.target.closest('[data-tk]');
        if (!b) return;
        const a = b.dataset.tk;
        if (a === 'x') { closeTicket(); dirty = true; }
        if (a === 'go') approveTicket();
        if (a === 'side' && quick && Number(b.dataset.d) !== quick.dir) flipQuick();
        if (a === 'm-rr' || a === 'm-pct') { setRRMode(a === 'm-pct' ? 'pct' : 'rr'); renderTicket(); }
    });
    el('quick').addEventListener('click', (e) => { const b = e.target.closest('[data-q]'); if (b) { unlockSound(); openQuick(Number(b.dataset.q)); } });
    async function approveTicket() {
        const r = tkBox();
        if (!ticket || !r || ticket.busy || !ticket.q || !ticket.q.ok) return;
        const m = MK.get(sym), s = sym, q = ticket.q;
        // send exactly what the ticket shows: if the box moved or flipped since, read the new ticket first
        if (ticket.asked !== JSON.stringify(tkAsk(r))) { quoteTicket(); return; }
        ticket.busy = true; renderTicket();
        try {
            // live: the bridge only takes an order for a real account when the ticket you approved said LIVE
            const o = await bridgeCall('/nm/order', { sym: s, dir: q.dir, sl: q.soft, tp: q.tp, risk: q.risk_pct, approve: true, live: !!q.live });
            rr[s] = (rr[s] || []).filter((z) => z !== r); saveRR();          // the box becomes the trade's own lines
            closeTicket();
            flashHint(`${o.live ? 'LIVE ' : ''}${r.dir < 0 ? 'SELL' : 'BUY'} ${m.name} ${o.volume} lots placed at ${Number(o.price).toFixed(m.dp)} (#${o.ticket}). Risk to your stop ${money(o.risk)}. The bridge watches your stop.`);
            await pollBridge();
            sel = nmPos(o.ticket) ? { kind: 'pos', id: o.ticket } : null; renderSel();
        } catch (e) {
            if (ticket) { ticket.busy = false; ticket.err = e.http ? e.message : 'The bridge did not answer. Look at MT5 and the "Scanner MT5 bridge" window before you try again: the order may have gone in.'; renderTicket(); }
            pollBridge();
        }
        dirty = true;
    }

    // an open trade: drag its stop or target (sent to the bridge when you let go), or close it
    async function commitPos(hit) {
        const e = posEdit, p = e && nmPos(e.ticket);
        if (!e || !p || hit.part === 'open') { posEdit = null; return; }
        const part = hit.part, v = part === 'soft' ? e.soft : e.tp;
        if (v === (part === 'soft' ? p.soft : p.tp)) { posEdit = null; return; }
        try {
            const r = await bridgeCall('/nm/modify', part === 'soft' ? { ticket: p.ticket, sl: v } : { ticket: p.ticket, tp: v });
            Object.assign(p, { soft: r.soft, hard: r.hard, tp: r.tp });
            flashHint(part === 'soft' ? `Your stop is now ${fp(r.soft)}: −$${(Math.abs(r.soft - p.price_open) * p.volume).toFixed(2)} if it is hit. Protective stop ${fp(r.hard)}.` : `Target now ${fp(r.tp)}: +$${(Math.abs(r.tp - p.price_open) * p.volume).toFixed(2)} if it is hit.`);
        } catch (err) { flashHint(`Not moved: ${err.message}`); }
        posEdit = null; dirty = true; renderSel(); pollBridge();
    }
    // Edit R:R on an open trade: type (or drag) your stop and target, by price, by R:R (1:1 / 1:2 / 1:3) or by % of the balance, then Adjust
    let adjustBusy = false;
    async function adjustPos() {
        const bar = el('sel-bar'), er = bar.querySelector('[data-err]'), p = sel && nmPos(sel.id), e = posEdit;
        const tell = (t) => { if (er) er.textContent = t; };
        if (adjustBusy || !p || !e || e.ticket !== p.ticket) return;
        const q = quotes.get(p.sym), px = q ? q.price : NaN, sell = p.dir < 0;
        if (e.soft == null || !Number.isFinite(e.soft)) { tell('Type your stop.'); return; }
        if (Number.isFinite(px) && (sell ? e.soft <= px : e.soft >= px)) { tell(sell ? 'For a sell, your stop goes over the price now.' : 'For a buy, your stop goes under the price now.'); return; }
        if (e.tp != null && Number.isFinite(px) && (sell ? e.tp >= px : e.tp <= px)) { tell(sell ? 'For a sell, the target goes under the price now.' : 'For a buy, the target goes over the price now.'); return; }
        const btn = bar.querySelector('[data-a="adjust"]');
        adjustBusy = true; if (btn) { btn.disabled = true; btn.textContent = 'Sending…'; }
        try {
            const r = await bridgeCall('/nm/modify', { ticket: p.ticket, sl: e.soft, tp: e.tp == null ? null : e.tp });
            Object.assign(p, { soft: r.soft, hard: r.hard, tp: r.tp });
            if (sel && sel.id === p.ticket) sel.edit = false;
            posEdit = null;
            flashHint(`Adjusted: your stop ${fp(r.soft)} (${signed(posGain(p, r.soft))})${r.tp != null ? `, target ${fp(r.tp)} (${signed(posGain(p, r.tp))})` : ', no target'}. Protective stop ${fp(r.hard)}.`);
        } catch (err) { tell(`Not adjusted: ${err.message || NO_BRIDGE}`); }
        finally { adjustBusy = false; const b2 = el('sel-bar').querySelector('[data-a="adjust"]'); if (b2) { b2.disabled = false; b2.textContent = 'Adjust'; } }
        renderSel(); dirty = true; pollBridge();
    }
    async function closePos(tk) {
        const p = nmPos(tk);
        if (!p) return;
        const m = MK.get(p.sym) || { name: p.name, dp: p.digits };
        if (!window.confirm(`Close the ${p.dir < 0 ? 'sell' : 'buy'} on ${m.name} (${p.volume} lots) now, at the market price? It is ${signed(p.profit)} now.`)) return;
        try { const r = await bridgeCall('/nm/close', { ticket: tk }); flashHint(`Closed at ${Number(r.price).toFixed(m.dp)}.`); }
        catch (e) { flashHint(`Not closed: ${e.message}`); }
        pollBridge();
    }
    // the trade settings, kept by the bridge (Scanner\nightmare.json)
    function renderNmSettings() {
        const s = nm.st && nm.st.settings, f = el('nm-form');
        if (!s) { f.innerHTML = '<p class="empty">Start the MT5 bridge to see and change these.</p>'; return; }
        const nmb = (k, label, step, max) => `<label><span>${label}</span><input type="number" name="${k}" value="${s[k]}" step="${step}" min="0" max="${max}" inputmode="decimal"></label>`;
        f.innerHTML = `<fieldset><legend>Each trade</legend>${nmb('risk', 'Risk to your stop: % of the balance', 0.1, 10)}${nmb('pad', 'Protective stop: beyond yours by × the broker\'s smallest stop distance', 0.5, 10)}</fieldset>`
            + `<fieldset><legend>Your stop closes the trade</legend><label><select class="wide" name="soft_by"><option value="touch"${s.soft_by === 'touch' ? ' selected' : ''}>As soon as the price touches it</option><option value="close"${s.soft_by === 'close' ? ' selected' : ''}>When a 1m candle closes past it</option></select></label></fieldset>`
            + `<fieldset><legend>Limit</legend>${nmb('per_hour', 'Trades per hour', 1, 10)}</fieldset>`
            + '<div class="su-btns"><button type="submit" class="pri">Save</button></div><p class="su-msg" id="nm-msg"></p>';
    }
    el('nm-set').addEventListener('toggle', () => { if (el('nm-set').open) renderNmSettings(); });
    el('nm-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const f = el('nm-form'), msg = el('nm-msg');
        const s = { risk: Number(f.elements.risk.value), pad: Number(f.elements.pad.value), per_hour: Number(f.elements.per_hour.value), soft_by: f.elements.soft_by.value };
        try {
            const j = await bridgeCall('/nm/settings', { settings: s });
            if (nm.st) nm.st.settings = j.settings;
            renderNmSettings(); el('nm-msg').textContent = 'Saved. The next trade uses these.';
            pollBridge();
        } catch (err) { msg.className = 'su-msg err'; msg.textContent = `Not saved: ${err.message || NO_BRIDGE}`; }
    });

    // ---------------------------------------------------------------- trades: your chart trades, then the Scanner's book in this browser
    let trTab = 'open';
    function renderTrades() {
        const arrow = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d > 0 ? 'M7 17L17 7M9 7h8v8' : 'M7 7l10 10M17 9v8H9'}"/></svg>`;
        const open = trTab === 'open';
        const mine = open ? nmPositions() : nm.st ? nm.st.closed : [];
        const nmRows = mine.map((p) => {
            const m = MK.get(p.sym) || { name: p.name, dp: p.digits ?? 2 }, f = (v) => (v == null ? '—' : Number(v).toFixed(m.dp));
            const kind = open && nm.st && !nm.st.demo ? 'LIVE trade' : 'Chart trade';
            return `<div class="row nm" data-pos="${p.ticket}" data-sym="${esc(p.sym)}"><span class="ic ${p.dir > 0 ? 'up' : 'dn'}">${arrow(p.dir)}</span><span><b>${esc(m.name)} ${p.dir > 0 ? 'Buy' : 'Sell'} ${p.volume} lots</b>`
                + (open ? `<small>${kind} · in ${f(p.price_open)} · your stop ${f(p.soft)} · protective ${f(p.hard)}${p.tp ? ` · target ${f(p.tp)}` : ''}${Number.isFinite(posK(p, p)) ? ` · R:R ${kTxt(posK(p, p))}` : ''}</small><small>${dayHHMM(p.time)} UTC · #${p.ticket}</small>`
                    : `<small>Chart trade · in ${f(p.price_open)} → out ${f(p.price_close)} · ${esc(p.why)}</small><small>${dayHHMM(p.time)} → ${dayHHMM(p.time_close)} UTC</small>`)
                + `</span><span class="rt"><span class="pl ${p.profit >= 0 ? 'up' : 'dn'}">${signed(p.profit)}</span>${open ? `<button class="mini" data-edit="${p.ticket}" title="Change the R:R, your stop and the target">Edit R:R</button><button class="mini dn" data-close="${p.ticket}">Close</button>` : ''}</span></div>`;
        });
        const S = store.get('scanner_v1', null);
        const list = S ? [...(S.trades || []).map((t) => ({ ...t, src: 'Scanner paper' })), ...((S.mt5 && S.mt5.trades) || []).map((t) => ({ ...t, src: 'Scanner MT5 demo' }))] : [];
        const xs = open ? list.filter((t) => t.open).sort((a, b) => b.t - a.t) : list.filter((t) => !t.open).sort((a, b) => (b.exitT || 0) - (a.exitT || 0)).slice(0, 60);
        const scanRows = xs.map((t) => {
            const m = MK.get(t.sym) || { dp: 2, name: t.name || t.sym }, q = quotes.get(t.sym);
            let res = '';
            if (t.open) { const r = q && t.R ? (t.dir * (q.price - t.entry) - (t.spread || 0)) / t.R : NaN; res = Number.isFinite(r) ? `<span class="pl ${r >= 0 ? 'up' : 'dn'}">${r >= 0 ? '+' : ''}${r.toFixed(2)}R</span>` : ''; }
            else { const pnl = t.pnl || 0; res = `<span class="pl ${pnl >= 0 ? 'up' : 'dn'}">${pnl >= 0 ? '+' : '−'}$${Math.abs(pnl).toFixed(2)}</span>`; }
            return `<div class="row"><span class="ic ${t.dir > 0 ? 'up' : 'dn'}">${arrow(t.dir)}</span><span><b>${esc(m.name)} ${t.dir > 0 ? 'Buy' : 'Sell'}</b>`
                + `<small>${t.src} · in ${Number(t.entry).toFixed(m.dp)} · stop ${Number(t.sl).toFixed(m.dp)}${t.open ? '' : ` · ${esc(t.why || 'closed')}`}</small>`
                + `<small>${dayHHMM(t.t)} UTC${t.open ? '' : ` → ${dayHHMM(t.exitT)}`}</small></span>${res}</div>`;
        });
        const rows = [...nmRows, ...scanRows];
        const html = rows.length ? rows.join('') : `<p class="empty">${open ? 'No active trades.' : 'No closed trades yet.'}</p>`;
        // the same trades as before: only their $ / R change, so the Close buttons stay put and a tap is never lost
        const box = el('tr-list'), plRe = /<span class="pl ([^"]*)">([^<]*)<\/span>/g, key = html.replace(plRe, '');
        if (box.dataset.k === key) {
            const els = box.querySelectorAll('.pl');
            [...html.matchAll(plRe)].forEach((x, i) => { const e = els[i]; if (e && e.textContent !== x[2]) { e.textContent = x[2]; e.className = `pl ${x[1]}`; } });
        } else { box.innerHTML = html; box.dataset.k = key; }
    }
    el('tr-seg').addEventListener('click', (e) => { const b = e.target.closest('[data-tr]'); if (!b) return; trTab = b.dataset.tr; for (const x of el('tr-seg').children) x.classList.toggle('on', x === b); renderTrades(); });
    el('tr-list').addEventListener('click', (e) => {
        const c = e.target.closest('[data-close]');
        if (c) { closePos(Number(c.dataset.close)); return; }
        const r = e.target.closest('[data-pos]');
        if (!r) return;
        const tk = Number(r.dataset.pos);
        if (!nmPos(tk)) return;                         // a closed one: nothing to show on the chart
        setSym(r.dataset.sym);
        sel = { kind: 'pos', id: tk, edit: !!e.target.closest('[data-edit]') }; posEdit = null; renderSel(); dirty = true;
    });
    setInterval(renderTrades, 3000);

    // ---------------------------------------------------------------- Setup: the MACD crosses (setup.js), shown and rung here
    // The best ones (your Ring for / chance / side / markets) ring once: a chime, a pop-up, a line at the bottom of the chart
    // and Telegram if ticked. Tap one: the chart opens that market on the setup's candle, with an arrow under the cross candle.
    function chime(short) {
        if (!actx || actx.state !== 'running') return;
        try {
            const t = actx.currentTime, o = actx.createOscillator(), g = actx.createGain(), len = short ? 0.25 : 0.66;
            o.type = 'sine';
            (short ? [0] : [0, 0.22, 0.44]).forEach((d, i) => o.frequency.setValueAtTime(short ? 1320 : i % 2 ? 1320 : 880, t + d));
            g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.35, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + len);
            o.connect(g).connect(actx.destination); o.start(t); o.stop(t + len + 0.04);
        } catch { /* no sound here */ }
    }
    /** One ring per setup in this browser: when the crosses page (or another Terminal tab) has rung it already, stay quiet. */
    function firstToRing(id) {
        const l = store.get('cx_sent', []), list = Array.isArray(l) ? l : [];
        if (list.includes(id)) return false;
        store.set('cx_sent', [...list, id].slice(-80));
        return true;
    }
    let suUnseen = 0, suNote = '';
    function setupAlert(ev) {
        if (suView !== 'cross') return;                       // the MACD crosses are off the Setup tab: they do not ring
        const m = ev.m, tfn = setup.TFN[ev.G], end = hhmm(setup.hourOf(setup.nowS()) + 3600), mk = MK.get(m.sym);
        let title, body = '', icon, snd = null, t;
        if (ev.type === 'cross' || ev.type === 'early') {
            const up = ev.x.side > 0; t = ev.x.t;
            title = `${m.name}: ${tfn} MACD bars ${ev.type === 'early' ? 'forming ' : ''}${up ? 'ABOVE' : 'BELOW'} the line`;
            body = (ev.type === 'early' ? `The ${hhmm(t)} candle is still forming (it closes at ${hhmm(t + ev.G)}) and can still go back. ` : `The ${hhmm(t)} candle closed across. `)
                + `Chance of a new hour ${up ? 'high' : 'low'} by ${end}: ${Math.round(ev.w.chance * 100)}%.${ev.x.h != null ? ` MACD height ${ev.x.h}% of a usual bar.` : ''} Price ${fp(ev.w.price, mk)}, hour high ${fp(ev.w.hi, mk)}, low ${fp(ev.w.lo, mk)}.`;
            icon = ev.type === 'early' ? '⏳' : up ? '▲' : '▼'; snd = 'full';
        } else if (ev.type === 'confirmed') {
            t = ev.t; title = `${m.name}: confirmed — the ${hhmm(t)} ${tfn} candle closed with the bars ${ev.side > 0 ? 'ABOVE' : 'BELOW'} the line`; icon = '✅'; snd = 'short';
        } else { t = ev.t; title = `${m.name}: went back — the ${hhmm(t)} ${tfn} candle closed without the cross`; icon = '↩️'; }
        setupLog.unshift({ at: nowSec(), sym: m.sym, icon, title }); setupLog = setupLog.slice(0, 12);
        m.flash = Date.now(); suDirty = true;
        if (!tool) flashHint(`${icon} ${title}`);
        if (el('p-setup').hidden || (isPhone() && document.body.dataset.view !== 'setup') || (!isPhone() && !panes.r)) { suUnseen++; renderSuBadge(); }
        if (!firstToRing(`${m.sym}|${ev.type}|${t}|${ev.G}`)) return;          // the crosses page rang this one already
        if (setup.S.sound && snd) chime(snd === 'short');
        notify(title, body, `setup-${m.sym}`);
        if (setup.S.tg) bridgeCall('/tg/send', { text: `${icon} ${title}${body ? `\n${body}` : ''}` }).catch(() => { suNote = 'Telegram: the bridge refused or is not running.'; suDirty = true; });
    }
    function renderSuBadge() {
        const n = setup ? setup.pick(setup.ranked()).length : 0;
        if (suView === 'cross') el('su-n').textContent = n ? String(n) : '';
        const b = el('su-dot'); if (b) b.hidden = !suUnseen;
        const w = el('wide-dot'); if (w) w.hidden = !(suUnseen && !panes.r && !isPhone());   // a setup rang while the panel was hidden
    }

    function renderSetupForm() {
        if (!setup) { el('su-form').innerHTML = '<p class="empty">setup.js did not load.</p>'; return; }
        const S = setup.S, opt = (list, v) => list.map(([k, t]) => `<option value="${k}"${v === k ? ' selected' : ''}>${t}</option>`).join('');
        if (suView !== 'cross') {
            el('su-form').innerHTML = `<div class="su-mk">${setup.LIST.map(([s, name]) => `<label class="chip${S.off.includes(s) ? '' : ' on'}"><input type="checkbox" data-sumk="${s}"${S.off.includes(s) ? '' : ' checked'}> ${esc(name)}</label>`).join('')}</div>`
                + `<div class="su-checks"><label><input type="checkbox" data-sub="sound"${S.sound ? ' checked' : ''}> Sound</label><label><input type="checkbox" data-sub="tg"${S.tg ? ' checked' : ''}> Telegram</label></div>`
                + `<label class="su-f"><span>Smallest swing</span><select data-swmult>${[5, 10, 15, 20, 30, 50, 80].map((v) => `<option value="${v}"${finder && finder.mult === v ? ' selected' : ''}>${v} × the spread</option>`).join('')}</select></label>`
                + '<div class="su-test"><button type="button" data-sutest>Test alert</button><span id="su-reach"></span></div>';
            checkReach(); return;
        }
        el('su-form').innerHTML = `<div class="su-f"><span>Candle</span><span class="seg small su-seg">${setup.TFS.map((g) => `<button type="button" data-sug="${g}" class="${g === setup.G ? 'on' : ''}">${setup.TFN[g]}</button>`).join('')}</span></div>`
            + `<label class="su-f"><span>Ring for</span><select data-sus="top">${opt([[1, 'Top 1'], [3, 'Top 3'], [5, 'Top 5'], [10, 'All that pass']], S.top)}</select></label>`
            + `<label class="su-f"><span>Chance at least</span><select data-sus="min">${opt([[0, 'any'], [30, '30%'], [50, '50%'], [70, '70%']], S.min)}</select></label>`
            + `<label class="su-f"><span>Bars</span><select data-sus="side">${opt([[0, 'above or below'], [1, 'above only'], [-1, 'below only']], S.side)}</select></label>`
            + `<label class="su-f"><span>MACD height at least</span><select data-sus="h">${opt(setup.HS.map((h) => [h, h ? `${h}% of a usual bar` : 'off (ring any height)']), S.h)}</select></label>`
            + '<p class="su-hint">The MACD height = how tall the cross bar is against that market\'s usual bar (100% = usual). Short bars = price has been going sideways. A cross under your line shows as short and does not ring. The line is drawn in the MACD on the chart.</p>'
            + `<div class="su-mk">${setup.LIST.map(([s, name]) => `<label class="chip${S.off.includes(s) ? '' : ' on'}"><input type="checkbox" data-sumk="${s}"${S.off.includes(s) ? '' : ' checked'}> ${esc(name)}</label>`).join('')}</div>`
            + `<div class="su-checks"><label><input type="checkbox" data-sub="early"${S.early ? ' checked' : ''}> Early (while the candle forms)</label><label><input type="checkbox" data-sub="sound"${S.sound ? ' checked' : ''}> Sound</label><label><input type="checkbox" data-sub="tg"${S.tg ? ' checked' : ''}> Telegram</label></div>`
            + '<div class="su-test"><button type="button" data-sutest>Test alert</button><span id="su-reach"></span></div>';
        checkReach();
    }
    el('su-form').addEventListener('click', (e) => {
        if (!setup) return;
        const g = e.target.closest('[data-sug]');
        if (g) { setup.setG(Number(g.dataset.sug)); renderSetupForm(); suDirty = true; dirty = true; return; }
        if (e.target.closest('[data-sutest]')) {
            unlockSound();
            setTimeout(() => {
                const t = 'Test: Setup alerts reach you', b = `Watching ${setup.watched().length} markets on 30s candles.`;
                if (setup.S.sound) chime(false);
                notify(t, b, 'setup-test');
                if (setup.S.tg) bridgeCall('/tg/send', { text: `🔔 ${t}\n${b}` }).catch(() => { suNote = 'Telegram: the bridge refused or is not running.'; suDirty = true; });
                flashHint(`🔔 ${t}. If a part did not come, the line under Test says why.`);
                checkReach();
            }, 150);
        }
    });
    el('su-form').addEventListener('change', (e) => {
        if (!setup) return;
        const s = e.target.closest('[data-sus]'), mk = e.target.closest('[data-sumk]'), b = e.target.closest('[data-sub]');
        if (s) setup.set(s.dataset.sus, Number(s.value));
        if (mk) { setup.set('off', mk.checked ? setup.S.off.filter((x) => x !== mk.dataset.sumk) : [...new Set([...setup.S.off, mk.dataset.sumk])]); renderSetupForm(); }
        if (b) { setup.set(b.dataset.sub, b.checked); if (b.dataset.sub === 'sound' && b.checked) unlockSound(); checkReach(); }
        suDirty = true; dirty = true;
    });
    /** What can reach you: the sound, pop-ups, Telegram. */
    async function checkReach() {
        if (!setup || !el('su-reach')) return;
        let tg = null;
        if (setup.S.tg) { try { tg = await bridgeCall('/tg/status'); } catch { tg = { down: true }; } }
        const snd = !setup.S.sound ? 'off' : actx && actx.state === 'running' ? 'ready' : 'tap the page once';
        const pop = !('Notification' in window) ? 'none in this browser' : Notification.permission === 'granted' ? 'allowed' : Notification.permission === 'denied' ? 'blocked (allow them in the site settings)' : 'not on yet (Alerts tab, Turn on)';
        const tgs = !setup.S.tg ? 'off' : tg.down ? 'the bridge is not running' : !tg.configured ? 'not set up (Scanner page, Settings, Telegram)' : !tg.paired ? 'set up but not paired' : 'set up';
        const ok = (v) => v === 'ready' || v === 'allowed' || v === 'set up';
        const r = el('su-reach');
        if (r) r.innerHTML = [['Sound', snd], ['Pop-ups', pop], ['Telegram', tgs]].map(([k, v]) => `<span class="${ok(v) ? 'ok' : v === 'off' ? '' : 'bad'}">${k}: ${esc(v)}</span>`).join('');
    }
    setInterval(() => { if (setup && !el('su-set').hidden && el('su-set').open) checkReach(); }, 5000);
    el('su-set').addEventListener('toggle', () => { if (el('su-set').open) checkReach(); });

    /** One button per market, kept across refreshes (only its words change), so a tap is never lost. */
    function syncList(box, items, empty) {
        if (!items.length) { const h = `<p class="empty">${empty}</p>`; if (box._h !== h) { box.innerHTML = h; box._h = h; } return; }
        if (box._h && !box.querySelector('[data-k]')) box.innerHTML = '';
        box._h = '';
        const have = new Map([...box.querySelectorAll(':scope > [data-k]')].map((c) => [c.dataset.k, c])), want = new Set(items.map((it) => it.k));
        for (const [k, c] of have) if (!want.has(k)) c.remove();
        items.forEach((it, i) => {
            let c = have.get(it.k);
            if (!c) { c = document.createElement('button'); c.type = 'button'; c.dataset.k = it.k; c.dataset.su = it.k; }
            if (c.className !== it.cls) c.className = it.cls;
            if (c._h !== it.html) { c.innerHTML = it.html; c._h = it.html; }
            if (box.children[i] !== c) box.insertBefore(c, box.children[i] || null);
        });
    }
    /** The lists keep their order for 15 s at a time (the numbers still change), so a market does not jump away from your
     *  finger; a market joining or leaving a list re-orders it at once. */
    const suOrder = { top: [], all: [], at: 0 };
    function steady(rows, key, renew) {
        const syms = rows.map((r) => r.m.sym), was = suOrder[key];
        const same = was.length === syms.length && syms.every((s) => was.includes(s));
        if (!same || renew) { suOrder[key] = syms; return rows; }
        return [...rows].sort((a, b) => was.indexOf(a.m.sym) - was.indexOf(b.m.sym));
    }
    function renderSetup() {
        suDirty = false;
        if (!setup) return;
        const now = setup.nowS(), H0 = setup.hourOf(now), left = Math.max(0, Math.floor((H0 + 3600 - now) / 60)), S = setup.S, G = setup.G, end = hhmm(H0 + 3600);
        const fresh = setup.ranked(), renew = Date.now() - suOrder.at > 15000;
        if (renew) suOrder.at = Date.now();
        const rows = steady(fresh, 'all', renew), top = steady(setup.pick(fresh), 'top', renew);
        const any = rows.some((r) => r.w.chance != null), topSet = new Set(top.map((r) => r.m.sym));
        const head = `<span class="eng-t"><b>MACD crosses · ${setup.TFN[G]} candles</b><span>${hhmm(H0)}–${end} UTC · ${left} min left · ${setup.loaded() ? `watching ${setup.watched().length} markets` : 'loading the markets…'}${suNote ? ` · ${esc(suNote)}` : ''}</span></span>`;
        if (el('su-head')._h !== head) { el('su-head').innerHTML = head; el('su-head')._h = head; }
        el('su-top-h').textContent = S.top >= 10 ? 'All that pass, right now' : `Top ${S.top} right now`;
        syncList(el('su-top'), top.map(({ m, w }) => {
            const x = setup.active(m), up = x.side > 0, mk = MK.get(m.sym), fresh = m.flash && Date.now() - m.flash < 6000;
            return { k: m.sym, cls: `su-card ${up ? 'up' : 'dn'}${x.forming ? ' forming' : ''}${fresh ? ' new' : ''}${m.sym === sym ? ' cur' : ''}`,
                html: `<span class="su-l"><b>${esc(m.name)}</b><em>${x.forming ? (up ? '▲ Forming above the line' : '▼ Forming below the line') : up ? '▲ Bars above the line' : '▼ Bars below the line'}</em>`
                    + `<small>${x.forming ? `the ${hhmm(x.t)} candle is still forming · closes ${hhmm(x.t + G)}` : `from the ${hhmm(x.t)} candle`}${x.h != null ? ` · MACD height ${x.h}%` : ''}</small></span>`
                    + `<span class="su-r"><b>${Math.round(w.chance * 100)}%</b><small>new hour ${up ? 'high' : 'low'} by ${end}</small></span>`
                    + `<small class="su-px">Price ${fp(w.price, mk)} · hour high ${fp(w.hi, mk)} · low ${fp(w.lo, mk)}</small>` };
        }), !setup.watched().length ? 'No markets ticked: tick at least one in Setup settings.'
            : !setup.loaded() ? 'Loading the markets…'
            : any ? `There are crosses this hour (below), but none pass your settings (side, lowest chance${S.h ? ` or MACD height ${S.h}%` : ''}).`
            : `No MACD cross yet this hour. The first one shows here the moment ${S.early ? 'its forming bar goes across the line' : 'its candle closes'}.`);
        el('su-all-h').textContent = `All ${setup.watched().length} markets`;
        syncList(el('su-all'), rows.map(({ m, w }) => {
            const x = setup.active(m), has = w.chance != null, h = has ? x.h : m.hLive, short = S.h && h != null && h < S.h;
            const side = has ? (x.forming ? (x.side > 0 ? '▲ forming above' : '▼ forming below') : x.side > 0 ? '▲ above the line' : '▼ below the line') : m.side > 0 ? '▲ above the line' : m.side < 0 ? '▼ below the line' : '–';
            const from = has ? `${hhmm(x.t)}${x.forming ? ' (forming)' : ''}` : m.sinceT ? `since ${hhmm(m.sinceT)}${m.sinceT < H0 ? ', before this hour' : ''}` : '';
            const hTxt = h != null ? ` · <span class="su-h${short ? ' short' : ''}">MACD ${h}%${short ? ' short' : ''}</span>` : '';
            return { k: m.sym, cls: `su-line${has ? '' : ' off'}${m.sym === sym ? ' cur' : ''}`,
                html: `<b>${topSet.has(m.sym) ? '🔔 ' : ''}${esc(m.name)}</b><small><span class="${(has ? x.side : m.side) > 0 ? 'up' : 'dn'}">${side}</span>${from ? ` · ${from}` : ''}${hTxt}</small>`
                    + `<span class="su-ch">${has ? `<b>${Math.round(w.chance * 100)}%</b> new ${x.side > 0 ? 'high' : 'low'}` : 'no cross yet'}</span>` };
        }), 'Loading the markets…');
        const log = setupLog.length ? setupLog.map((a) => `<div class="su-log"><span>${a.icon}</span><span>${esc(a.title)}<small>${hhmm(a.at)} UTC</small></span></div>`).join('') : '<p class="empty">Nothing yet.</p>';
        if (el('su-log')._h !== log) { el('su-log').innerHTML = log; el('su-log')._h = log; }
        renderSuBadge();
    }
    setInterval(() => { if (setup && suView === 'cross') renderSetup(); }, 1000);
    /** Tap a setup: that market on the chart, on the setup's candle. */
    function showSetup(s) {
        if (!setup || !MK.has(s)) return;
        const g = setup.G, tfCh = tf !== g;
        if (tfCh) { tf = g; store.set('oo_tf', tf); renderTf(); }
        if (s !== sym) setSym(s);
        else { if (tfCh) { bars = []; loadChart({ fit: true }); } if (isPhone()) setView('chart'); }
        flashHint(`${MK.get(s).name} on ${setup.TFN[g]}: the arrow in the MACD marks the cross candle.`);
        dirty = true;
    }
    for (const id of ['su-top', 'su-all']) el(id).addEventListener('click', (e) => { const b = e.target.closest('[data-su]'); if (b) showSetup(b.dataset.su); });


    // ---------------------------------------------------------------- Setup: the swing reader (marks.js), his rule of 14 Dec
    // Swing from the last turn; a 30s close back past its 25% with the MACD agreeing = entry; stop at the swing's end, target 1:1.7.
    // It flags in the list. Nothing rings, pops up or goes to Telegram: you look and place the trade.
    const hms = (t) => new Date(t * 1000).toISOString().slice(11, 19);
    const lowHigh = (low) => (low ? 'low' : 'high');
    const bs = (side) => (side > 0 ? 'BUY' : 'SELL');
    function finderAlert(ev) {
        const m = ev.m, s = ev.s, mk = MK.get(m.sym), T = s.tr;
        let title, icon;
        if (ev.type === 'entry') { title = `${m.name}: ${bs(T.side)} at ${fp(T.price, mk)} – stop ${fp(T.stop, mk)}, target ${fp(T.tp, mk)}`; icon = T.side > 0 ? '▲' : '▼'; }
        else if (ev.type === 'amber') { title = `${m.name}: amber – past the 25% (${fp(s.p25, mk)}), waiting for the MACD`; icon = '●'; }
        else if (ev.type === 'target') { title = `${m.name}: the ${bs(T.side).toLowerCase()} reached its target ${fp(T.tp, mk)}`; icon = '✓'; }
        else { title = `${m.name}: the ${bs(T.side).toLowerCase()} hit its stop ${fp(T.stop, mk)}`; icon = '✕'; }
        fdLog.unshift({ at: nowSec(), sym: m.sym, icon, title }); fdLog = fdLog.slice(0, 20);
        fdDirty = true;
    }
    function renderFinder() {
        fdDirty = false;
        if (!finder) { el('fd-head').textContent = 'marks.js did not load.'; return; }
        const rows = finder.rows(), W = finder.watched().length, TOP = { entry: 1, ride: 1, amber: 1 };
        const top = rows.filter((m) => m.sig && TOP[m.sig.state]);
        const head = `<span class="eng-t"><b>Swing 25% + MACD · 30s</b><span>${finder.loaded() ? `watching ${W} markets` : `loading the markets… ${finder.loadedN()} of ${W}`} · ${hms(Math.floor(finder.nowS()))} UTC${finder.note ? ` · ${esc(finder.note)}` : ''}</span></span>`;
        if (el('fd-head')._h !== head) { el('fd-head').innerHTML = head; el('fd-head')._h = head; }
        el('fd-top-h').textContent = top.length ? `Flagged now (${top.length})` : 'Flagged now';
        const swTxt = (s, mk) => `swing ${s.fall ? 'down' : 'up'} from ${fp(s.turnP, mk)} to ${fp(s.extP, mk)} · ${Math.round(s.legSp)} spreads`;
        const macdTxt = (s) => `MACD bar ${s.macdNow > 0 ? 'above' : 'below'} zero, ${s.macdShrink ? 'shrinking' : 'growing'}`;
        syncList(el('fd-top'), top.map((m) => {
            const s = m.sig, mk = MK.get(m.sym), cur = m.sym === sym ? ' cur' : '', T = s.tr;
            if (s.state === 'amber') return { k: m.sym, cls: `su-card am${cur}`,
                html: `<span class="su-l"><b>${esc(m.name)}</b><em>● Possible ${lowHigh(s.fall)} · wait for the MACD</em>`
                    + `<small>30s closed past the 25% at ${hms(s.amberT + 30)} · ${macdTxt(s)}, not agreeing yet</small></span>`
                    + `<span class="su-r"><b>AMBER</b><small>25% crossed</small></span>`
                    + `<small class="su-px">${swTxt(s, mk)} · 25% ${fp(s.p25, mk)} · price ${fp(s.price, mk)}</small>` };
            const up = T.side > 0;
            return { k: m.sym, cls: `su-card ${up ? 'up' : 'dn'}${cur}`,
                html: `<span class="su-l"><b>${esc(m.name)}</b><em>${up ? '▲ BUY' : '▼ SELL'} · ${s.state === 'entry' ? '25% crossed, MACD agrees' : `in since ${hms(T.t + 30)}`}</em>`
                    + `<small>${s.state === 'entry' ? `30s close at ${hms(T.t + 30)} · ` : ''}${macdTxt(s)}</small></span>`
                    + `<span class="su-r"><b>${up ? 'GREEN' : 'RED'}</b><small>${s.state === 'entry' ? 'entry' : 'riding'}</small></span>`
                    + `<small class="su-px">In at ${fp(T.price, mk)} · stop ${fp(T.stop, mk)} · target ${fp(T.tp, mk)} (1:${finder.RR})${s.ok ? ` · turns against you past ${fp(s.p25, mk)}` : ''} · price ${fp(s.price, mk)}</small>` };
        }), !W ? 'No markets ticked: tick at least one in Setup settings.' : !finder.loaded() && !top.length ? 'Loading the markets…' : 'Nothing flagged right now. A market shows here when a 30s candle closes back past the 25% of its swing.');
        el('fd-all-h').textContent = `All ${W} markets`;
        syncList(el('fd-all'), rows.map((m) => {
            const s = m.sig, mk = MK.get(m.sym);
            let st = 'loading…', flag = '';
            if (m.ready && !s) st = 'no swing yet';
            else if (s) {
                const T = s.tr;
                if (s.state === 'entry') { st = `${bs(T.side)} · 25% crossed, MACD agrees ${hms(T.t + 30)}`; flag = T.side > 0 ? 'up' : 'dn'; }
                else if (s.state === 'ride') { st = `in the ${bs(T.side).toLowerCase()} since ${hms(T.t + 30)}`; flag = T.side > 0 ? 'up' : 'dn'; }
                else if (s.state === 'amber') { st = `possible ${lowHigh(s.fall)} · 25% crossed ${hms(s.amberT + 30)}, waiting for the MACD`; flag = 'am'; }
                else if (s.state === 'target') st = `the ${bs(T.side).toLowerCase()} reached its target ${hms(T.doneT + 30)}`;
                else if (s.state === 'failed') st = `the ${bs(T.side).toLowerCase()} hit its stop ${hms(T.doneT + 30)}`;
                else if (s.state === 'small') st = `${swTxt(s, mk)} · too small (needs more than ${finder.mult} spreads)`;
                else st = swTxt(s, mk);
            }
            return { k: m.sym, cls: `su-line${flag ? '' : ' off'}${m.sym === sym ? ' cur' : ''}`,
                html: `<b>${esc(m.name)}</b><small>${flag ? `<span class="${flag}">${esc(st)}</span>` : esc(st)}</small>`
                    + `<span class="su-ch">${s && s.ok ? `<b>${Math.max(0, Math.round(s.back * 100))}%</b> back` : ''}</span>` };
        }), 'Loading the markets…');
        const log = fdLog.length ? fdLog.map((a) => `<div class="su-log"><span>${a.icon}</span><span>${esc(a.title)}<small>${hms(a.at)} UTC</small></span></div>`).join('') : '<p class="empty">Nothing yet.</p>';
        if (el('fd-log')._h !== log) { el('fd-log').innerHTML = log; el('fd-log')._h = log; }
        el('su-n').textContent = '';
    }
    el('su-form').addEventListener('change', (e) => {         // the smallest swing that counts, in spreads
        const x = e.target.closest('[data-swmult]');
        if (!x || !finder) return;
        const v = Math.max(1, +x.value || 20); store.set('oo_swmult2', v); finder.setMult(v); fdDirty = true; dirty = true;
    });
    setInterval(() => { if (finder && suView === 'marks') renderFinder(); }, 1000);
    /** Tap a market: it opens on the 30 s chart. */
    function showMark(s) {
        if (!MK.has(s)) return;
        const tfCh = tf !== TICK_TF;
        if (tfCh) { tf = TICK_TF; store.set('oo_tf', tf); renderTf(); }
        if (s !== sym) setSym(s);
        else { if (tfCh) { bars = []; loadChart({ fit: true }); } if (isPhone()) setView('chart'); }
        flashHint(`${MK.get(s).name} on 30s.`);
        dirty = true;
    }
    for (const id of ['fd-top', 'fd-all']) el(id).addEventListener('click', (e) => { const b = e.target.closest('[data-su]'); if (b) showMark(b.dataset.su); });
    function renderSuView() {
        for (const b of el('su-view').querySelectorAll('[data-suv]')) b.classList.toggle('on', b.dataset.suv === suView);
        el('su-marks').hidden = suView !== 'marks'; el('su-cross').hidden = suView !== 'cross';
        if (suView === 'marks') renderFinder(); else renderSetup();
    }
    el('su-view').addEventListener('click', (e) => { const b = e.target.closest('[data-suv]'); if (!b) return; suView = b.dataset.suv === 'cross' ? 'cross' : 'marks'; store.set('oo_suview', suView); renderSuView(); });

    // ---------------------------------------------------------------- views (phone: one at a time) and the side tabs
    const isPhone = () => window.matchMedia('(max-width: 1023px)').matches;
    function setView(v) {
        document.body.dataset.view = v;
        for (const b of document.querySelectorAll('#bottom [data-view]')) b.classList.toggle('on', b.dataset.view === v);
        if (v === 'alerts' || v === 'trades' || v === 'setup') setSideTab(v);
        if (v === 'chart') dirty = true;
    }
    function setSideTab(t) {
        for (const b of document.querySelectorAll('#side-tabs [data-side]')) b.classList.toggle('on', b.dataset.side === t);
        el('p-alerts').hidden = t !== 'alerts'; el('p-trades').hidden = t !== 'trades'; el('p-setup').hidden = t !== 'setup';
        if (t === 'trades') renderTrades();
        if (t === 'setup') { suUnseen = 0; renderSuView(); }
    }
    function openSide(t) { if (isPhone()) setView(t); else { if (!panes.r) setPanes(panes.l, true); setSideTab(t); } }
    el('bottom').addEventListener('click', (e) => { const b = e.target.closest('[data-view]'); if (b) setView(b.dataset.view); });
    el('side-tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-side]'); if (b) setSideTab(b.dataset.side); });
    el('mkt-pick').addEventListener('click', () => { if (isPhone()) setView('markets'); else setPanes(true, panes.r); });

    // ---------------------------------------------------------------- chart only (PC): hide the market list, the side panel, or both
    function renderPanes() {
        document.body.classList.toggle('no-l', !panes.l); document.body.classList.toggle('no-r', !panes.r);
        const only = !panes.l && !panes.r, b = el('wide-btn');
        b.classList.toggle('on', only); b.setAttribute('aria-pressed', String(only));
        b.title = only ? 'Show the side panels again' : 'Chart only: hide both side panels';
        renderSuBadge(); dirty = true;
    }
    function setPanes(l, r) {
        panes = { l: !!l, r: !!r }; store.set('oo_panes', panes);
        if (panes.r && !el('p-setup').hidden) suUnseen = 0;
        renderPanes();
    }
    el('wide-btn').addEventListener('click', () => (panes.l || panes.r ? setPanes(false, false) : setPanes(true, true)));
    el('mk-hide').addEventListener('click', () => setPanes(false, panes.r));
    el('side-hide').addEventListener('click', () => setPanes(panes.l, false));

    // ---------------------------------------------------------------- light / dark
    const SUN = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4.2"/><path d="M12 2.5v2.2M12 19.3v2.2M4.6 4.6l1.6 1.6M17.8 17.8l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.6 19.4l1.6-1.6M17.8 6.2l1.6-1.6"/></svg>';
    const MOON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.5 14.2A8.5 8.5 0 0 1 9.8 3.5a8.5 8.5 0 1 0 10.7 10.7z"/></svg>';
    function renderTheme() {
        const dark = document.documentElement.dataset.theme === 'dark';
        el('theme').innerHTML = dark ? SUN : MOON;
        el('theme').setAttribute('aria-label', dark ? 'Switch to light mode' : 'Switch to dark mode');
        document.querySelector('meta[name="theme-color"]').setAttribute('content', dark ? '#141922' : '#ffffff');
        readColors(); dirty = true;
    }
    el('theme').addEventListener('click', () => {
        const t = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
        document.documentElement.dataset.theme = t; store.set('oo_theme', t); renderTheme();
    });

    // ---------------------------------------------------------------- go
    window.addEventListener('keydown', (e) => { if (e.target.closest && e.target.closest('input')) return; if (e.key === 'Escape') { setTool(null); sel = null; measure = null; closeTicket(); renderSel(); dirty = true; } if ((e.key === 'Delete' || e.key === 'Backspace') && sel && e.target === document.body) el('sel-bar').querySelector('[data-a="del"]')?.click(); });
    alerts = readAlerts();
    renderTheme(); renderTf(); renderCtype(); renderMagnet(); renderCross(); renderHide(); renderMarkets(); renderHeader(); renderAlerts(); renderBell(); renderNotify(); renderTrades();
    renderNmStatus(); renderNmSettings(); renderSetupForm(); setSideTab('setup'); renderPanes(); if (finder) finder.start();
    // ---------------------------------------------------------------- Stochastic Oscillator, as MT5 draws it (1.33.0)
    // %K period, %D period, slowing (5, 3, 3), price field Low/High, simple average. Main = 100 × the sum over the slowing of
    // (close − lowest low of the %K period) ÷ the sum of (highest high − lowest low); signal = the average of the last %D mains.
    // Main is the solid sea-green line, signal the dashed red one, levels at 20 and 80. Tap its name to change the three numbers.
    let stochSet = store.get('oo_stoch', null), stochMemo = null;
    if (!stochSet || !(stochSet.k >= 1 && stochSet.d >= 1 && stochSet.s >= 1)) stochSet = { k: 5, d: 3, s: 3 };
    function computeStoch() {
        const n = bars.length, last = bars[n - 1], { k, d, s } = stochSet, key = `${sym}|${tf}|${bars[0].t}|${n}|${last.c}|${last.h}|${last.l}|${k}|${d}|${s}`;
        if (stochMemo && stochMemo.key === key) return stochMemo;
        const hh = new Float64Array(n), ll = new Float64Array(n), main = new Array(n).fill(NaN), sig = new Array(n).fill(NaN);
        for (let i = k - 1; i < n; i++) { let h = -Infinity, l = Infinity; for (let j = i - k + 1; j <= i; j++) { if (bars[j].h > h) h = bars[j].h; if (bars[j].l < l) l = bars[j].l; } hh[i] = h; ll[i] = l; }
        for (let i = k + s - 2; i < n; i++) { let a = 0, b = 0; for (let j = i - s + 1; j <= i; j++) { a += bars[j].c - ll[j]; b += hh[j] - ll[j]; } main[i] = b === 0 ? 100 : (100 * a) / b; }
        for (let i = k + s + d - 3; i < n; i++) { let a = 0; for (let j = i - d + 1; j <= i; j++) a += main[j]; sig[i] = a / d; }
        return (stochMemo = { key, main, sig });
    }
    function drawStoch(i0, i1, X, L, R, T0, B0, AX, phone) {
        if (!bars.length) return;
        const S = computeStoch(), n = bars.length, Y = (v) => B0 - 3 - (v / 100) * (B0 - T0 - 6);
        cx.strokeStyle = col.bd; cx.lineWidth = 1; cx.setLineDash([]); cx.beginPath(); cx.moveTo(L, T0 - 3.5); cx.lineTo(R + AX, T0 - 3.5); cx.stroke();
        cx.save(); cx.beginPath(); cx.rect(L, T0, R - L, B0 - T0); cx.clip();
        cx.strokeStyle = col.mut; cx.globalAlpha = 0.55; cx.setLineDash([1, 3]);
        for (const lv of [20, 80]) { const y = Math.round(Y(lv)) + 0.5; cx.beginPath(); cx.moveTo(L, y); cx.lineTo(R, y); cx.stroke(); }
        cx.globalAlpha = 1;
        const path = (arr, color, dash, w) => {
            cx.strokeStyle = color; cx.lineWidth = w; cx.setLineDash(dash); cx.beginPath();
            let pen = false;
            for (let i = Math.max(0, i0 - 1); i <= Math.min(n - 1, i1 + 1); i++) { const v = arr[i]; if (!Number.isFinite(v)) { pen = false; continue; } const x = X(i + 0.5), y = Y(v); if (pen) cx.lineTo(x, y); else { cx.moveTo(x, y); pen = true; } }
            cx.stroke(); cx.setLineDash([]);
        };
        path(S.sig, '#f23645', [3, 3], 1.1); path(S.main, '#20B2AA', [], 1.4);
        const m = S.main[n - 1], g = S.sig[n - 1];
        cx.font = `${phone ? 10 : 10.5}px "Segoe UI", system-ui, sans-serif`; cx.textAlign = 'left'; cx.textBaseline = 'top'; cx.fillStyle = col.mut;
        cx.fillText(`Stoch(${stochSet.k},${stochSet.d},${stochSet.s}) ${Number.isFinite(m) ? m.toFixed(2) : '—'} ${Number.isFinite(g) ? g.toFixed(2) : '—'}`, L + 6, T0 + 2);
        cx.restore();
        cx.fillStyle = col.bg; cx.fillRect(R, T0 - 3, AX, B0 - T0 + 3);
        cx.strokeStyle = col.bd; cx.beginPath(); cx.moveTo(R + 0.5, T0); cx.lineTo(R + 0.5, B0); cx.stroke();
        cx.fillStyle = col.mut; cx.textAlign = 'left'; cx.textBaseline = 'middle'; cx.font = `${phone ? 10.5 : 11}px ui-monospace, Consolas, monospace`;
        for (const lv of [20, 80]) cx.fillText(String(lv), R + 6, Y(lv));
        if (Number.isFinite(m) && Math.abs(m - 20) > 9 && Math.abs(m - 80) > 9) { cx.fillStyle = col.tx; cx.fillText(m.toFixed(1), R + 6, Math.max(T0 + 8, Math.min(B0 - 8, Y(m)))); }
    }
    el('chart-wrap').addEventListener('pointerdown', (e) => {   // tap the Stochastic's name: its three numbers
        if (!G || !G.showS || e.target !== cv) return;
        const p = pos(e); if (p.x > 150 || p.y < G.sT || p.y > G.sT + 15) return;
        e.stopPropagation(); e.preventDefault();
        const a = window.prompt('Stochastic: %K period, %D period, slowing (MT5 starts at 5, 3, 3)', `${stochSet.k}, ${stochSet.d}, ${stochSet.s}`);
        if (a === null) return;
        const v = a.split(/[^0-9]+/).filter(Boolean).map(Number);
        if (v.length !== 3 || v.some((x) => !(x >= 1 && x <= 500))) { flashHint('Three whole numbers, like 5, 3, 3.'); return; }
        stochSet = { k: v[0], d: v[1], s: v[2] }; store.set('oo_stoch', stochSet); stochMemo = null; dirty = true;
    }, true);

    // ---------------------------------------------------------------- REPLAY (1.31.0)
    // Pick a start: the 4 hours before it are fetched (so the swings are already there), the chart goes back to the start and
    // the ticks play forward for as long as you like; more prices load as it runs, up to the present. Step back, or go back
    // with the left arrow, to look at a stretch again. The swings, the 25% / 50% and the X marks come from the same rule as
    // live (marks.js readLive), reading only what has played so far. Buy / Sell open a PRACTICE trade at the replay price:
    // paper only, nothing is ever sent to MT5. It is sized from the practice balance and the risk %, its stop and target can
    // be dragged on the chart, and every trade is recorded with what the chart showed at the entry (oo_rptrades) for export.
    const RP_WARM = 4 * H1, RP_KEY = 'oo_rptrades', NM = window.NightMarks;
    const RP_MINLOT = { R_50: 4, R_100: 1, '1HZ100V': 1, R_10: 0.5, R_25: 0.5, '1HZ10V': 0.5, '1HZ75V': 0.05, R_75: 0.01, '1HZ25V': 0.005, '1HZ50V': 0.005 };   // MT5, 16 Nov; $1 a point a lot
    let rpTrades = store.get(RP_KEY, []); if (!Array.isArray(rpTrades)) rpTrades = [];
    let rpAcct = store.get('oo_rpacct', null); if (!rpAcct || !(rpAcct.bal > 0) || !(rpAcct.risk > 0)) rpAcct = { bal: 50, risk: 10 };
    if (!(rpAcct.rr > 0)) rpAcct.rr = 1.7;                // the reward for 1 of risk: sets the first target of a practice trade
    let rpDrag = null;
    const rpStamp = (t) => new Date(t * 1000).toISOString().slice(0, 19).replace('T', ' ');
    const rpSpread = (s) => (NM && NM.SPREAD[s]) || 0;
    const r2 = (v) => Math.round(v * 100) / 100, r4 = (v) => Math.round(v * 10000) / 10000;

    async function rpFetch(s, a, z) {                           // backwards from z to a
        const sec = tickSec(s);
        let end = Math.floor(z), T = [], P = [];
        for (let k = 0; k < 40; k++) {
            const h = (await sock.send({ ticks_history: s, style: 'ticks', start: Math.max(Math.floor(a), end - 2 * TICK_PAGE * sec), end: String(end), count: TICK_PAGE })).history || {};
            const t = h.times || [], p = h.prices || [];
            if (!t.length) break;
            T = t.concat(T); P = p.concat(P); end = +t[0] - 1;
            if (end <= a) break;
        }
        return { T: T.map(Number), P: P.map(Number) };
    }
    /** More prices ahead of the replay clock, a page at a time, until about an hour is waiting or the present is reached. */
    async function rpMore() {
        const r = rp;
        if (!r || r.more || r.atEnd || r.loadedTo - r.clock > 2400 || !sock || !sock.isOpen) return;
        r.more = true;
        try {
            const win = 1900 * tickSec(r.sym);
            for (let k = 0; k < 4 && rp === r; k++) {
                const s0 = r.loadedTo + 1, lim = Math.floor(nowS()) - 3;
                if (s0 >= lim) { r.atEnd = true; break; }
                const e = Math.min(s0 + win, lim);
                const h = (await sock.send({ ticks_history: r.sym, style: 'ticks', start: s0, end: String(e), count: TICK_PAGE })).history || {};
                if (rp !== r) return;
                const t = h.times || [], p = h.prices || [];
                let last = r.T.length ? r.T[r.T.length - 1] : 0;
                for (let j = 0; j < t.length; j++) { const tt = +t[j], pp = +p[j]; if (tt > last && tt <= e && Number.isFinite(pp)) { r.T.push(tt); r.P.push(pp); last = tt; } }
                r.loadedTo = e;
                if (e >= lim) { r.atEnd = true; break; }
            }
        } catch { /* tried again on the next step */ } finally { r.more = false; }
    }
    async function rpStart(a) {
        if (!sock || !sock.isOpen) { flashHint('Not connected yet. Try again in a moment.'); return; }
        if (!(a < nowS() - 120)) { flashHint('That time has not happened yet. Pick an earlier start.'); return; }
        rpQuit();
        if (!isTick(tf) && tf !== 60) { tf = TICK_TF; store.set('oo_tf', tf); renderTf(); }
        const seq = ++loadSeq, s = sym;
        if (chartStop) { try { chartStop(); } catch { /* closed */ } chartStop = null; }
        closeTicket(); sel = null; renderSel();
        el('loading').hidden = false; el('loading').textContent = 'Loading the replay…';
        try {
            const d = await rpFetch(s, a - RP_WARM, a);
            if (seq !== loadSeq || s !== sym) return;
            if (d.T.length < 300) { flashHint('No prices for that time. Pick another start.'); loadChart({ fit: true }); return; }
            rp = { sym: s, a, T: d.T, P: d.P, i: 0, clock: a, maxSeen: a, loadedTo: Math.floor(a), more: false, atEnd: false, playing: false, speed: Number(store.get('oo_rpspeed', 20)) || 20,
                b10: [], b30: [], b60: [], sig: null, price: NaN, tickT: 0, open: null, ready: false, lastReal: 0, alerts: [], sess: `${s}-${Math.floor(a)}-${Date.now().toString(36)}` };
            rpFeed(a, true); rpSig();
            rp.ready = true; liveMode = false;
            rpShow(); rpMore();
            el('loading').hidden = true; renderReplay(true); renderHeader();
            flashHint('Replay ready. Play, or the arrow keys: right = one candle on, left = one back, space = play / pause.');
        } catch (err) {
            if (seq !== loadSeq) return;
            flashHint(`Could not load the replay: ${err.message}`); rp = null; loadChart({ fit: true }); renderReplay();
        }
    }
    /** Every tick up to that time goes into the replay's candles. Unless quiet (the warm-up, going back) an open practice trade
     *  and the replay alerts are checked on each one; an alert reached stops the feed there and returns that time. */
    function rpFeed(until, quiet) {
        const T = rp.T, P = rp.P;
        while (rp.i < T.length && T[rp.i] <= until) {
            const t = T[rp.i], p = P[rp.i]; rp.i++;
            if (!Number.isFinite(t) || !Number.isFinite(p)) continue;
            addTick(rp.b10, t, p, 10); addTick(rp.b30, t, p, TICK_TF); addTick(rp.b60, t, p, 60);
            const prev = rp.price; rp.price = p; rp.tickT = t;
            if (quiet) continue;
            if (rp.open) rpCheck(t, p);
            if (rp.alerts.length && Number.isFinite(prev)) {
                const hit = rp.alerts.find((a) => (a.dir > 0 ? p >= a.price : p <= a.price));
                if (hit) { rp.alerts = rp.alerts.filter((a) => a !== hit); rp.playing = false; chime(); flashHint(`Replay alert reached: ${fp(hit.price)} at ${rpStamp(t).slice(11)} UTC. The replay is paused.`, true); return t; }
            }
        }
        return null;
    }
    function rpSig() {                                          // the rule on the closed 30 s candles played so far
        rp.sig = NM && rp.b30.length > 2 && rpSpread(rp.sym) > 0 ? NM.readLive(rp.sym, rp.b30.slice(0, -1).slice(-1500), rpSpread(rp.sym), finder ? finder.mult : 20) : null;
    }
    const rpList = () => (tf === 10 ? rp.b10 : tf === TICK_TF ? rp.b30 : rp.b60);
    function rpShow() {
        bars = rpList(); noOlder = true; computeMacd();
        view = { n: 170, right: bars.length + 45 }; clampView(); dirty = true;
    }
    function rpAdvance(to) {
        if (!rp || !rp.ready) return;
        rpMore();
        const lim = rp.loadedTo;
        if (to > lim) {
            to = lim;
            if (rp.atEnd) { if (rp.playing) flashHint('The replay reached the present.'); rp.playing = false; }
        }
        if (to <= rp.clock) { renderReplay(); return; }
        const list = rpList(), n0 = list.length, s0 = rp.b30.length, atRight = view && view.right >= n0 - 0.5;
        const stopped = rpFeed(to);
        rp.clock = stopped === null ? to : stopped; rp.maxSeen = Math.max(rp.maxSeen, rp.clock);
        if (bars !== list) bars = list;
        if (list.length > n0 && atRight) view.right += list.length - n0;
        if (rp.b30.length !== s0 || !rp.sig) rpSig();
        computeMacd(); dirty = true; renderReplay();
    }
    /** Back to an earlier moment of this replay: the candles are rebuilt up to it. A practice trade opened after that moment is
     *  taken off; one still open, and any trade opened before the replay is back where it had got to, is marked "after rewind". */
    function rpSeek(to) {
        if (!rp || !rp.ready) return;
        to = Math.max(rp.a, Math.min(to, rp.clock));
        if (to >= rp.clock) return;
        rp.playing = false;
        const n0 = rpList().length;
        rp.i = 0; rp.b10 = []; rp.b30 = []; rp.b60 = []; rp.price = NaN;
        rpFeed(to, true); rp.clock = to;
        if (rp.open) {
            if (rp.open.t > to) { rp.open = null; flashHint('You went back to before that practice trade: it is taken off, nothing is recorded.'); }
            else rp.open.rew = true;
        }
        bars = rpList(); if (view) view.right += bars.length - n0;
        rpSig(); computeMacd(); dirty = true; renderReplay(true);
    }
    const rpStepOn = (k = 1) => { if (!rp) return; rp.playing = false; rpAdvance(Math.floor(rp.clock / tf) * tf + k * tf); if (rp.clock >= rp.loadedTo && !rp.atEnd) flashHint('Loading more prices…'); };
    const rpStepBack = (k = 1) => { if (!rp) return; rpSeek((rp.clock % tf === 0 ? rp.clock : Math.floor(rp.clock / tf) * tf + tf) - k * tf); };
    const rpToggle = () => { if (!rp) return; rp.playing = !rp.playing; rp.lastReal = performance.now(); renderReplay(); };
    setInterval(() => {
        if (!rp || !rp.ready || !rp.playing) return;
        const now = performance.now(), dt = Math.min(0.5, (now - rp.lastReal) / 1000);
        rp.lastReal = now; rpAdvance(rp.clock + dt * rp.speed);
    }, 50);
    setInterval(() => { if (rp && rp.ready) renderHeader(); }, 500);

    // ---- practice trades: on paper only
    /** What the chart showed at the entry: the numbers a person, or later a model, can learn from. */
    function rpFeatures(dir, px) {
        const s = rp.sig, sp = rpSpread(rp.sym), d = new Date(rp.tickT * 1000), f = { hour_utc: d.getUTCHours(), minute: d.getUTCMinutes(), weekday: d.getUTCDay() };
        if (!s) return f;
        const leg = Math.abs(s.turnP - s.extP), k = s.brk && s.brk.length ? s.brk[s.brk.length - 1] : null, tr = s.tr && s.tr.alive ? s.tr : null;
        Object.assign(f, {
            swing_dir: s.fall ? 'down' : 'up', swing_start_price: s.turnP, swing_end_price: s.extP, swing_size_pts: r4(leg), swing_size_spreads: sp ? r2(leg / sp) : '',
            swing_age_s: Math.round(rp.tickT - s.turnT), swing_end_age_s: Math.round(rp.tickT - s.extT), swing_counts: s.ok ? 1 : 0,
            level_25: r4(s.p25), level_50: r4(s.p50), retrace_pct: leg ? r2(100 * Math.abs(px - s.extP) / leg) : '',
            trade_against_swing: dir === (s.fall ? 1 : -1) ? 1 : 0,       // 1 = a buy after a fall or a sell after a rise: the rule's own direction
            rule_state: s.state, rule_side: tr ? (tr.side > 0 ? 'BUY' : 'SELL') : '', same_side_as_rule: tr ? (tr.side === dir ? 1 : 0) : '',
            macd_bar: r4(s.macdNow), macd_above_zero: s.macdNow > 0 ? 1 : 0, macd_shrinking: s.macdShrink ? 1 : 0, macd_above_its_line: s.macdUp ? 1 : 0,
            last_break_dir: k ? (k.up ? 'up' : 'down') : '', last_break_price: k ? k.p : '', last_break_age_s: k ? Math.round(rp.tickT - k.t) : '',
        });
        return f;
    }
    function rpOpen(dir) {
        if (!rp || !rp.ready || !Number.isFinite(rp.price)) return;
        if (rp.open) { flashHint('One practice trade at a time: close this one first.'); return; }
        const px = rp.price, s = rp.sig, dp = MK.get(sym).dp;
        // the first stop: the nearest end of the swing on the losing side of the price; the target 1.7 times as far. Drag them, or type others
        const ends = s ? [s.extP, s.turnP].filter((p) => Number.isFinite(p) && dir * (px - p) > rpSpread(sym)) : [];
        const n = Math.min(30, bars.length), avg = (n ? bars.slice(-n).reduce((a, b) => a + (b.h - b.l), 0) / n : 0) || px * 0.001;
        const stop = +(ends.length ? ends.reduce((a, b) => (Math.abs(px - a) < Math.abs(px - b) ? a : b)) : px - dir * 4 * avg).toFixed(dp), tp = +(px + dir * rpAcct.rr * Math.abs(px - stop)).toFixed(dp);
        rp.open = { dir, t: rp.tickT, in: px, stop0: stop, tp0: tp, stop, tp, moves: [], rew: rp.clock < rp.maxSeen - 1, mfe: 0, mae: 0,
            bal: rpAcct.bal, riskPct: rpAcct.risk, riskUsd: rpAcct.bal * rpAcct.risk / 100, feat: rpFeatures(dir, px), tf };
        dirty = true; renderReplay(true);
    }
    function rpCheck(t, p) {
        const o = rp.open, g = o.dir * (p - o.in);
        if (g > o.mfe) o.mfe = g; if (g < o.mae) o.mae = g;
        if (o.dir * (p - o.stop) <= 0) rpClose(o.stop, 'stop', t);
        else if (o.dir * (p - o.tp) >= 0) rpClose(o.tp, 'target', t);
    }
    /** The dollars: the stop distance at the entry is the risk (balance × risk %). Result = risk × points ÷ that distance, the
     *  spread taken off the points first. The MT5 lot that would give exactly that risk is recorded beside the market's smallest lot. */
    function rpClose(price, why, t) {
        const o = rp.open; if (!o) return;
        const m = MK.get(rp.sym), sp = rpSpread(rp.sym), pts = o.dir * (price - o.in) - sp, d0 = Math.abs(o.in - o.stop0) || 1;
        const usd = o.riskUsd * pts / d0, lots = o.riskUsd / d0, minLot = RP_MINLOT[rp.sym] || '';
        rpAcct.bal = Math.max(0, r2(o.bal + usd)); store.set('oo_rpacct', rpAcct);
        rpTrades.push(Object.assign({
            trade_no: rpTrades.length + 1, session: rp.sess, sym: rp.sym, market: m.name, side: o.dir > 0 ? 'BUY' : 'SELL', after_rewind: o.rew ? 1 : 0, chart_tf_s: o.tf,
            tIn: o.t, in: o.in, stop0: o.stop0, tp0: o.tp0, stop: o.stop, tp: o.tp, stop_dist_pts: r4(d0), rr_planned: r2(Math.abs(o.tp0 - o.in) / d0),
            stop_moves: o.moves.filter((x) => x.what === 'stop').length, target_moves: o.moves.filter((x) => x.what === 'target').length, moves: o.moves,
            tOut: t, out: price, why, duration_s: Math.round(t - o.t), spread: sp, pts: +pts.toFixed(m.dp), result_r: r2(pts / d0), won: pts > 0 ? 1 : 0,
            best_pts: r4(o.mfe), worst_pts: r4(o.mae),
            balance_before: r2(o.bal), risk_pct: o.riskPct, risk_usd: r2(o.riskUsd), lots_for_risk: +lots.toPrecision(4), min_lot: minLot, lot_allowed: minLot === '' ? '' : lots >= minLot ? 1 : 0,
            result_usd: r2(usd), balance_after: rpAcct.bal, swing_setting_spreads: finder ? finder.mult : '', dp: m.dp,
        }, o.feat));
        store.set(RP_KEY, rpTrades); rp.open = null; dirty = true;
        flashHint(`Practice ${o.dir > 0 ? 'buy' : 'sell'} closed at ${why === 'stop' ? 'the stop' : why === 'target' ? 'the target' : 'the price'}: ${pts >= 0 ? '+' : ''}${pts.toFixed(m.dp)} points, ${usd >= 0 ? '+' : '−'}$${Math.abs(usd).toFixed(2)}. Balance $${rpAcct.bal.toFixed(2)}.`);
    }
    function rpMoveLevel(what, v, from) {                       // a stop or target moved (dragged or typed): noted on the trade
        const o = rp && rp.open; if (!o || v === from) return;
        o.moves.push({ t: Math.round(rp.tickT), what, from, to: v, price: rp.price });
    }
    function rpAlert(price) {
        const pr = +price.toFixed(MK.get(sym).dp);
        if (!Number.isFinite(rp.price) || pr === rp.price) { flashHint('That is the replay price now.'); return null; }
        rp.alerts.push({ price: pr, dir: pr > rp.price ? 1 : -1 }); dirty = true; renderReplay();
        flashHint(`Replay alert set: pauses when the replay ${pr > rp.price ? 'rises to' : 'falls to'} ${fp(pr)}.`);
        return null;
    }
    function rpQuit() {                                         // leave replay without loading anything (the caller loads the chart)
        if (!rp) return;
        if (rp.open && rp.ready) rpClose(rp.price, 'exit', rp.tickT);
        rp = null; rpDrag = null; liveMode = true; noOlder = false; renderReplay();
    }
    function rpExit() { if (!rp) return; rpQuit(); bars = []; view = null; macd = null; dirty = true; loadChart({ fit: true }); renderHeader(); }

    /** On the chart: the practice trade's entry, stop and target; the finished ones as a line from in to out; the replay alerts. */
    function drawReplay() {
        if (!rp || !rp.ready || !G || !bars.length) return;
        const { X, Y, L, R, T, B } = G, xi = (t) => X(idxOfT(t - (t % tf)) + 0.5), t0 = bars[0].t;
        cx.save(); cx.beginPath(); cx.rect(L, T, R - L, B - T); cx.clip();
        cx.font = '700 10.5px "Segoe UI", system-ui, sans-serif'; cx.textBaseline = 'bottom';
        for (const k of rpTrades) {
            if (k.sym !== sym || k.tOut < t0 || k.tOut > rp.clock + 1) continue;
            const c = k.pts >= 0 ? col.up : col.dn;
            cx.globalAlpha = 0.9; cx.strokeStyle = c; cx.fillStyle = c; cx.lineWidth = 1.6; cx.setLineDash([]);
            cx.beginPath(); cx.moveTo(xi(k.tIn), Y(k.in)); cx.lineTo(xi(k.tOut), Y(k.out)); cx.stroke();
            cx.beginPath(); cx.arc(xi(k.tIn), Y(k.in), 3, 0, 6.3); cx.fill(); cx.beginPath(); cx.arc(xi(k.tOut), Y(k.out), 3, 0, 6.3); cx.fill();
            cx.textAlign = 'left'; cx.fillText(`${k.pts >= 0 ? '+' : ''}${k.pts}`, xi(k.tOut) + 5, Y(k.out) - 2);
        }
        const row = (x0, p, c, text, dash, w) => {
            const y = Math.round(Y(p)) + 0.5;
            cx.globalAlpha = 1; cx.strokeStyle = c; cx.fillStyle = c; cx.lineWidth = w || 1.4; cx.setLineDash(dash);
            cx.beginPath(); cx.moveTo(x0, y); cx.lineTo(R, y); cx.stroke(); cx.setLineDash([]);
            cx.textAlign = 'right'; cx.fillText(text, R - 4, y - 2);
        };
        for (const a of rp.alerts) row(L, a.price, col.amber, `replay alert ${fp(a.price)}`, [2, 4]);
        const o = rp.open;
        if (o) {
            const x0 = Math.max(L, xi(o.t)), live = o.dir * (rp.price - o.in) - rpSpread(sym), d0 = Math.abs(o.in - o.stop0) || 1, usd = o.riskUsd * live / d0;
            row(x0, o.in, col.mut, `practice ${o.dir > 0 ? 'buy' : 'sell'} ${fp(o.in)} · ${live >= 0 ? '+' : ''}${fp(live)} · ${usd >= 0 ? '+' : '−'}$${Math.abs(usd).toFixed(2)}`, [6, 3]);
            row(x0, o.stop, col.dn, `stop ${fp(o.stop)} ↕`, [4, 3], rpDrag && rpDrag.what === 'stop' ? 2.4 : 1.6);
            row(x0, o.tp, col.up, `target ${fp(o.tp)} ↕`, [4, 3], rpDrag && rpDrag.what === 'tp' ? 2.4 : 1.6);
        }
        cx.globalAlpha = 1; cx.restore();
    }
    // drag the practice stop or target on the chart: caught before the chart's own pointer handling
    const rpNear = (e) => {
        const o = rp && rp.ready && rp.open; if (!o || !G || e.target !== cv) return null;
        const p = pos(e); if (p.x < G.L || p.x > G.R + 60) return null;
        const ds = Math.abs(p.y - G.Y(o.stop)), dt = Math.abs(p.y - G.Y(o.tp)), slop = e.pointerType === 'mouse' ? 7 : 16;
        return Math.min(ds, dt) > slop ? null : ds <= dt ? 'stop' : 'tp';
    };
    el('chart-wrap').addEventListener('pointerdown', (e) => {
        const what = rpNear(e); if (!what) return;
        e.stopPropagation(); e.preventDefault();
        rpDrag = { what, from: rp.open[what], id: e.pointerId };
        try { cv.setPointerCapture(e.pointerId); } catch { /* no capture here */ }
        dirty = true;
    }, true);
    el('chart-wrap').addEventListener('pointermove', (e) => {
        if (!rpDrag) { if (rp && rp.open && e.pointerType === 'mouse' && e.target === cv) cv.style.cursor = rpNear(e) ? 'ns-resize' : ''; return; }
        e.stopPropagation(); e.preventDefault();
        const o = rp && rp.open; if (!o || !G) { rpDrag = null; return; }
        const v = +G.P(pos(e).y).toFixed(MK.get(sym).dp), ok = rpDrag.what === 'stop' ? o.dir * (rp.price - v) > 0 : o.dir * (v - rp.price) > 0;
        if (ok) { o[rpDrag.what] = v; dirty = true; renderReplay(true); }
    }, true);
    const rpDrop = (e) => {
        if (!rpDrag) return;
        e.stopPropagation();
        const o = rp && rp.open;
        if (o) rpMoveLevel(rpDrag.what === 'tp' ? 'target' : 'stop', o[rpDrag.what], rpDrag.from);
        try { cv.releasePointerCapture(rpDrag.id); } catch { /* gone */ }
        rpDrag = null; dirty = true; renderReplay(true);
    };
    el('chart-wrap').addEventListener('pointerup', rpDrop, true);
    el('chart-wrap').addEventListener('pointercancel', rpDrop, true);
    // the keyboard: right = one candle on, left = one back (Shift = 10), space = play / pause
    window.addEventListener('keydown', (e) => {
        if (!rp || !rp.ready || e.ctrlKey || e.metaKey || e.altKey) return;
        if (e.target.closest && e.target.closest('input, select, textarea')) return;
        const k = e.shiftKey ? 10 : 1;
        if (e.key === 'ArrowRight') rpStepOn(k); else if (e.key === 'ArrowLeft') rpStepBack(k); else if (e.key === ' ') rpToggle(); else return;
        e.preventDefault();
    });

    // ---- the replay bar and the start form
    function renderReplay(force) {
        const on = !!(rp && rp.ready), bar = el('rp-bar');
        if (bar.hidden === on) { bar.hidden = !on; dirty = true; }
        document.body.classList.toggle('rp-on', on);
        el('rp-btn').classList.toggle('on', on);
        const n = rpTrades.length, won = rpTrades.filter((k) => k.pts > 0).length;
        el('rp-export').disabled = !n; el('rp-clear').disabled = !n;
        if (!on) { cv.style.cursor = ''; return; }
        const ended = rp.atEnd && rp.clock >= rp.loadedTo;
        el('rp-play').textContent = rp.playing ? 'Pause' : ended ? 'Ended' : 'Play';
        el('rp-play').disabled = ended; el('rp-step').disabled = ended; el('rp-back').disabled = rp.clock <= rp.a;
        if (el('rp-speed').value !== String(rp.speed)) el('rp-speed').value = String(rp.speed);
        const d = new Date(rp.clock * 1000);
        el('rp-clock').textContent = `${DOW[d.getUTCDay()]} ${d.getUTCDate()} ${MON[d.getUTCMonth()]} ${d.toISOString().slice(11, 19)} UTC${ended ? ' · the present' : rp.clock < rp.maxSeen - 1 ? ' · gone back' : ''}`;
        const o = rp.open, tr = el('rp-tr');
        tr.hidden = !o;
        if (o) {
            const live = o.dir * (rp.price - o.in) - rpSpread(sym), usd = o.riskUsd * live / (Math.abs(o.in - o.stop0) || 1);
            el('rp-pos').textContent = `${o.dir > 0 ? 'BUY' : 'SELL'} ${fp(o.in)} · ${live >= 0 ? '+' : ''}${fp(live)} pts · ${usd >= 0 ? '+' : '−'}$${Math.abs(usd).toFixed(2)}`;
            el('rp-pos').className = live >= 0 ? 'up' : 'dn';
            for (const [id, v] of [['rp-sl', o.stop], ['rp-tp', o.tp]]) { const inp = el(id); if (document.activeElement !== inp && inp.value !== String(v)) inp.value = String(v); }
        }
        for (const [id, v] of [['rp-bal', rpAcct.bal.toFixed(2)], ['rp-risk', String(rpAcct.risk)], ['rp-rr', String(rpAcct.rr)]]) { const inp = el(id); if (document.activeElement !== inp && (force || inp.value !== v)) inp.value = v; }
        el('rp-bal').disabled = !!o; el('rp-risk').disabled = !!o;
        const al = el('rp-al'); al.hidden = !rp.alerts.length; al.textContent = `${rp.alerts.length} alert${rp.alerts.length === 1 ? '' : 's'} ✕`;
        const usdAll = rpTrades.reduce((a, k) => a + (Number(k.result_usd) || 0), 0);
        el('rp-sum').textContent = n ? `${n} recorded · ${won} won · ${n - won} lost · ${usdAll >= 0 ? '+' : '−'}$${Math.abs(usdAll).toFixed(2)}` : 'No practice trades yet';
    }
    // the record as one flat table: one row a trade, one fact a column, plain names, 1 = yes and 0 = no. Made to be read by a
    // person in Excel and by a program that trains a model: the "entry" columns are what was known at the entry, nothing later.
    const RP_COLS = ['trade_no', 'session', 'symbol', 'market', 'side', 'after_rewind', 'chart_tf_s', 'swing_setting_spreads',
        'entry_time_utc', 'entry_epoch', 'hour_utc', 'minute', 'weekday', 'entry_price', 'spread_pts',
        'swing_dir', 'swing_start_price', 'swing_end_price', 'swing_size_pts', 'swing_size_spreads', 'swing_age_s', 'swing_end_age_s', 'swing_counts',
        'level_25', 'level_50', 'retrace_pct', 'trade_against_swing', 'rule_state', 'rule_side', 'same_side_as_rule',
        'macd_bar', 'macd_above_zero', 'macd_shrinking', 'macd_above_its_line', 'last_break_dir', 'last_break_price', 'last_break_age_s',
        'stop_at_entry', 'target_at_entry', 'stop_dist_pts', 'rr_planned', 'balance_before', 'risk_pct', 'risk_usd', 'lots_for_risk', 'min_lot', 'lot_allowed',
        'stop_moves', 'target_moves', 'stop_final', 'target_final', 'moves',
        'exit_time_utc', 'exit_epoch', 'exit_price', 'exit_reason', 'duration_s', 'best_pts', 'worst_pts', 'result_pts', 'result_r', 'result_usd', 'balance_after', 'won'];
    const RP_MAP = { symbol: 'sym', entry_epoch: 'tIn', entry_price: 'in', spread_pts: 'spread', stop_at_entry: 'stop0', target_at_entry: 'tp0', stop_final: 'stop', target_final: 'tp', exit_epoch: 'tOut', exit_price: 'out', exit_reason: 'why', result_pts: 'pts' };
    function rpExport() {
        if (!rpTrades.length) return;
        const q = (v) => (v === undefined || v === null ? '' : typeof v === 'number' ? String(v) : `"${String(v).replace(/"/g, '""')}"`);
        const cell = (k, c) => (c === 'entry_time_utc' ? rpStamp(k.tIn) : c === 'exit_time_utc' ? rpStamp(k.tOut) : c === 'won' ? (k.pts > 0 ? 1 : 0)
            : c === 'moves' ? (k.moves && k.moves.length ? k.moves.map((x) => `${rpStamp(x.t).slice(11)} ${x.what} ${x.from}>${x.to}`).join(' | ') : '')
            : c === 'trade_no' ? (k.trade_no || rpTrades.indexOf(k) + 1) : k[RP_MAP[c] || c]);
        const rows = [RP_COLS.join(',')].concat(rpTrades.map((k) => RP_COLS.map((c) => q(cell(k, c))).join(',')));
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([rows.join('\r\n')], { type: 'text/csv' }));
        a.download = `replay-trades-${new Date().toISOString().slice(0, 16).replace(/[T:]/g, '-')}.csv`;
        document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    }
    el('rp-btn').addEventListener('click', (e) => {
        e.stopPropagation();
        const f = el('rp-form'), open = f.hidden;
        f.hidden = !open;
        if (open) {
            const d = new Date((nowS() - 2 * H1) * 1000);
            el('rp-mkt').textContent = `${MK.get(sym).name} · times in UTC`;
            el('rp-date').max = new Date().toISOString().slice(0, 10);
            if (!el('rp-date').value) el('rp-date').value = d.toISOString().slice(0, 10);
            if (!el('rp-time').value) el('rp-time').value = `${d.toISOString().slice(11, 13)}:00`;
        }
    });
    el('rp-form').addEventListener('click', (e) => e.stopPropagation());
    document.addEventListener('click', () => { el('rp-form').hidden = true; });
    el('rp-go').addEventListener('click', () => {
        const a = Date.parse(`${el('rp-date').value}T${el('rp-time').value || '00:00'}:00Z`) / 1000;
        if (!Number.isFinite(a)) { flashHint('Pick a date and a start time.'); return; }
        el('rp-form').hidden = true; rpStart(a);
    });
    el('rp-play').addEventListener('click', rpToggle);
    el('rp-step').addEventListener('click', () => rpStepOn(1));
    el('rp-back').addEventListener('click', () => rpStepBack(1));
    el('rp-speed').addEventListener('change', () => { if (!rp) return; rp.speed = Number(el('rp-speed').value) || 20; store.set('oo_rpspeed', rp.speed); });
    for (const [id, key] of [['rp-sl', 'stop'], ['rp-tp', 'tp']]) el(id).addEventListener('change', () => {
        const o = rp && rp.open, v = Number(el(id).value); if (!o) return;
        const okSide = key === 'stop' ? o.dir * (rp.price - v) > 0 : o.dir * (v - rp.price) > 0;
        if (!Number.isFinite(v) || !okSide) { flashHint(key === 'stop' ? 'The stop must be on the losing side of the price.' : 'The target must be on the winning side of the price.'); el(id).value = String(o[key]); return; }
        const from = o[key]; o[key] = v; rpMoveLevel(key === 'tp' ? 'target' : 'stop', v, from); dirty = true; renderReplay(true);
    });
    el('rp-bal').addEventListener('change', () => { const v = Number(el('rp-bal').value); if (v > 0) { rpAcct.bal = r2(v); store.set('oo_rpacct', rpAcct); } renderReplay(true); });
    el('rp-risk').addEventListener('change', () => { const v = Number(el('rp-risk').value); if (v > 0 && v <= 100) { rpAcct.risk = v; store.set('oo_rpacct', rpAcct); } renderReplay(true); });
    el('rp-rr').addEventListener('change', () => {          // the R:R: kept for the next trades; an open trade's target moves to it, measured from its stop now
        const v = Number(el('rp-rr').value), o = rp && rp.open;
        if (!(v > 0 && v <= 50)) { renderReplay(true); return; }
        rpAcct.rr = v; store.set('oo_rpacct', rpAcct);
        if (o) { const from = o.tp, tp = +(o.in + o.dir * v * Math.abs(o.in - o.stop)).toFixed(MK.get(sym).dp); if (o.dir * (tp - rp.price) > 0) { o.tp = tp; rpMoveLevel('target', tp, from); } else flashHint('Price is already past that target: the target stays where it is.'); }
        dirty = true; renderReplay(true);
    });
    el('rp-al').addEventListener('click', () => { if (rp) { rp.alerts = []; dirty = true; renderReplay(); } });
    el('rp-close').addEventListener('click', () => { if (rp && rp.open) { rpClose(rp.price, 'closed by hand', rp.tickT); renderReplay(true); } });
    el('rp-export').addEventListener('click', rpExport);
    el('rp-clear').addEventListener('click', () => {
        if (!rpTrades.length || !window.confirm(`Clear the record of ${rpTrades.length} practice trades? Export it first if you want to keep it.`)) return;
        rpTrades = []; store.set(RP_KEY, rpTrades); dirty = true; renderReplay();
    });
    el('rp-exit').addEventListener('click', rpExit);
    renderReplay();

    // ---------------------------------------------------------------- RISK CALCULATOR (1.35.0)
    // For the market on the chart: type the account, how far the stop is, and either the dollars to risk, the % to risk, or
    // the lots. The other two are worked out, with what one point is worth, how far price must go against you to empty the
    // account, and how many such losses in a row empty it. A calculator only: it places nothing.
    // $1 a point a lot and the smallest lots were read from MT5 for the 10 volatility markets (16 Nov); for any other market
    // type what one lot makes on a 1.00 move.
    let rk = store.get('oo_risk', null); if (!rk || typeof rk !== 'object') rk = {};
    rk = { bal: rk.bal > 0 ? rk.bal : 20, usd: rk.usd > 0 ? rk.usd : 5, lots: rk.lots > 0 ? rk.lots : 0, drive: ['usd', 'pct', 'lots'].includes(rk.drive) ? rk.drive : 'usd', dist: rk.dist && typeof rk.dist === 'object' ? rk.dist : {}, val: rk.val && typeof rk.val === 'object' ? rk.val : {} };
    // two ways to use it, always shown: 'find' = you give the risk (% of the account, or dollars), the lots are worked out again
    // on every new stop and every change of the account; 'check' = you give the lots, the dollars and % are worked out.
    rk.mode = store.get('oo_riskmode', 'find') === 'check' ? 'check' : 'find';
    rk.pct = store.get('oo_riskpct', 0) > 0 ? store.get('oo_riskpct', 0) : 100 * rk.usd / rk.bal;
    function rkMode() {
        const find = rk.mode === 'find';
        for (const b of el('rk-mode').querySelectorAll('[data-rkm]')) b.classList.toggle('on', b.dataset.rkm === rk.mode);
        el('rk-lots').readOnly = find; el('rk-usd').readOnly = !find; el('rk-pct').readOnly = !find;
        el('rk-mode-note').textContent = find ? 'You set the risk ($ or %). The lots change with every stop you draw.' : 'You set the lots. The risk in $ and % changes with every stop you draw.';
    }
    const rkPlan = {};                   // per market: { in, sl } drawn on the chart; sl above in = sell, below = buy
    let rkArm = false, rkDrag = null, rkSum = '';
    const rkNum = (v, d) => (Number.isFinite(v) ? (Math.abs(v) >= 100 ? v.toFixed(Math.min(d, 2)) : +v.toFixed(d) + '') : '');
    function rkRender(from) {
        const m = MK.get(sym), core = CORE_SYMS.has(sym), g = (id) => Number(el(id).value), set = (id, v) => { if (document.activeElement !== el(id)) el(id).value = v; };
        if (from === 'open') {
            const n = Math.min(30, bars.length), avg = n ? bars.slice(-n).reduce((a, b) => a + (b.h - b.l), 0) / n : 0;
            el('rk-mkt').textContent = m.name;
            el('rk-bal').value = rk.bal; el('rk-val').value = rk.val[sym] > 0 ? rk.val[sym] : 1;
            const pl0 = rkPlan[sym];
            el('rk-dist').value = pl0 ? +Math.abs(pl0.in - pl0.sl).toFixed(m.dp) : rk.dist[sym] > 0 ? rk.dist[sym] : avg ? +(4 * avg).toFixed(m.dp) : '';
            el('rk-val-note').textContent = core ? 'checked on MT5 for this market' : 'not checked for this market: look it up in MT5 (Specification, contract size) and type it';
            el('rk-usd').value = rkNum(rk.bal * rk.pct / 100, 2); el('rk-pct').value = rkNum(rk.pct, 2); el('rk-lots').value = rk.lots || ''; rkMode();
        }
        const bal = g('rk-bal'), dist = g('rk-dist'), val = g('rk-val'), pl = rkPlan[sym];
        if (pl && from === 'dist' && dist > 0) pl.sl = +(pl.in + (pl.sl >= pl.in ? 1 : -1) * dist).toFixed(m.dp);   // typed by hand: the stop line follows
        el('rk-side').innerHTML = pl ? `<b class="${pl.sl > pl.in ? 'dn' : 'up'}">${pl.sl > pl.in ? 'SELL' : 'BUY'}</b> · entry ${fp(pl.in)} · stop ${fp(pl.sl)} (${pl.sl > pl.in ? 'above' : 'below'})` : 'No stop drawn yet.';
        rkSum = ''; dirty = true;
        if (rk.mode === 'find' && from === 'usd' && bal > 0 && g('rk-usd') > 0) rk.pct = 100 * g('rk-usd') / bal;
        if (rk.mode === 'find' && from === 'pct' && g('rk-pct') > 0) rk.pct = g('rk-pct');
        const ok = bal > 0 && dist > 0 && val > 0;
        let usd = 0, lots = 0;
        if (ok) {
            if (rk.mode === 'check') { lots = g('rk-lots'); usd = lots * dist * val; }
            else { usd = from === 'usd' ? g('rk-usd') : from === 'pct' ? bal * g('rk-pct') / 100 : bal * rk.pct / 100; lots = usd / (dist * val); }

        }
        const good = ok && usd > 0 && lots > 0, out = el('rk-out');
        if (!good) { out.innerHTML = '<p class="muted">Type the account, the stop distance, and one of: dollars, % or lots.</p>'; return; }
        const pct = 100 * usd / bal;
        set('rk-usd', rkNum(usd, 2)); set('rk-pct', rkNum(pct, 2));

        if (rk.mode === 'find') el('rk-lots').value = rkNum(lots, 4);
        rk.bal = bal; rk.usd = +usd.toFixed(4); rk.lots = +lots.toFixed(6); rk.dist[sym] = dist; rk.val[sym] = val; store.set('oo_risk', rk); store.set('oo_riskpct', +rk.pct.toFixed(4)); store.set('oo_riskmode', rk.mode);
        const perPt = lots * val, blow = bal / perPt, q = qNow(), px = q ? q.price : bars.length ? bars[bars.length - 1].c : NaN, sp = rpSpread(sym), minLot = RP_MINLOT[sym];
        rkSum = `${rkNum(lots, 4)} lots · $${usd.toFixed(2)} · ${rkNum(pct, 1)}%`;
        const L = [];
        L.push(`<p><b>${rkNum(lots, 4)} lots</b> on ${esc(m.name)}: every 1.00 the price moves is <b>$${rkNum(perPt, 4)}</b>.</p>`);
        L.push(`<p>Stop ${rkNum(dist, m.dp)} points away: you lose <b class="dn">$${usd.toFixed(2)}</b>, which is <b>${rkNum(pct, 1)}%</b> of the $${rkNum(bal, 2)} account.</p>`);
        if (sp) L.push(`<p>The spread (${sp} points) costs <b>$${(perPt * sp).toFixed(2)}</b> the moment you enter${sp >= dist ? ': <b class="dn">the stop is inside the spread</b>' : ''}.</p>`);
        L.push(`<p>The account is empty after price goes <b class="dn">${rkNum(blow, m.dp)} points</b> against you${Number.isFinite(px) && px > 0 ? ` (${rkNum(100 * blow / px, 2)}% of the price now)` : ''}, if nothing closes the trade first.</p>`);
        L.push(`<p><b>${Math.max(1, Math.ceil(bal / usd - 1e-9))} losses</b> like this in a row empty the account.</p>`);
        if (minLot) L.push(lots + 1e-9 < minLot
            ? `<p class="warn">MT5 takes no less than <b>${minLot} lots</b> on this market. At this stop that risks <b>$${(minLot * dist * val).toFixed(2)}</b> (${rkNum(100 * minLot * dist * val / bal, 1)}% of the account). To risk $${usd.toFixed(2)} with ${minLot} lots the stop must be within ${rkNum(usd / (minLot * val), m.dp)} points.</p>`
            : `<p class="muted">Smallest lot on this market: ${minLot}. Round the lots down to what MT5 accepts.</p>`);
        else L.push('<p class="muted">The smallest lot for this market is not known here: check it in MT5.</p>');
        out.innerHTML = L.join('');
    }
    /** Risk on: with a stop already drawn for this market the numbers show; without one, the chart waits for the drag. */
    function rkShow() {
        const has = !!rkPlan[sym];
        rkArm = !has; el('rk-form').hidden = !has;
        if (has) { rkRender('open'); el('hint').hidden = true; }
        else flashHint('Risk: drag on the chart from your entry to your stop. Drag up = sell (stop above). Drag down = buy (stop below).', true);
        dirty = true;
    }
    function rkOff() { rkArm = false; rkDrag = null; el('rk-form').hidden = true; el('rk-btn').classList.remove('on'); if (!tool) el('hint').hidden = true; dirty = true; }
    el('rk-btn').addEventListener('click', (e) => { e.stopPropagation(); if (el('rk-btn').classList.contains('on')) { rkOff(); return; } el('rk-btn').classList.add('on'); rkShow(); });
    el('rk-draw').addEventListener('click', () => { delete rkPlan[sym]; rkShow(); });
    el('rk-x').addEventListener('click', rkOff);
    el('rk-mode').addEventListener('click', (e) => { const b = e.target.closest('[data-rkm]'); if (!b) return; rk.mode = b.dataset.rkm; rkMode(); rkRender('mode'); });
    /** On the chart: the entry line, the stop line, the band between, and what it costs. */
    function drawRisk() {
        if (!G || !el('rk-btn').classList.contains('on')) return;
        const pl = rkDrag || rkPlan[sym]; if (!pl) return;
        const { Y, L, R, T, B } = G, sell = pl.sl > pl.in, c = sell ? col.dn : col.up, y1 = Math.round(Y(pl.in)) + 0.5, y2 = Math.round(Y(pl.sl)) + 0.5;
        cx.save(); cx.beginPath(); cx.rect(L, T, R - L, B - T); cx.clip();
        cx.globalAlpha = 0.1; cx.fillStyle = col.dn; cx.fillRect(L, Math.min(y1, y2), R - L, Math.abs(y2 - y1));
        cx.globalAlpha = 1; cx.lineWidth = 1.5; cx.font = '700 11px "Segoe UI", system-ui, sans-serif'; cx.textAlign = 'left';
        cx.strokeStyle = col.mut; cx.setLineDash([6, 3]); cx.beginPath(); cx.moveTo(L, y1); cx.lineTo(R, y1); cx.stroke();
        cx.strokeStyle = col.dn; cx.setLineDash([]); cx.beginPath(); cx.moveTo(L, y2); cx.lineTo(R, y2); cx.stroke();
        cx.fillStyle = c; cx.textBaseline = sell ? 'top' : 'bottom'; cx.fillText(`${sell ? 'SELL' : 'BUY'} from ${fp(pl.in)}`, L + 6, y1 + (sell ? 3 : -3));
        cx.fillStyle = col.dn; cx.textBaseline = sell ? 'bottom' : 'top';
        cx.fillText(`stop ${fp(pl.sl)} · ${fp(Math.abs(pl.sl - pl.in))} points${!rkDrag && rkSum ? ' · ' + rkSum : ''}`, L + 6, y2 + (sell ? -3 : 3));
        cx.restore();
    }
    // the drag: caught before the chart's own pointer handling, only while Risk waits for it
    el('chart-wrap').addEventListener('pointerdown', (e) => {
        if (!rkArm || !G || e.target !== cv || e.button > 0) return;
        const q = pos(e); if (q.x < G.L || q.x > G.R || q.y < G.T || q.y > G.B) return;
        e.stopPropagation(); e.preventDefault();
        const v = +snapAt(q.x, q.y, e.pointerType === 'mouse' ? 8 : 16).price.toFixed(MK.get(sym).dp);
        rkDrag = { id: e.pointerId, in: v, sl: v, y0: q.y };
        try { cv.setPointerCapture(e.pointerId); } catch { /* no capture here */ }
        dirty = true;
    }, true);
    el('chart-wrap').addEventListener('pointermove', (e) => {
        if (!rkDrag) { if (rkArm && e.pointerType === 'mouse' && e.target === cv) cv.style.cursor = 'crosshair'; return; }
        e.stopPropagation(); e.preventDefault();
        const q = pos(e); rkDrag.sl = +snapAt(q.x, Math.max(G.T, Math.min(G.B, q.y)), e.pointerType === 'mouse' ? 8 : 16).price.toFixed(MK.get(sym).dp); rkDrag.y1 = q.y; dirty = true;
    }, true);
    const rkDrop = (e) => {
        if (!rkDrag) return;
        e.stopPropagation();
        try { cv.releasePointerCapture(rkDrag.id); } catch { /* gone */ }
        const k = rkDrag; rkDrag = null; cv.style.cursor = '';
        if (k.y1 == null || Math.abs(k.y1 - k.y0) < 6 || k.sl === k.in) { dirty = true; return; }   // a tap, not a drag: still waiting
        rkPlan[sym] = { in: k.in, sl: k.sl };
        rkShow();
    };
    el('chart-wrap').addEventListener('pointerup', rkDrop, true);
    el('chart-wrap').addEventListener('pointercancel', rkDrop, true);
    el('rk-form').addEventListener('click', (e) => e.stopPropagation());
    el('rk-form').addEventListener('pointerdown', (e) => e.stopPropagation());

    for (const [id, key] of [['rk-bal', 'bal'], ['rk-dist', 'dist'], ['rk-val', 'val'], ['rk-usd', 'usd'], ['rk-pct', 'pct'], ['rk-lots', 'lots']]) el(id).addEventListener('input', () => rkRender(key));

    setView('chart');
    pollBridge(); setInterval(pollBridge, 2000);
    (function loop() { if (dirty) draw(); requestAnimationFrame(loop); })();
    connect();
})();
