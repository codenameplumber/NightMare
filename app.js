// Oracle of Omaha (The Nightmare) — a phone-first chart terminal for the 10 Volatility indices.
// Prices come straight from Deriv's public feed (deriv-api.js).
//
//  - The chart: candles on 1m / 5m / 15m / 30m, each 4h block drawn as a box with its four 1h boxes inside, MACD below.
//  - Tools: Long / Short risk-to-reward boxes (drag the entry, stop, target and the right edge), and price alerts.
//  - Alerts are kept in the same list as the Scanner and HourMap (localStorage price_alerts_v1), so on the PC the
//    Scanner watches them too and can send them to Telegram. Here a hit rings until you tap, and pops up a notification.
//  - Trading (MT5 demo, through the Scanner's bridge): Trade on a Long / Short box opens a ticket with the
//    lot for your risk and the $ and points to your stop, the protective stop and the target. Nothing is sent until you
//    press Approve. Open trades are drawn in their hour box: drag your stop or target to move them.
//  - Trades: these chart trades, and the Scanner's paper and MT5 demo trades read from this browser.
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
    const TF_NAME = { 60: '1m', 300: '5m', 900: '15m', 1800: '30m', 3600: '1h' };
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

    // ---------------------------------------------------------------- state
    let sym = MK.has(store.get('oo_sym', '')) ? store.get('oo_sym') : '1HZ75V';
    let tf = [60, 300, 900, 1800, 3600].includes(store.get('oo_tf', 60)) ? store.get('oo_tf', 60) : 60;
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
    let alerts = [];
    const quotes = new Map();            // sym -> { price, prev, hourOpen }
    let dirty = true;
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
        setConn('live', 'Live');
        sock.onClose = () => { setConn('bad', 'Reconnecting'); chartStop = null; quoteStops = []; setTimeout(connect, 2000); };
        subscribeQuotes();
        const k = keepOf();
        loadChart(k ? { keep: k } : { fit: true });
    }

    function subscribeQuotes() {
        for (const s of quoteStops) try { s(); } catch { /* gone */ }
        quoteStops = [];
        for (const m of MARKETS) {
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
    /** The time span on screen now (to keep your place when the timeframe changes, or after a reconnect). */
    const keepOf = () => (view && bars.length ? { tL: bars[0].t + (view.right - view.n) * tf, tR: bars[0].t + view.right * tf } : null);

    /** opts: { fit } shows the current 4h block; { keep: { tL, tR } } shows that time span; { at } shows the day starting there. */
    async function loadChart(opts = {}) {
        const seq = ++loadSeq, s = sym, g = tf;
        if (chartStop) { try { chartStop(); } catch { /* closed */ } chartStop = null; }
        el('loading').hidden = false; el('loading').textContent = 'Loading the chart…';
        if (!sock || !sock.isOpen) return;
        try {
            const now = nowS();
            const span = opts.keep ? opts.keep.tR - opts.keep.tL : Number.isFinite(opts.at) ? (view ? view.n * g : 240 * g) : 0;
            const center = opts.keep ? (opts.keep.tL + opts.keep.tR) / 2 : Number.isFinite(opts.at) ? opts.at + span / 2 : NaN;
            const right = opts.keep ? opts.keep.tR : Number.isFinite(opts.at) ? opts.at + span : NaN;
            const latest = !Number.isFinite(center) || right >= now - 300 * g;
            const list = latest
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
        if (loadingMore || noOlder || !bars.length || !sock || !sock.isOpen) return;
        loadingMore = true;
        const seq = loadSeq, s = sym, g = tf, first = bars[0].t;
        try {
            const add = (await fetchRange(s, g, first - 1000 * g, first - 1)).filter((b) => b.t < first);
            if (seq !== loadSeq) return;
            if (!add.length) { noOlder = true; return; }
            bars = add.concat(bars); if (view) view.right += add.length; computeMacd(); dirty = true;
        } catch { /* try again on the next scroll */ } finally { loadingMore = false; }
    }
    async function loadNewer() {
        if (loadingMore || !bars.length || !sock || !sock.isOpen) return;
        loadingMore = true;
        const seq = loadSeq, s = sym, g = tf, last = bars[bars.length - 1].t, now = nowS();
        try {
            const add = (await fetchRange(s, g, last + 1, Math.min(now, last + 1000 * g))).filter((b) => b.t > last);
            if (seq !== loadSeq) return;
            if (add.length) { bars = bars.concat(add); computeMacd(); }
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

    // ---------------------------------------------------------------- view
    const idxOfT = (t) => (bars.length ? (t - bars[0].t) / tf : 0);
    const tOfIdx = (i) => (bars.length ? bars[0].t + Math.round(i) * tf : 0);
    function fit4h() {
        if (!bars.length) return;
        const last = bars[bars.length - 1];
        const tc = view ? Math.max(bars[0].t, Math.min(last.t, tOfIdx(view.right - view.n / 2))) : last.t, b0 = tc - (tc % H4), b1 = b0 + H4;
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
        const macdH = Math.round((H - TB - T) * (phone ? 0.24 : 0.22)), B = H - TB - macdH - 6, MT = B + 6, MB = H - TB;
        const bw = (R - L) / view.n, left = view.right - view.n;
        const X = (i) => L + (i - left) * bw;
        const IX = (x) => left + (x - L) / bw;
        const i0 = Math.max(0, Math.floor(left) - 1), i1 = Math.min(bars.length - 1, Math.ceil(view.right) + 1);
        let hi = -Infinity, lo = Infinity;
        for (let i = i0; i <= i1; i++) { if (bars[i].h > hi) hi = bars[i].h; if (bars[i].l < lo) lo = bars[i].l; }
        if (!Number.isFinite(hi)) { const last = bars[bars.length - 1]; hi = last.h; lo = last.l; }
        const pad = (hi - lo) * 0.1 || Math.abs(hi) * 0.001 || 1; hi += pad; lo -= pad;
        const Y = (p) => T + ((hi - p) / (hi - lo)) * (B - T);
        const P = (y) => hi - ((y - T) / (B - T)) * (hi - lo);
        G = { W, H, L, R, T, B, MT, MB, bw, left, X, IX, Y, P, hi, lo };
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

        // candles
        const body = Math.max(1, Math.min(14, bw * 0.68));
        for (let i = i0; i <= i1; i++) {
            const b = bars[i], x = X(i + 0.5), up = b.c >= b.o;
            cx.strokeStyle = cx.fillStyle = up ? col.up : col.dn;
            cx.lineWidth = 1;
            cx.beginPath(); cx.moveTo(Math.round(x) + 0.5, Y(b.h)); cx.lineTo(Math.round(x) + 0.5, Y(b.l)); cx.stroke();
            const yo = Y(b.o), yc = Y(b.c);
            cx.fillRect(Math.round(x - body / 2), Math.min(yo, yc), Math.max(1, Math.round(body)), Math.max(1, Math.abs(yc - yo)));
        }

        // risk-to-reward boxes
        if (!hide.rr) for (const r of rr[sym] || []) drawRR(r, m);

        // your lines: from the candle you dropped them on, to the right edge
        for (const ln of hide.lines ? [] : lines[sym] || []) {
            const isH = ln.kind === 'hline', y = Math.round(Y(ln.price)) + 0.5, xa = isH ? L : Math.max(L, X(idxOfT(ln.t) + 0.5));
            if (y < T || y > B || xa >= R) continue;
            const on = sel && sel.kind === 'line' && sel.id === ln.id;
            cx.strokeStyle = col.line; cx.lineWidth = on ? 2.4 : 1.6; cx.beginPath(); cx.moveTo(xa, y); cx.lineTo(R, y); cx.stroke();
            if (isH) continue;
            cx.fillStyle = on ? col.line : col.bg; cx.strokeStyle = col.line; cx.lineWidth = 1.6;
            cx.beginPath(); cx.arc(xa, y, on ? 5 : 3.5, 0, Math.PI * 2); cx.fill(); cx.stroke();
        }

        // the 50% tools, and the one being drawn
        if (!hide.fifty) for (const f of fibs[sym] || []) drawFib(f, sel && sel.kind === 'fib' && sel.id === f.id, false);
        if (fibDraft && tool === 'fifty') drawFib({ t1: fibDraft.a.t, p1: fibDraft.a.price, t2: fibDraft.b.t, p2: fibDraft.b.price, tR: Math.max(fibDraft.a.t, fibDraft.b.t) + 10 * tf }, true, true);

        // your open MT5 trades on this market, in their hour box
        drawPositions();

        // alerts on this market
        for (const a of alerts) {
            if (hide.alerts || a.sym !== sym || a.hit) continue;
            const y = Math.round(Y(a.price)) + 0.5, off = y < T + 4 ? -1 : y > B - 4 ? 1 : 0, yy = Math.max(T + 9, Math.min(B - 9, y));
            const on = sel && sel.kind === 'alert' && sel.id === a.id;
            if (!off) { cx.strokeStyle = col.ac; cx.lineWidth = on ? 2 : 1.2; cx.setLineDash([5, 4]); cx.beginPath(); cx.moveTo(L, y); cx.lineTo(R, y); cx.stroke(); cx.setLineDash([]); }
            tag(L + 6, yy, `${off < 0 ? '▲ ' : off > 0 ? '▼ ' : ''}ALERT ${fp(a.price)}`, col.ac, 'left', on);
        }

        // the price now
        const last = bars[bars.length - 1], q = quotes.get(sym), px = q ? q.price : last.c;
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

        // MACD
        drawMacd(i0, i1, X, L, R, MT, MB, AX, phone);

        // time axis
        cx.fillStyle = col.bg; cx.fillRect(0, MB, W, TB);
        cx.fillStyle = col.mut; cx.textAlign = 'center'; cx.textBaseline = 'middle'; cx.font = `${phone ? 10.5 : 11}px "Segoe UI", system-ui, sans-serif`;
        const every = bw * (H1 / tf) < 46 ? (bw * (H4 / tf) < 46 ? 86400 : H4) : H1;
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
            if ((tool === 'line' || tool === 'hline' || tool === 'fifty') && y < B) { const sn = snapAt(x, y, 8); if (sn.snapped) { cx.strokeStyle = col.line; cx.lineWidth = 2; cx.beginPath(); cx.arc(X(idxOfT(sn.t) + 0.5), Y(sn.price), 6, 0, Math.PI * 2); cx.stroke(); } }
            cx.font = `${phone ? 10.5 : 11}px "Segoe UI", system-ui, sans-serif`;
            const lab = dayHHMM(tOfIdx(Math.floor(IX(x)))), w = cx.measureText(lab).width + 12, lx = Math.max(w / 2, Math.min(R - w / 2, x));
            cx.fillStyle = col.tx; roundRect(lx - w / 2, MB + 2, w, TB - 4, 4); cx.fill(); cx.fillStyle = col.bg; cx.textAlign = 'center'; cx.textBaseline = 'middle'; cx.fillText(lab, lx, MB + TB / 2);
        }
        // the candle under the crosshair (or the newest): its time, open, high, low, close
        {
            const ri = ch && ch.x < R ? Math.max(0, Math.min(bars.length - 1, Math.floor(IX(ch.x)))) : bars.length - 1, c = bars[ri];
            if (c) {
                const parts = [[`${dayHHMM(c.t)}`, col.mut], [`O ${fp(c.o)}`, null], [`H ${fp(c.h)}`, null], [`L ${fp(c.l)}`, null], [`C ${fp(c.c)}`, null]];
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
    function drawFib(f, on, draft) {
        const { X, Y, L, R } = G;
        const i1 = idxOfT(f.t1) + 0.5, i2 = idxOfT(f.t2) + 0.5;
        const xa = Math.max(L, X(Math.min(i1, i2))), xr = Math.min(R, X(idxOfT(f.tR) + 0.5));
        if (xr <= L || xa >= R) return;
        const mid = (f.p1 + f.p2) / 2, y1 = Y(f.p1), y2 = Y(f.p2), ym = Y(mid), w = Math.max(1, xr - xa);
        cx.fillStyle = col.fibZone; cx.fillRect(xa, Math.min(y1, y2), w, Math.abs(y2 - y1));
        const hl = (y, lw) => { cx.strokeStyle = col.fib; cx.lineWidth = lw; cx.beginPath(); cx.moveTo(xa, Math.round(y) + 0.5); cx.lineTo(xa + w, Math.round(y) + 0.5); cx.stroke(); };
        hl(y1, 1.2); hl(y2, 1.2); hl(ym, on ? 2.8 : 2.2);
        cx.strokeStyle = col.fib; cx.lineWidth = 1; cx.setLineDash([4, 4]); cx.beginPath(); cx.moveTo(X(i1), y1); cx.lineTo(X(i2), y2); cx.stroke(); cx.setLineDash([]);
        cx.font = `600 ${G.W < 600 ? 10.5 : 11}px "Segoe UI", system-ui, sans-serif`; cx.textAlign = 'right'; cx.textBaseline = 'bottom'; cx.fillStyle = col.fib;
        for (const [p, lab] of [[f.p1, '0%'], [mid, '50%'], [f.p2, '100%']]) cx.fillText(`${lab}  ${fp(p)}`, xa + w - 4, Y(p) - 3);
        if (!draft) {
            const q = quotes.get(sym), px = q ? q.price : bars[bars.length - 1].c, above = px > mid;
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
            const ye = Y(p.price_open), usd = (v) => Math.abs(v - p.price_open) * p.volume;    // all ten pay $1 per 1.00 per lot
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
            if (e.soft != null) pill(xb - 4, Y(e.soft) + (up ? 12 : -12), ph ? `SL −$${usd(e.soft).toFixed(2)}` : `Your stop ${fp(e.soft)} · −$${usd(e.soft).toFixed(2)}`, col.dn, true);
            if (e.tp != null) pill(xb - 4, Y(e.tp) + (up ? -12 : 12), ph ? `TP +$${usd(e.tp).toFixed(2)}` : `Target ${fp(e.tp)} · +$${usd(e.tp).toFixed(2)}`, col.up, true);
            if (p.hard != null && !ph) { cx.font = `600 10.5px "Segoe UI", system-ui, sans-serif`; cx.fillStyle = col.dn; cx.textAlign = 'right'; cx.textBaseline = up ? 'top' : 'bottom'; cx.fillText(`protective ${fp(p.hard)}`, xb - 4, Y(p.hard) + (up ? 3 : -3)); }
            cx.font = `700 ${ph ? 10 : 11}px "Segoe UI", system-ui, sans-serif`;
            pill(xa + 4, ye + (up ? 12 : -12), `${sell ? 'SELL' : 'BUY'} ${p.volume} · ${signed(p.profit)}`, p.profit >= 0 ? col.up : col.dn, false);
            if (on) for (const v of [e.soft, e.tp]) if (v != null) { cx.fillStyle = col.bg; cx.strokeStyle = col.ac; cx.lineWidth = 2; cx.beginPath(); cx.arc((xa + xb) / 2, Y(v), ph ? 8 : 6, 0, Math.PI * 2); cx.fill(); cx.stroke(); }
        }
        cx.restore();
    }

    function drawMacd(i0, i1, X, L, R, MT, MB, AX, phone) {
        if (!macd) return;
        cx.strokeStyle = col.bd; cx.lineWidth = 1; cx.beginPath(); cx.moveTo(L, MT - 3.5); cx.lineTo(R + AX, MT - 3.5); cx.stroke();
        let amp = 0;
        for (let i = i0; i <= i1; i++) amp = Math.max(amp, Math.abs(macd.main[i] || 0), Math.abs(macd.sig[i] || 0));
        amp = amp || 1;
        const mid = (MT + MB) / 2, k = (MB - MT) / 2 - 6, Y = (v) => mid - (v / amp) * k;
        cx.strokeStyle = col.grid; cx.beginPath(); cx.moveTo(L, Math.round(mid) + 0.5); cx.lineTo(R, Math.round(mid) + 0.5); cx.stroke();
        const bw = Math.max(1, G.bw * 0.68);
        for (let i = i0; i <= i1; i++) {
            const v = macd.main[i], pv = macd.main[i - 1];
            const grow = i > 0 && Math.abs(v) > Math.abs(pv);
            cx.fillStyle = v >= 0 ? col.up : col.dn; cx.globalAlpha = grow ? 0.95 : 0.5;
            const x = X(i + 0.5), y = Y(v);
            cx.fillRect(Math.round(x - bw / 2), Math.min(y, mid), Math.max(1, Math.round(bw)), Math.max(1, Math.abs(y - mid)));
        }
        cx.globalAlpha = 1;
        cx.strokeStyle = col.amber; cx.lineWidth = 1.4; cx.beginPath();
        for (let i = i0; i <= i1; i++) { const x = X(i + 0.5), y = Y(macd.sig[i]); if (i === i0) cx.moveTo(x, y); else cx.lineTo(x, y); }
        cx.stroke();
        const v = macd.main[bars.length - 1], pv = macd.main[bars.length - 2];
        cx.font = `600 ${phone ? 10.5 : 11}px "Segoe UI", system-ui, sans-serif`; cx.textAlign = 'left'; cx.textBaseline = 'top'; cx.fillStyle = col.mut;
        cx.fillText(`MACD 12 26 9  ${v >= 0 ? 'over' : 'under'} 0 · ${Math.abs(v) > Math.abs(pv) ? 'rising' : 'fading'}`, L + 6, MT + 2);
        cx.fillStyle = col.bg; cx.fillRect(R, MT - 3, AX, MB - MT + 3);
        cx.strokeStyle = col.bd; cx.beginPath(); cx.moveTo(R + 0.5, MT); cx.lineTo(R + 0.5, MB); cx.stroke();
        cx.fillStyle = col.mut; cx.textBaseline = 'middle'; cx.font = `${phone ? 10 : 10.5}px ui-monospace, Consolas, monospace`;
        cx.fillText(v.toFixed(Math.abs(v) < 1 ? 3 : 2), R + 6, Math.max(MT + 8, Math.min(MB - 8, Y(v))));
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
            for (const p of [b.h, b.l, b.o, b.c]) { const d = Math.abs(G.Y(p) - y) + (k === ic ? 0 : 6); if (!best || d < best.d) best = { d, p, t: b.t }; }
        }
        const reach = Math.max(14, slop * 2.2);
        return best && best.d <= reach ? { t: best.t, price: best.p, snapped: true } : { t, price: raw, snapped: false };
    }

    function hitTest(x, y, slop) {
        if (!G) return null;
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
        if (tool === 'fifty') {
            const first = !fibDraft, a = first ? snapAt(p.x, p.y, touchSlop(e)) : fibDraft.a;
            if (first) fibDraft = { a, b: a };
            drag = { kind: 'fib-new', x0: p.x, y0: p.y, moved: false, first }; dirty = true; return;
        }
        if (tool) { drag = { kind: 'tap', x0: p.x, y0: p.y, moved: false }; return; }
        if (crossOn && e.pointerType !== 'mouse') { cross = p; drag = { kind: 'cross', x0: p.x, y0: p.y, moved: false }; dirty = true; return; }
        const hit = hitTest(p.x, p.y, touchSlop(e));
        if (hit) {
            if (!sel || sel.id !== hit.id) { sel = { kind: hit.kind, id: hit.id }; renderSel(); }
            const r = hit.kind === 'rr' ? (rr[sym] || []).find((z) => z.id === hit.id) : null;
            const a = hit.kind === 'alert' ? alerts.find((z) => z.id === hit.id) : null;
            const ln = hit.kind === 'line' ? (lines[sym] || []).find((z) => z.id === hit.id) : null;
            const fb = hit.kind === 'fib' ? (fibs[sym] || []).find((z) => z.id === hit.id) : null;
            if (hit.kind === 'pos') renderSel();
            drag = { kind: 'edit', hit, x0: p.x, y0: p.y, moved: false, slop: touchSlop(e), snap: r ? { ...r } : a ? { price: a.price } : ln ? { ...ln } : fb ? { ...fb } : null };
        } else {
            drag = { kind: 'pan', x0: p.x, y0: p.y, r0: view.right, moved: false };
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
            if (G && !drag) cv.style.cursor = p.y > G.MB && p.x < G.R ? 'ew-resize' : tool ? 'crosshair' : 'default';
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
        if (Math.hypot(p.x - drag.x0, p.y - drag.y0) > 6) { drag.moved = true; clearTimeout(holdTimer); }
        if (drag.kind === 'pan' && drag.moved) { view.right = drag.r0 - (p.x - drag.x0) / G.bw; clampView(); dirty = true; }
        if (drag.kind === 'edit' && drag.moved) { applyEdit(drag, p); dirty = true; }
        if (drag.kind === 'fib-new' && drag.moved && fibDraft) { fibDraft.b = snapAt(p.x, p.y, touchSlop(e)); dirty = true; }
    });
    const end = (e) => {
        const p = pos(e);
        pts.delete(e.pointerId);
        if (!drag) return;
        clearTimeout(holdTimer);
        if (drag.kind === 'pinch') { if (!pts.size) drag = null; return; }
        if (drag.kind === 'cross') { if (drag.temp) cross = null; drag = null; dirty = true; return; }
        if (drag.kind === 'tscale') { drag = null; dirty = true; return; }
        if (drag.kind === 'fib-new') {
            if (fibDraft && (drag.moved || !drag.first)) finishFib(fibDraft.a, snapAt(p.x, p.y, lastPointerType === 'touch' ? 14 : 8));
            else flashHint('Now tap the other end of the move: the low (or the high).', true);
            drag = null; dirty = true; return;
        }
        if (drag.kind === 'tap' && !drag.moved && tool) placeTool(p);
        else if (drag.kind === 'pan' && !drag.moved) { sel = null; renderSel(); }
        else if (drag.kind === 'edit' && drag.moved) { if (drag.hit.kind === 'pos') commitPos(drag.hit); else if (drag.hit.kind === 'rr') saveRR(); else if (drag.hit.kind === 'line') saveLines(); else if (drag.hit.kind === 'fib') saveFibs(); else { writeAlerts(alerts); renderAlerts(); } }
        drag = null; dirty = true;
    };
    cv.addEventListener('pointerup', end);
    cv.addEventListener('pointercancel', end);
    cv.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') { hover = null; dirty = true; } });
    cv.addEventListener('wheel', (e) => {
        e.preventDefault();
        if (!G || !view) return;
        const p = pos(e), anchor = G.IX(p.x), f = Math.exp(e.deltaY * 0.0015), n = view.n * f;
        view.right = anchor + (view.right - anchor) * f; view.n = n; clampView(); dirty = true;
    }, { passive: false });
    cv.addEventListener('dblclick', () => { fit4h(); });

    function applyEdit(d, p) {
        const price = G.P(p.y);
        if (d.hit.kind === 'pos') {                     // your stop stays on the losing side of the price, the target on the winning side
            const ps = nmPos(d.hit.id);
            if (!ps || d.hit.part === 'open') return;
            const q = quotes.get(sym), px = q ? q.price : bars[bars.length - 1].c, sell = ps.dir < 0, v = +price.toFixed(MK.get(sym).dp);
            if (!posEdit || posEdit.ticket !== ps.ticket) posEdit = { ticket: ps.ticket, soft: ps.soft, tp: ps.tp };
            if (d.hit.part === 'soft' && (sell ? v > px : v < px)) posEdit.soft = v;
            if (d.hit.part === 'tp' && (sell ? v < px : v > px)) posEdit.tp = v;
            return;
        }
        if (d.hit.kind === 'line') {
            const ln = (lines[sym] || []).find((z) => z.id === d.hit.id);
            if (!ln) return;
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
        if (tool === 'line' || tool === 'hline') {
            const sn = snapAt(p.x, p.y, lastPointerType === 'touch' ? 14 : 8);
            const ln = { id: `ln-${Date.now()}`, t: sn.t, price: sn.price, ...(tool === 'hline' ? { kind: 'hline' } : {}) };
            (lines[sym] = lines[sym] || []).push(ln); saveLines();
            sel = { kind: 'line', id: ln.id }; renderSel(); setTool(null);
            flashHint(`${ln.kind === 'hline' ? 'Horizontal line' : 'Line'} at ${fp(ln.price)}${sn.snapped ? ' (on the candle)' : ''}. Drag it to move it${ln.kind === 'hline' ? '' : ', or drag its dot to move where it starts'}.`);
            return;
        }
        if (tool === 'alert') {
            const q = quotes.get(sym), last = q ? q.price : bars[bars.length - 1].c;
            const pr = +price.toFixed(m.dp);
            if (pr === +last.toFixed(m.dp)) { flashHint('That is the price now. Tap above or below it.'); return; }
            const a = { id: `${sym}-${Date.now()}`, sym, name: m.name, price: pr, dir: pr > last ? 1 : -1, dp: m.dp, t: Math.floor(nowS()), hit: null };
            alerts.push(a); writeAlerts(alerts);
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
        (rr[sym] = rr[sym] || []).push(r); saveRR();
        sel = { kind: 'rr', id: r.id }; renderSel(); setTool(null);
        flashHint('Drag the green line (target), the red line (stop), the middle line (entry) or the right edge.');
    }
    function saveRR() { store.set('oo_rr', rr); }
    function saveLines() { store.set('oo_lines', lines); }
    function saveFibs() { store.set('oo_fib', fibs); }
    function finishFib(a, b) {
        if (!a || !b || a.price === b.price) { flashHint('The two ends are at the same price. Tap the high and then the low.', true); fibDraft = null; return; }
        const f = { id: `fib-${Date.now()}`, t1: a.t, p1: a.price, t2: b.t, p2: b.price, tR: Math.max(a.t, b.t) + Math.max(10, Math.round(view.n * 0.2)) * tf };
        (fibs[sym] = fibs[sym] || []).push(f); saveFibs();
        fibDraft = null; sel = { kind: 'fib', id: f.id }; setTool(null); renderSel();
        flashHint(`50% at ${fp((f.p1 + f.p2) / 2)}. Drag the right dot to stretch it. A candle forming above the 50% = potential bullish, below = potential bearish.`);
    }

    // the bar under the chart for what is selected
    function renderSel() {
        const bar = el('sel-bar');
        if (!sel) { bar.hidden = true; return; }
        if (sel.kind === 'pos') {                       // an open trade: what it is making now, and Close
            const p = nmPos(sel.id);
            if (!p) { sel = null; bar.hidden = true; bar.dataset.pos = ''; return; }
            const text = `${p.dir < 0 ? 'Sell' : 'Buy'} ${p.volume} lots · ${signed(p.profit)} · your stop ${fp(posNow(p).soft)}`;
            if (bar.dataset.pos === String(p.ticket)) bar.querySelector('span').textContent = text;       // the Close button stays put between polls
            else { bar.innerHTML = `<span>${esc(text)}</span><button class="del" data-a="close">Close trade</button>`; bar.dataset.pos = String(p.ticket); }
            bar.hidden = false; return;
        }
        bar.dataset.pos = '';
        if (sel.kind === 'rr') {
            const r = (rr[sym] || []).find((z) => z.id === sel.id);
            if (!r) { sel = null; bar.hidden = true; return; }
            const risk = Math.abs(r.entry - r.sl), rew = Math.abs(r.tp - r.entry);
            const dp = MK.get(sym).dp;
            if (sel.edit) bar.innerHTML = `<label>Entry<input type="number" step="any" data-f="entry" value="${r.entry.toFixed(dp)}"></label><label>Stop<input type="number" step="any" data-f="sl" value="${r.sl.toFixed(dp)}"></label><label>Target<input type="number" step="any" data-f="tp" value="${r.tp.toFixed(dp)}"></label><button data-a="save">Save</button><button data-a="cancel">Cancel</button><span class="err" data-err></span>`;
            else bar.innerHTML = `<span>${r.dir > 0 ? 'Long' : 'Short'} · 1 : ${(rew / risk).toFixed(2)} · stop ${fp(risk)}</span><button class="trade" data-a="trade">Trade</button><button data-a="r2">1:2</button><button data-a="r3">1:3</button><button data-a="flip">Flip</button><button data-a="edit">Edit</button><button class="del" data-a="del">Delete</button>`;
        } else if (sel.kind === 'line') {
            const ln = (lines[sym] || []).find((z) => z.id === sel.id);
            if (!ln) { sel = null; bar.hidden = true; return; }
            bar.innerHTML = `<span>${ln.kind === 'hline' ? 'Horizontal line' : 'Line'} · ${fp(ln.price)}</span><button data-a="alert">Alert here</button><button class="del" data-a="del">Delete</button>`;
        } else if (sel.kind === 'fib') {
            const f = (fibs[sym] || []).find((z) => z.id === sel.id);
            if (!f) { sel = null; bar.hidden = true; return; }
            bar.innerHTML = `<span>50% · ${fp((f.p1 + f.p2) / 2)}</span><button data-a="alert">Alert at 50%</button><button class="del" data-a="del">Delete</button>`;
        } else {
            const a = alerts.find((z) => z.id === sel.id);
            if (!a || a.hit) { sel = null; bar.hidden = true; return; }
            bar.innerHTML = `<span>Alert · ${a.dir > 0 ? 'rises to' : 'falls to'} ${fp(a.price)}</span><button class="del" data-a="del">Delete</button>`;
        }
        bar.hidden = false;
    }
    el('sel-bar').addEventListener('keydown', (e) => { if (e.key === 'Enter') el('sel-bar').querySelector('[data-a="save"]')?.click(); e.stopPropagation(); });
    el('sel-bar').addEventListener('click', (e) => {
        const b = e.target.closest('[data-a]');
        if (!b || !sel) return;
        const act = b.dataset.a;
        if (sel.kind === 'pos') { if (act === 'close') closePos(sel.id); return; }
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
            if (act === 'alert') { addAlert(ln.price); }
        } else if (sel.kind === 'fib') {
            const list = fibs[sym] || [], f = list.find((z) => z.id === sel.id);
            if (!f) return;
            if (act === 'del') { fibs[sym] = list.filter((z) => z !== f); sel = null; saveFibs(); }
            if (act === 'alert') addAlert((f.p1 + f.p2) / 2);
        } else if (act === 'del') { removeAlert(sel.id); sel = null; }
        renderSel(); dirty = true;
    });

    // ---------------------------------------------------------------- tools and timeframes
    const DRAW_NAME = { line: 'Line', hline: 'H-line', fifty: '50%', long: 'Long', short: 'Short' };
    function setTool(t) {
        tool = t;
        if (t !== 'fifty') fibDraft = null;
        for (const b of document.querySelectorAll('#tools [data-tool]')) b.classList.toggle('on', b.dataset.tool === t);
        el('draw-btn').classList.toggle('on', !!DRAW_NAME[t]); el('draw-lbl').textContent = DRAW_NAME[t] || 'Draw';
        el('drawer').hidden = true; el('draw-btn').setAttribute('aria-expanded', 'false');
        cv.style.cursor = t ? 'crosshair' : '';
        if (t === 'alert') flashHint('Tap the chart at the price you want to be told about.', true);
        else if (t === 'hline') flashHint(`Tap a price. The line goes straight across the chart.${magnet ? ' The magnet puts it on the nearest high, low, open or close.' : ''}`, true);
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
        const tc = tOfIdx(view.right - view.n / 2), d = new Date(tc * 1000), back = !liveMode || view.right < bars.length - 3;
        const txt = !liveMode ? `Viewing ${DOW[d.getUTCDay()]} ${d.getUTCDate()} ${MON[d.getUTCMonth()]} · Back to now ›` : 'Back to now ›';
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
    const HIDE_KINDS = ['lines', 'fifty', 'rr', 'alerts'];
    function renderHide() {
        for (const b of document.querySelectorAll('#eye-menu [data-hide]')) { const off = !!hide[b.dataset.hide]; b.classList.toggle('off', off); b.querySelector('em').textContent = off ? 'Hidden' : 'Shown'; }
        el('eye-btn').classList.toggle('on', HIDE_KINDS.some((k) => hide[k]));
    }
    el('eye-btn').addEventListener('click', (e) => { e.stopPropagation(); const m = el('eye-menu'); m.hidden = !m.hidden; el('eye-btn').setAttribute('aria-expanded', String(!m.hidden)); });
    el('eye-menu').addEventListener('click', (e) => {
        const b = e.target.closest('[data-hide]');
        if (!b) return;
        const k = b.dataset.hide; hide[k] = !hide[k]; store.set('oo_hide', hide);
        if (sel && hide[{ line: 'lines', fib: 'fifty', rr: 'rr', alert: 'alerts' }[sel.kind]]) { sel = null; renderSel(); }
        renderHide(); dirty = true;
    });
    document.addEventListener('pointerdown', (e) => { if (!el('eye-menu').hidden && !e.target.closest('#eye-menu') && !e.target.closest('#eye-btn')) el('eye-menu').hidden = true; });
    setInterval(() => { if (liveMode && bars.length) dirty = true; }, 1000);   // the countdown

    function renderTf() { for (const b of document.querySelectorAll('#tf [data-tf]')) b.classList.toggle('on', Number(b.dataset.tf) === tf); }

    // ---------------------------------------------------------------- markets
    function setSym(s, opts) {
        if (!MK.has(s)) return;
        if (s !== sym) { sym = s; store.set('oo_sym', s); sel = null; posEdit = null; closeTicket(); setTool(null); renderSel(); view = null; bars = []; macd = null; dirty = true; loadChart(opts || { fit: true }); }
        else if (opts) loadChart(opts);
        renderHeader(); for (const m of MARKETS) renderMarketRow(m.sym);
        if (isPhone()) setView('chart');
    }
    function renderMarkets() {
        el('mk-list').innerHTML = MARKETS.map((m) => `<button class="mk" data-sym="${m.sym}"><span><span class="nm">${esc(m.name)}</span> <span class="al" data-al></span><br><span class="sub">${esc(m.full)}</span></span>`
            + `<span><span class="px" data-px>—</span><br><span class="ch" data-ch></span></span></button>`).join('');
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
    el('mk-list').addEventListener('click', (e) => { const b = e.target.closest('[data-sym]'); if (b) setSym(b.dataset.sym); });
    function renderHeader() {
        const m = MK.get(sym), q = quotes.get(sym);
        el('mkt-name').textContent = m.name;
        const p = el('mkt-price');
        p.textContent = q ? q.price.toFixed(m.dp) : '—';
        p.className = `mkt-price ${q && q.hourOpen ? (q.price >= q.hourOpen ? 'up' : 'dn') : ''}`;
        document.title = q ? `${m.name} ${q.price.toFixed(m.dp)} · Oracle of Omaha` : 'Oracle of Omaha';
    }

    // ---------------------------------------------------------------- alerts (shared with the Scanner and HourMap)
    const readAlerts = () => { const a = store.get(ALERT_KEY, []); return Array.isArray(a) ? a : []; };
    function writeAlerts(a) { store.set(ALERT_KEY, a); }
    function addAlert(price) {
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

    // ---------------------------------------------------------------- trading: MT5 demo through the bridge (Scanner\mt5_bridge.py)
    // You mark the trade with a Long / Short box (or press Trade this setup), press Trade, read the ticket, press Approve.
    // The bridge sends a market order with a protective stop beyond yours and watches your own (soft) stop next to MT5, so it
    // works with this page closed. The trades carry their own magic number, so the Scanner never moves or closes them.
    const BRIDGE = store.get('oo_bridge', 'http://127.0.0.1:8139');
    const nm = { up: null, err: '', st: null };          // st: the bridge's /nm/state (account, settings, hour count, trades)
    let ticket = null;                                     // the ticket open now: { rrId, risk, q, err, busy, seq }
    let posEdit = null;                                    // an open trade's line being dragged: { ticket, soft, tp }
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
        if (nm.up === null) { box.className = 'note-box'; box.innerHTML = '<span>Looking for the MT5 bridge…</span>'; return; }
        if (!nm.up) { box.className = 'note-box bad'; box.innerHTML = `<span class="eng-t"><b>${nm.err === OLD_BRIDGE ? 'Restart the bridge' : nm.err ? 'MT5 is not ready' : 'Trading is off'}</b><span>${esc(nm.err || NO_BRIDGE)}</span></span>`; return; }
        const bad = !s.demo ? 'MT5 is logged in to a real account: trading from here only works on demo.' : !s.connected ? 'MT5 has lost its connection to Deriv.' : !s.algo ? 'Algo Trading is off in MT5: press its button in the MT5 toolbar.' : '';
        const h = s.hour;
        box.className = `note-box ${bad ? 'bad' : 'live'}`;
        box.innerHTML = `${bad ? '' : '<i class="dot"></i>'}<span class="eng-t" style="flex:1"><b>${bad ? esc(bad) : `MT5 demo · balance ${money(s.balance)}`}</b><span>${h.count} of ${h.limit} trades this hour${h.full ? ` · the next can go at ${hhmm(h.next)} UTC` : ''}</span></span>`;
    }

    // the ticket: everything about the trade before you approve it, read again from MT5 every second and a half
    function openTicket(rrId) {
        ticket = { rrId, risk: nm.st ? nm.st.settings.risk : 1, q: null, err: '', busy: false, seq: 0 };
        document.body.classList.add('tk-open');
        renderTicket(true); quoteTicket();
    }
    function closeTicket() { ticket = null; clearTimeout(tkTimer); el('ticket').hidden = true; document.body.classList.remove('tk-open'); }
    const tkBox = () => (ticket ? (rr[sym] || []).find((z) => z.id === ticket.rrId) : null);
    const tkAsk = (r) => { const dp = MK.get(sym).dp; return { sym, dir: r.dir, sl: +r.sl.toFixed(dp), tp: +r.tp.toFixed(dp), risk: ticket.risk }; };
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
        const m = MK.get(sym), sell = r.dir < 0, side = sell ? 'SELL' : 'BUY', q = ticket.q;
        if (first || !el('tk-risk') || ticket.dir !== r.dir) {      // built once (again if the box is flipped); after that only the numbers change
            ticket.dir = r.dir;
            box.innerHTML = `<div class="tk-h"><b class="${sell ? 'dn' : 'up'}">${side}</b><span>${esc(m.name)}</span><small>MT5 demo · at the price now</small><button class="x" data-tk="x" aria-label="Close the ticket">${X_IC}</button></div>`
                + `<label class="tk-risk">Risk <input id="tk-risk" type="number" min="0.05" max="10" step="0.1" inputmode="decimal" value="${ticket.risk}">% of the balance <b id="tk-want"></b></label><div id="tk-body"></div>`
                + `<div class="tk-btns"><button class="tk-go ${sell ? 'dn' : 'up'}" data-tk="go" disabled>Approve ${side}</button><button data-tk="x">Cancel</button></div>`
                + '<p class="tk-note">Drag the red line of the box to move your stop: this follows. Once placed, the bridge closes the trade at your stop, and MT5 holds the protective stop in case this PC or the bridge stops.</p>';
        }
        const f = (v) => (v == null ? '—' : Number(v).toFixed(q ? q.digits : m.dp));
        const row = (name, val, sub, usd, cls) => `<div class="${cls || ''}"><dt>${name}</dt><dd>${val}${sub ? `<small>${sub}</small>` : ''}</dd><span class="usd">${usd || ''}</span></div>`;
        el('tk-want').textContent = q ? `= ${money(q.risk_want)} of ${money(q.balance)}` : '';
        let html = '';
        if (q) {
            html += '<dl class="tk-rows">'
                + row('Price now', f(q.price), `spread ${f(q.spread)}`)
                + row('Lot', String(q.lot), q.lot_min ? `smallest ${q.lot_min}` : '')
                + row('Your stop', f(q.soft), `${f(q.soft_pts)} points`, q.soft_usd != null ? `−${money(q.soft_usd)}` : '', 'dn')
                + row('Protective stop', f(q.hard), `${f(q.hard_pts)} points · held by MT5`, q.hard_usd != null ? `−${money(q.hard_usd)}` : '', 'dn2')
                + (q.tp != null ? row('Target', f(q.tp), `${f(q.tp_pts)} points${q.rr ? ` · 1:${q.rr}` : ''}`, q.tp_usd != null ? `+${money(q.tp_usd)}` : '', 'up') : '')
                + row('Trades this hour', `${q.hour.count} of ${q.hour.limit}`, q.hour.full ? `next at ${hhmm(q.hour.next)} UTC` : '')
                + '</dl>';
        }
        const probs = ticket.err ? [ticket.err] : q ? q.problems : [];
        if (probs.length) html += `<ul class="tk-prob">${probs.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>`;
        if (!q && !ticket.err) html += '<p class="tk-note">Asking MT5…</p>';
        const body = el('tk-body');
        if (body.dataset.h !== html) { body.innerHTML = html; body.dataset.h = html; }
        // the button itself is never replaced, so a tap is never lost to a refresh
        const go = box.querySelector('[data-tk="go"]'), ok = !!(q && q.ok && !ticket.err && !ticket.busy);
        const label = ticket.busy ? 'Sending…' : `Approve ${side}${q && q.ok ? ` ${q.lot} lots` : ''}`;
        if (go.textContent !== label) go.textContent = label;
        if (go.disabled !== !ok) go.disabled = !ok;
        box.hidden = false;
    }
    el('ticket').addEventListener('input', (e) => {
        if (e.target.id !== 'tk-risk' || !ticket) return;
        const v = Number(String(e.target.value).replace(',', '.'));
        if (Number.isFinite(v) && v >= 0.05 && v <= 10) { ticket.risk = v; tkSoon(); }
    });
    el('ticket').addEventListener('click', (e) => {
        const b = e.target.closest('[data-tk]');
        if (!b) return;
        if (b.dataset.tk === 'x') { closeTicket(); dirty = true; }
        if (b.dataset.tk === 'go') approveTicket();
    });
    async function approveTicket() {
        const r = tkBox();
        if (!ticket || !r || ticket.busy || !ticket.q || !ticket.q.ok) return;
        const m = MK.get(sym), s = sym, q = ticket.q;
        // send exactly what the ticket shows: if the box moved or flipped since, read the new ticket first
        if (ticket.asked !== JSON.stringify(tkAsk(r))) { quoteTicket(); return; }
        ticket.busy = true; renderTicket();
        try {
            const o = await bridgeCall('/nm/order', { sym: s, dir: q.dir, sl: q.soft, tp: q.tp, risk: q.risk_pct, approve: true });
            rr[s] = (rr[s] || []).filter((z) => z !== r); saveRR();          // the box becomes the trade's own lines
            closeTicket();
            flashHint(`${r.dir < 0 ? 'SELL' : 'BUY'} ${m.name} ${o.volume} lots placed at ${Number(o.price).toFixed(m.dp)} (#${o.ticket}). Risk to your stop ${money(o.risk)}. The bridge watches your stop.`);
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
            return `<div class="row nm" data-pos="${p.ticket}" data-sym="${esc(p.sym)}"><span class="ic ${p.dir > 0 ? 'up' : 'dn'}">${arrow(p.dir)}</span><span><b>${esc(m.name)} ${p.dir > 0 ? 'Buy' : 'Sell'} ${p.volume} lots</b>`
                + (open ? `<small>Chart trade · in ${f(p.price_open)} · your stop ${f(p.soft)} · protective ${f(p.hard)}${p.tp ? ` · target ${f(p.tp)}` : ''}</small><small>${dayHHMM(p.time)} UTC · #${p.ticket}</small>`
                    : `<small>Chart trade · in ${f(p.price_open)} → out ${f(p.price_close)} · ${esc(p.why)}</small><small>${dayHHMM(p.time)} → ${dayHHMM(p.time_close)} UTC</small>`)
                + `</span><span class="rt"><span class="pl ${p.profit >= 0 ? 'up' : 'dn'}">${signed(p.profit)}</span>${open ? `<button class="mini dn" data-close="${p.ticket}">Close</button>` : ''}</span></div>`;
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
        sel = { kind: 'pos', id: tk }; renderSel(); dirty = true;
    });
    setInterval(renderTrades, 3000);

    // ---------------------------------------------------------------- views (phone: one at a time) and the side tabs
    const isPhone = () => window.matchMedia('(max-width: 1023px)').matches;
    function setView(v) {
        document.body.dataset.view = v;
        for (const b of document.querySelectorAll('#bottom [data-view]')) b.classList.toggle('on', b.dataset.view === v);
        if (v === 'alerts' || v === 'trades') setSideTab(v);
        if (v === 'chart') dirty = true;
    }
    function setSideTab(t) {
        for (const b of document.querySelectorAll('#side-tabs [data-side]')) b.classList.toggle('on', b.dataset.side === t);
        el('p-alerts').hidden = t !== 'alerts'; el('p-trades').hidden = t !== 'trades';
        if (t === 'trades') renderTrades();
    }
    function openSide(t) { if (isPhone()) setView(t); else setSideTab(t); }
    el('bottom').addEventListener('click', (e) => { const b = e.target.closest('[data-view]'); if (b) setView(b.dataset.view); });
    el('side-tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-side]'); if (b) setSideTab(b.dataset.side); });
    el('mkt-pick').addEventListener('click', () => setView('markets'));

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
    window.addEventListener('keydown', (e) => { if (e.target.closest && e.target.closest('input')) return; if (e.key === 'Escape') { setTool(null); sel = null; closeTicket(); renderSel(); dirty = true; } if ((e.key === 'Delete' || e.key === 'Backspace') && sel && e.target === document.body) el('sel-bar').querySelector('[data-a="del"]')?.click(); });
    alerts = readAlerts();
    renderTheme(); renderTf(); renderMagnet(); renderCross(); renderHide(); renderMarkets(); renderHeader(); renderAlerts(); renderBell(); renderNotify(); renderTrades();
    renderNmStatus(); renderNmSettings(); setSideTab('alerts');
    setView('chart');
    pollBridge(); setInterval(pollBridge, 2000);
    (function loop() { if (dirty) draw(); requestAnimationFrame(loop); })();
    connect();
})();
