// The Setup watcher for Oracle of Omaha: the MACD crosses of the 10 vol indices, the same reading as Scanner/cross.html,
// with the same settings (they share this browser's cx_* keys, so the two pages always agree).
//
//  - MACD as MT5 draws it (12, 26, 9): bars = EMA12 − EMA26 of the closes, line = the 9-bar simple average of the bars.
//  - A cross = the first bar to close on the other side of the line, read when its candle closes. Only crosses inside
//    the current UTC hour count.
//  - Early (on by default): the candle still forming is read on every price too. When its bar goes across the line the
//    market rings once for that candle ("forming"); at the close comes "confirmed" or "went back".
//  - Chance: how often a market moving at its normal speed (the spread of its last 120 closes) reaches a new hour high
//    (bars above) or a new hour low (bars below) in the minutes left.
//  - MACD height: how tall the bar is, against this market's usual bar (the average bar height of its last 250 candles on
//    this candle size). 100% = a usual bar. Short bars = price has been going sideways. A cross whose bar is under your
//    height line (Setup settings) shows as "short" and does not ring.
//  - Your settings pick which ring: the candle (1m 2m 3m 5m 15m), the best N, the lowest chance, the side, the MACD height,
//    the markets.
// It only reads prices. It never trades. The page that loads it does the ringing (onAlert) and the drawing (onChange).
(function () {
    'use strict';
    const LOAD = 300, TFS = [60, 120, 180, 300, 900];
    const TFN = { 60: '1m', 120: '2m', 180: '3m', 300: '5m', 900: '15m' };
    // symbol, name, decimals, MT5 spread (a new high or low has to clear it)
    const LIST = [
        ['1HZ10V', 'V10 (1s)', 2, 0.38], ['R_10', 'V10', 3, 0.188], ['1HZ25V', 'V25 (1s)', 2, 70.05], ['R_25', 'V25', 3, 0.331],
        ['1HZ50V', 'V50 (1s)', 2, 51.75], ['R_50', 'V50', 4, 0.023], ['1HZ75V', 'V75 (1s)', 2, 1.45], ['R_75', 'V75', 4, 14.31],
        ['1HZ100V', 'V100 (1s)', 2, 0.61], ['R_100', 'V100', 2, 0.24],
    ];
    const hourOf = (t) => Math.floor(t / 3600) * 3600;

    function macdOf(bars) {
        const n = bars.length, main = new Float64Array(n), sig = new Float64Array(n), a12 = 2 / 13, a26 = 2 / 27;
        let e12 = NaN, e26 = NaN, sum = 0;
        for (let i = 0; i < n; i++) {
            const c = bars[i].c;
            e12 = Number.isNaN(e12) ? c : e12 + a12 * (c - e12);
            e26 = Number.isNaN(e26) ? c : e26 + a26 * (c - e26);
            main[i] = e12 - e26;
            sum += main[i]; if (i >= 9) sum -= main[i - 9];
            sig[i] = sum / Math.min(9, i + 1);
        }
        return { main, sig };
    }
    function erf(x) {
        const s = Math.sign(x); x = Math.abs(x);
        const t = 1 / (1 + 0.3275911 * x);
        return s * (1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x));
    }
    const Phi = (z) => 0.5 * (1 + erf(z / Math.SQRT2));
    const HS = [0, 50, 75, 100, 125, 150];
    /** The usual MACD bar: the average bar height of the (up to) 250 closed candles before i, skipping the first 60 loaded
     *  (the averages are still settling there). */
    function usualAt(main, i) {
        let s = 0, n = 0;
        for (let k = Math.max(60, i - 250); k < i; k++) { s += Math.abs(main[k]); n++; }
        return n ? s / n : 0;
    }

    /** opts: { store: { get, set }, onAlert(ev), onChange() }. ev.type: 'cross' | 'early' | 'confirmed' | 'back'. */
    function create(opts) {
        const store = opts.store, onAlert = opts.onAlert || (() => {}), onChange = opts.onChange || (() => {});
        const M = new Map(LIST.map(([sym, name, dp, spread]) => [sym, { sym, name, dp, spread, bars: [], forming: null, cross: null, early: null, earlyRang: 0, earlySide: 0, side: 0, sinceT: 0, sd: 0, avgBody: 0, usual: 0, hLive: null, stop: null, fresh: false }]));
        let G = TFS.includes(store.get('cx_g', 300)) ? store.get('cx_g', 300) : 300;
        const S = {
            early: store.get('cx_early', true), sound: store.get('cx_sound', true), tg: store.get('cx_tg', false),
            top: [1, 3, 5, 10].includes(store.get('cx_top', 3)) ? store.get('cx_top', 3) : 3,
            min: [0, 30, 50, 70].includes(store.get('cx_min', 0)) ? store.get('cx_min', 0) : 0,
            side: [0, 1, -1].includes(store.get('cx_side', 0)) ? store.get('cx_side', 0) : 0,
            off: Array.isArray(store.get('cx_off', [])) ? store.get('cx_off', []) : [],
            h: HS.includes(store.get('cx_h', 75)) ? store.get('cx_h', 75) : 75,
        };
        const pctOf = (m, v) => (m.usual > 0 ? Math.round((Math.abs(v) / m.usual) * 100) : null);
        let sock = null, clockOff = 0, subGen = 0;
        const nowS = () => Date.now() / 1000 + clockOff;
        const watched = () => [...M.values()].filter((m) => !S.off.includes(m.sym));
        const loaded = () => watched().every((m) => m.bars.length);

        /** After a candle closes: which side the bars are on, since when, and the cross of this hour if any. */
        function read(m, live) {
            const b = m.bars, n = b.length;
            if (n < 60) return;
            const { main, sig } = macdOf(b), sideAt = (i) => (main[i] > sig[i] ? 1 : -1);
            m.side = sideAt(n - 1);
            let k = n - 1;
            while (k > 0 && sideAt(k - 1) === m.side) k--;
            m.sinceT = b[k].t;
            const H0 = hourOf(b[n - 1].t + G);
            const prev = b.filter((x) => x.t >= H0 - 3600 && x.t < H0);
            m.avgBody = prev.length ? prev.reduce((s, x) => s + Math.abs(x.c - x.o), 0) / prev.length : 0;
            const L = b.slice(-121), d = L.slice(1).map((x, i) => x.c - L[i].c), mu = d.reduce((s, x) => s + x, 0) / d.length;
            m.sd = Math.sqrt(d.reduce((s, x) => s + (x - mu) ** 2, 0) / d.length) / Math.sqrt(G / 60);   // per minute
            m.usual = usualAt(main, n);
            const was = m.cross;
            if (k > 0 && b[k].t >= hourOf(b[n - 1].t)) {
                const c = b[k];
                m.cross = { side: m.side, t: c.t, price: c.c, bodyX: m.avgBody ? Math.abs(c.c - c.o) / m.avgBody : 0, h: pctOf(m, main[k]) };
                if (live && (!was || was.t !== c.t)) m.fresh = true;
            } else m.cross = null;
        }
        /** The candle still forming: are its MACD bars already across the line, before it closes? */
        function readForming(m) {
            const f = m.forming, b = m.bars;
            if (!f || b.length < 60 || !m.side) { m.early = null; m.hLive = null; return; }
            const { main, sig } = macdOf(b.concat([f])), n = b.length;
            const s = main[n] > sig[n] ? 1 : -1;
            m.hLive = pctOf(m, main[n]);                                   // the bar of the candle still forming
            m.early = s !== m.side ? { side: s, t: f.t, price: f.c, bodyX: m.avgBody ? Math.abs(f.c - f.o) / m.avgBody : 0, forming: true, h: m.hLive } : null;
        }
        const active = (m) => m.early || m.cross;

        /** Where the market is this hour, and its chance of a new high (bars above) or low (bars below) before the hour ends. */
        function where(m) {
            const now = nowS(), H0 = hourOf(now), left = (H0 + 3600 - now) / 60;
            const hb = m.bars.filter((x) => x.t >= H0);
            if (m.forming && m.forming.t >= H0) hb.push(m.forming);
            const last = m.forming || m.bars[m.bars.length - 1];
            const w = { price: last ? last.c : NaN, hi: hb.length ? Math.max(...hb.map((x) => x.h)) : NaN, lo: hb.length ? Math.min(...hb.map((x) => x.l)) : NaN, left, chance: null };
            const x = active(m);
            if (x && x.t >= H0 && left > 0 && m.sd > 0) {
                const d = (x.side > 0 ? Math.max(w.hi - w.price, 0) : Math.max(w.price - w.lo, 0)) + m.spread;
                w.chance = Math.min(0.99, 2 * (1 - Phi(d / (m.sd * Math.sqrt(left)))));
            }
            return w;
        }
        function ranked() {
            const rows = watched().map((m) => ({ m, w: where(m) }));
            rows.sort((a, b) => (b.w.chance ?? -1) - (a.w.chance ?? -1));
            return rows;
        }
        /** The cross's bar made it to your height line (always true when the line is off). */
        const tall = (x) => !S.h || (x && x.h != null && x.h >= S.h);
        const passes = (r) => r.w.chance != null && r.w.chance * 100 >= S.min && (!S.side || active(r.m).side === S.side) && tall(active(r.m));
        const pick = (rows) => rows.filter(passes).slice(0, S.top);

        function afterClose() {
            for (const r of pick(ranked())) if (r.m.fresh) onAlert({ type: 'cross', m: r.m, w: r.w, x: r.m.cross, G });
            for (const m of M.values()) m.fresh = false;
        }
        function earlyCheck(m) {
            if (!S.early || !m.early || m.earlyRang === m.early.t || S.off.includes(m.sym) || !loaded()) return;
            const r = pick(ranked()).find((x) => x.m === m);
            if (!r) return;
            m.earlyRang = m.early.t; m.earlySide = m.early.side;
            onAlert({ type: 'early', m, w: r.w, x: m.early, G });
        }
        function settle(m, t) {
            if (m.earlyRang !== t) return;
            const ok = !!(m.cross && m.cross.t === t && m.cross.side === m.earlySide);
            if (ok) m.fresh = false;                                        // you heard about it while it formed
            onAlert({ type: ok ? 'confirmed' : 'back', m, t, side: m.earlySide, G });
            m.earlyRang = 0;
        }

        function onCandle(m, c) {
            const f = m.forming;
            if (!f || c.t === f.t) m.forming = c;
            else if (c.t > f.t) { m.bars.push(f); if (m.bars.length > LOAD + 60) m.bars.shift(); m.forming = c; read(m, true); settle(m, f.t); afterClose(); }
            readForming(m); earlyCheck(m);
            onChange();
        }
        function stopAll() { for (const m of M.values()) { if (m.stop) { try { m.stop(); } catch { /* gone */ } } m.stop = null; } }
        function subscribeAll() {
            stopAll();
            if (!sock || !sock.isOpen) return;
            const gen = ++subGen;
            for (const m of M.values()) {
                m.bars = []; m.forming = null; m.cross = null; m.early = null; m.earlyRang = 0; m.earlySide = 0; m.side = 0; m.sinceT = 0; m.fresh = false;
                try {
                    m.stop = sock.subscribe({ ticks_history: m.sym, style: 'candles', granularity: G, count: LOAD, end: 'latest' }, (msg, err) => {
                        if (gen !== subGen || err || !msg) return;      // a lost stream comes back with the Terminal's reconnect
                        if (msg.candles) {
                            const rows = msg.candles.map((c) => ({ t: +c.epoch, o: +c.open, h: +c.high, l: +c.low, c: +c.close })).filter((c) => [c.t, c.o, c.h, c.l, c.c].every(Number.isFinite));
                            m.forming = rows.pop() || null; m.bars = rows;
                            read(m, false); readForming(m); earlyCheck(m);
                            onChange();
                        } else if (msg.ohlc) {
                            const o = msg.ohlc, ep = Number(o.epoch), c = { t: Number(o.open_time), o: +o.open, h: +o.high, l: +o.low, c: +o.close };
                            if (![c.t, c.o, c.h, c.l, c.c].every(Number.isFinite)) return;
                            if (Number.isFinite(ep)) clockOff = ep - Date.now() / 1000;
                            onCandle(m, c);
                        }
                    });
                } catch { /* the socket closed meanwhile: attach() runs again on the reconnect */ }
            }
            onChange();
        }

        return {
            TFS, TFN, LIST, HS, M, S, hourOf, nowS, active, where, ranked, pick, passes, tall, watched, loaded, usualAt,
            get G() { return G; },
            /** A new socket (first connect or a reconnect): load and watch all again. */
            attach(s) { sock = s; subscribeAll(); },
            setG(g) { if (!TFS.includes(g) || g === G) return; G = g; store.set('cx_g', G); subscribeAll(); },
            set(k, v) {
                S[k] = v; store.set({ early: 'cx_early', sound: 'cx_sound', tg: 'cx_tg', top: 'cx_top', min: 'cx_min', side: 'cx_side', off: 'cx_off', h: 'cx_h' }[k], v);
                onChange();
            },
            /** The crosses page changed a setting in this browser: take it. */
            reload() {
                const g = store.get('cx_g', G);
                S.early = store.get('cx_early', true); S.sound = store.get('cx_sound', true); S.tg = store.get('cx_tg', false);
                S.top = store.get('cx_top', 3); S.min = store.get('cx_min', 0); S.side = store.get('cx_side', 0); S.off = store.get('cx_off', []);
                S.h = HS.includes(store.get('cx_h', 75)) ? store.get('cx_h', 75) : 75;
                if (TFS.includes(g) && g !== G) { G = g; subscribeAll(); } else onChange();
            },
        };
    }
    window.NightSetup = { create };
})();
