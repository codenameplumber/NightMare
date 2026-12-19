// The swing reader for Oracle of Omaha: his 25% / 50% turn rule (13 Dec) on the 30-second candles of the 10 vol indices.
// It only flags. It never trades and never rings: you look at the chart and place the trade yourself.
//
// Closed 30 s candles only (never the candle still forming), built here from the ticks on this file's own connection.
//
//  1. THE SWING. From the last turn to the lowest wick so far (falling) or the highest wick so far (rising). A move back
//     against it is measured the same way, from that low / high to its own far end, once it is big enough (rule 2).
//  2. IT COUNTS only when it is bigger than 10 x that market's spread.
//  3. RECALIBRATE. Every new low / high moves the end of the swing and its 25% and 50% lines.
//  4. AMBER. A 30 s candle closes back past the 25% line: possible low / possible high. No trade.
//  5. TURN. A 30 s candle closes back past the 50% line: the low / high is made. It becomes the new "last turn".
//  6. MACD (EMA12 − EMA26 of the 30 s closes) at that close: on the old side of zero and shrinking, or just crossed
//     to the trade's side = ENTRY (green buy / red sell).
//  7. Anything else (still growing on the old side, or already well past zero) = NO TRADE.
//  8. Amber and then a new low / high in the swing's direction = it was a correction, the trend goes on.
//  9. A high that is under the high before it is a lower high (LH); a low over the low before it is a higher low (HL).
// 10. BROKEN LEVEL. When the swing passes the turn before it on that side, that level is kept and shown.
//  Getting out: no fixed target. After an entry, amber on the new swing = take some profit and wait for the correction.
(function () {
    'use strict';
    const G = 30, PAGE = 2000, WARM = 230 * 60, KEEP = 520, DEEP = 12 * 3600, DEEPKEEP = 1500, FRESH = 4, TEN = 10;
    const LIST = [
        ['1HZ10V', 'V10 (1s)', 2], ['R_10', 'V10', 3], ['1HZ25V', 'V25 (1s)', 2], ['R_25', 'V25', 3], ['1HZ50V', 'V50 (1s)', 2],
        ['R_50', 'V50', 4], ['1HZ75V', 'V75 (1s)', 2], ['R_75', 'V75', 4], ['1HZ100V', 'V100 (1s)', 2], ['R_100', 'V100', 2],
    ];
    // MT5 spreads as read on Deriv-Demo (16 Nov). Rule 2 uses 10 x these.
    const SPREAD = { '1HZ10V': 0.38, R_10: 0.188, '1HZ25V': 70.05, R_25: 0.331, '1HZ50V': 51.75, R_50: 0.023, '1HZ75V': 1.45, R_75: 14.31, '1HZ100V': 0.61, R_100: 0.24 };
    const tickSec = (s) => (s.startsWith('1HZ') ? 1 : 2);

    function addTick(list, t, p) {
        const b0 = t - (t % G), last = list[list.length - 1];
        if (last && b0 === last.t) { last.c = p; if (p > last.h) last.h = p; if (p < last.l) last.l = p; return 0; }
        if (last && b0 < last.t) return -1;
        let n = 0;
        if (last) for (let k = last.t + G; k < b0; k += G) { list.push({ t: k, c: last.c, h: last.c, l: last.c }); n++; }
        list.push({ t: b0, c: p, h: p, l: p });
        return n + 1;
    }
    function macdMain(C) {
        const m = new Float64Array(C.length); let a = NaN, b = NaN;
        for (let i = 0; i < C.length; i++) { a = Number.isNaN(a) ? C[i] : a + (2 / 13) * (C[i] - a); b = Number.isNaN(b) ? C[i] : b + (2 / 27) * (C[i] - b); m[i] = a - b; }
        return m;
    }

    /** Where a market stands by the rule, from its closed candles alone. spread = that market's spread.
     *  The swing now running goes from the last turn S to its far end E. A move against it, from E to K, is a swing too
     *  once it is bigger than the floor: it is measured from E (the last turn on that side) the same way. */
    function readSwing(sym, bars, spread, trace, opts) {
        const n = bars.length;
        const NEST = !(opts && opts.nested === false), MINB = (opts && opts.min) || 90;   // nested: false = no small swings inside a swing
        if (n < MINB || !(spread > 0)) return null;
        const C = bars.map((b) => b.c), main = macdMain(C), FLOOR = TEN * spread;
        let P0 = null;                                          // the turn before the last one
        let S = null, E = null, K = null, mainAm = -1, ctrAm = -1, prevH = null, prevL = null, ev = null, broke = null, corrI = -1, hi = 0, lo = 0;
        const turn = (pt, up) => {
            const prev = up ? prevH : prevL, t = { p: pt.p, i: pt.i, up };
            t.tag = !prev ? (up ? 'H' : 'L') : up ? (t.p > prev.p ? 'HH' : 'LH') : (t.p < prev.p ? 'LL' : 'HL');
            if (up) prevH = t; else prevL = t;
            return t;
        };
        /** The furthest wick after bar `from`, up to bar `to`: the highest if `high`, else the lowest. null if there is no bar. */
        const far = (from, to, high) => { let k = -1; for (let j = from + 1; j <= to; j++) if (k < 0 || (high ? bars[j].h > bars[k].h : bars[j].l < bars[k].l)) k = j; return k < 0 ? null : { p: high ? bars[k].h : bars[k].l, i: k }; };
        /** For the chart: one finished swing, from point a to point b, ended at candle end. */
        const seg = (a, b, end, hit) => { if (trace && Math.abs(a.p - b.p) > FLOOR) trace.push({ ai: a.i, ap: a.p, bi: b.i, bp: b.p, end, hit, live: false }); };
        const entry = (i, side, line, t) => {
            const m = main[i], m1 = i ? main[i - 1] : 0, shrinking = side * m < 0 && Math.abs(m) < Math.abs(m1), crossed = side * m > 0 && side * m1 <= 0;
            ev = { i, side, price: C[i], line, ok: shrinking || crossed, turn: t, tag: t.tag, failI: -1,
                macd: shrinking ? 'shrinking toward zero' : crossed ? 'just crossed zero' : side * m < 0 ? 'still growing on the old side' : 'already past zero' };
        };
        const step = (i) => {
            const b = bars[i];
            if (!S) {                                           // the first swing: the first high-to-low (or low-to-high) bigger than the floor
                if (b.h > bars[hi].h) hi = i; if (b.l < bars[lo].l) lo = i;
                if (hi !== lo && bars[hi].h - bars[lo].l > FLOOR) {
                    if (hi < lo) { S = turn({ p: bars[hi].h, i: hi }, true); E = { p: bars[lo].l, i: lo }; }
                    else { S = turn({ p: bars[lo].l, i: lo }, false); E = { p: bars[hi].h, i: hi }; }
                    K = far(E.i, i, S.up);
                }
                return;
            }
            if (ev && ev.failI < 0 && (ev.side > 0 ? b.l < ev.turn.p : b.h > ev.turn.p)) ev.failI = i;   // price went back past the turn it entered on
            const fall = S.up, d = fall ? -1 : 1;               // d = the way the swing is running; −d = the way price comes back
            if (fall ? b.l < E.p : b.h > E.p) {                 // rule 3: a new low / high, the lines move
                E = { p: fall ? b.l : b.h, i }; K = null;
                if (mainAm >= 0) corrI = i;                     // rule 8: it was only a correction
                mainAm = -1; ctrAm = -1;
                const lv = fall ? prevL : prevH;                // rule 10: the turn before it on that side is passed
                if (lv && (fall ? E.p < lv.p : E.p > lv.p) && !(broke && broke.p === lv.p)) broke = { p: lv.p, i, tag: lv.tag };
            } else if (!K || (fall ? b.h > K.p : b.l < K.p)) { K = { p: fall ? b.h : b.l, i }; ctrAm = -1; }
            const leg = Math.abs(S.p - E.p);
            if (leg > FLOOR && -d * (b.c - (E.p - d * 0.5 * leg)) > 0) {          // rule 5: closed back past the 50%, the low / high at E is made
                seg(S, E, i, true);
                const t = turn(E, !S.up);
                entry(i, -d, E.p - d * 0.5 * leg, t);
                P0 = S; S = t; E = K || { p: b.c, i }; K = far(E.i, i, S.up); mainAm = -1; ctrAm = -1;
                return;
            }
            if (leg > FLOOR && mainAm < 0 && -d * (b.c - (E.p - d * 0.25 * leg)) > 0) mainAm = i;   // rule 4
            if (K && NEST) {                                    // the move against it, measured from E the same way
                const cl = Math.abs(K.p - E.p);
                if (cl > FLOOR && d * (b.c - (K.p + d * 0.5 * cl)) > 0) {         // closed back past its 50%: K is made (a lower high / higher low)
                    seg(S, E, K.i, false); seg(E, K, i, true);
                    P0 = turn(E, !S.up);
                    const t = turn(K, S.up);
                    entry(i, d, K.p + d * 0.5 * cl, t);
                    S = t; E = far(K.i, i, !S.up) || { p: b.c, i }; K = far(E.i, i, S.up); mainAm = -1; ctrAm = -1; corrI = i;
                    return;
                }
                if (cl > FLOOR && ctrAm < 0 && d * (b.c - (K.p + d * 0.25 * cl)) > 0) ctrAm = i;
            }
        };
        for (let i = 0; i < n; i++) {
            step(i);
        }
        if (!S) return null;
        const fall = S.up, d = fall ? -1 : 1, leg = Math.abs(S.p - E.p), ok = leg > FLOOR, last = n - 1;
        const cl = K ? Math.abs(K.p - E.p) : 0, cok = cl > FLOOR;
        if (trace) { if (ok) trace.push({ ai: S.i, ap: S.p, bi: E.i, bp: E.p, end: last, hit: false, live: true }); if (cok) trace.push({ ai: E.i, ap: E.p, bi: K.i, bp: K.p, end: last, hit: false, live: true }); }
        const failed = !!(ev && ev.failI >= 0), riding = !!(ev && ev.ok && !failed && ev.turn === S);
        // amber: the later of the two. main = possible turn at E; ctr = possible turn at K.
        const amI = Math.max(mainAm, ctrAm), amMain = amI >= 0 && mainAm >= ctrAm;
        const am = amI < 0 ? null : amMain
            ? { low: fall, p: E.p, t: bars[amI].t, p25: E.p - d * 0.25 * leg, p50: E.p - d * 0.5 * leg, sp: leg / spread, take: riding }
            : { low: !fall, p: K.p, t: bars[amI].t, p25: K.p + d * 0.25 * cl, p50: K.p + d * 0.5 * cl, sp: cl / spread, take: false };
        let state = ok ? 'run' : 'small';
        if (ev && !failed && ev.ok && last - ev.i < FRESH) state = 'entry';
        else if (am) state = 'amber';
        else if (ev && !failed && last - ev.i < FRESH) state = 'notrade';
        else if (failed && last - ev.failI < FRESH) state = 'failed';
        const refT = state === 'amber' ? am.t : state === 'failed' ? bars[ev.failI].t : state === 'entry' || state === 'notrade' ? bars[ev.i].t : bars[S.i].t;
        return {
            sym, state, key: `${state}|${refT}`, fall, ok, leg, legSp: leg / spread, floor: FLOOR,
            turnP: S.p, turnT: bars[S.i].t, tag: S.tag, extP: E.p, extT: bars[E.i].t, prevP: P0 ? P0.p : null, prevT: P0 ? bars[P0.i].t : 0,
            p25: E.p - d * 0.25 * leg, p50: E.p - d * 0.5 * leg, back: leg > 0 ? (-d * (C[last] - E.p)) / leg : 0,
            ctr: cok ? { p: K.p, t: bars[K.i].t, sp: cl / spread, p25: K.p + d * 0.25 * cl, p50: K.p + d * 0.5 * cl } : null,
            am, riding, corrT: corrI >= 0 ? bars[corrI].t : 0,
            ev: ev ? { t: bars[ev.i].t, side: ev.side, price: ev.price, line: ev.line, ok: ev.ok, macd: ev.macd, tag: ev.tag, turnP: ev.turn.p, failed, failT: failed ? bars[ev.failI].t : 0 } : null,
            broke: broke ? { p: broke.p, t: bars[broke.i].t, tag: broke.tag } : null,
            price: C[last], macdNow: main[last], macdShrink: Math.abs(main[last]) < Math.abs(main[last - 1]),
        };
    }

    /** Closed 1-minute candles from closed 30 s candles (a minute counts once its second half has closed). */
    function to1m(b30) {
        const out = [];
        for (const b of b30) {
            const t = b.t - (b.t % 60), last = out[out.length - 1];
            if (last && last.t === t) { last.c = b.c; if (b.h > last.h) last.h = b.h; if (b.l < last.l) last.l = b.l; last.full = b.t % 60 === 30; }
            else out.push({ t, c: b.c, h: b.h, l: b.l, full: b.t % 60 === 30 });
        }
        if (out.length && !out[out.length - 1].full) out.pop();
        return out;
    }

    /** The live reading of one market, his rule of 14 Dec (V25 (1s) walk-through), on closed 30 s candles:
     *   - SWING: from the last turn to the lowest / highest wick since. It counts once it is bigger than MULT x the spread.
     *   - 25% LINE: a quarter of the swing back from its far end, recalculated on every new low / high.
     *   - ENTRY: a 30 s candle closes back past the 25% line AND the MACD agrees: the MACD bar (EMA12 − EMA26) is already
     *     moving the trade's way (shrinking after the move against it, or growing on the trade's side). Not yet = AMBER, wait.
     *   - That entry makes the far end the new "last turn"; the next swing is measured from it. So the same rule on the new
     *     swing is the opposite trade: it ends this one.
     *   - STOP: the swing's low (buy) / high (sell). TARGET: 1.7 x the stop distance from the entry close. */
    const MULT = 20, RR = 1.7;
    function readLive(sym, b30, spread, mult) {
        const n = b30.length;
        if (n < 120 || !(spread > 0)) return null;
        const FLOOR = (mult || MULT) * spread, C = b30.map((b) => b.c), main = macdMain(C), last = n - 1, hist = new Float64Array(n);
        for (let i = 0, sum = 0; i < n; i++) { sum += main[i]; if (i >= 9) sum -= main[i - 9]; hist[i] = main[i] - sum / Math.min(i + 1, 9); }
        let hi = 0, lo = 0;
        for (let i = 0; i < 60; i++) { if (b30[i].h > b30[hi].h) hi = i; if (b30[i].l < b30[lo].l) lo = i; }
        if (hi === lo) return null;
        let S = hi < lo ? { p: b30[hi].h, i: hi, up: true } : { p: b30[lo].l, i: lo, up: false };
        let E = hi < lo ? { p: b30[lo].l, i: lo } : { p: b30[hi].h, i: hi }, amberI = -1, T = null;
        const legs = [], back = [];                             // back: the turns before the last one, newest last
        for (let i = Math.max(hi, lo) + 1; i < n; i++) {
            const b = b30[i], fall = S.up, d = fall ? 1 : -1;
            if (T && !T.done) {
                if (T.side > 0 ? b.l <= T.stop : b.h >= T.stop) { T.done = 'stop'; T.doneI = i; }
                else if (T.side > 0 ? b.h >= T.tp : b.l <= T.tp) { T.done = 'target'; T.doneI = i; }
            }
            if (fall ? b.l < E.p : b.h > E.p) { E = { p: fall ? b.l : b.h, i }; amberI = -1; continue; }
            if (fall ? b.h > S.p : b.l < S.p) {                 // price went back through the last turn itself: that turn is broken,
                const P = back.pop();                           // the swing goes back to the turn before it, if that one still stands
                S = P && (fall ? P.p <= E.p : P.p >= E.p) ? P : { p: E.p, i: E.i, up: !S.up };
                if (S !== P) back.length = 0;
                E = { p: fall ? b.h : b.l, i }; amberI = -1; continue;
            }
            const leg = Math.abs(S.p - E.p), p25 = E.p + d * 0.25 * leg;
            if (!(leg > FLOOR && d * (C[i] - p25) > 0)) { amberI = -1; continue; }
            if (d * (main[i] - main[i - 1]) <= 0) { if (amberI < 0) amberI = i; continue; }   // past the 25% but the MACD does not agree yet
            if (T && !T.done) { T.done = 'flip'; T.doneI = i; }
            legs.push({ ai: S.i, ap: S.p, bi: E.i, bp: E.p, end: i });
            T = { side: d, i, price: C[i], stop: E.p, tp: C[i] + d * RR * Math.abs(C[i] - E.p), turnP: E.p, turnI: E.i, line: p25, done: null, doneI: -1 };
            let k = i; for (let j = E.i + 1; j <= i; j++) if (fall ? b30[j].h > b30[k].h : b30[j].l < b30[k].l) k = j;
            back.push(S); if (back.length > 12) back.shift();
            S = { p: E.p, i: E.i, up: !S.up }; E = { p: fall ? b30[k].h : b30[k].l, i: k }; amberI = -1;
        }
        // BREAKS OF STRUCTURE: the smaller turns (half the swing size) give the levels; a 30 s close past the last small low /
        // high is a break. Each level breaks once.
        const TH = FLOOR / 2, brk = [];
        { let dir = 1, c = { p: b30[0].h, i: 0 }, lastH = null, lastL = null;
            for (let i = 1; i < n; i++) {
                const b = b30[i];
                if (dir > 0) { if (b.h > c.p) c = { p: b.h, i }; else if (c.p - b.l >= TH) { lastH = { p: c.p, i: c.i }; dir = -1; c = { p: b.l, i }; } }
                else if (b.l < c.p) c = { p: b.l, i }; else if (b.h - c.p >= TH) { lastL = { p: c.p, i: c.i }; dir = 1; c = { p: b.h, i }; }
                if (lastL && !lastL.x && C[i] < lastL.p) { lastL.x = true; brk.push({ pt: b30[lastL.i].t, p: lastL.p, t: b.t, up: false }); }
                if (lastH && !lastH.x && C[i] > lastH.p) { lastH.x = true; brk.push({ pt: b30[lastH.i].t, p: lastH.p, t: b.t, up: true }); }
            } }
        const fall = S.up, d = fall ? 1 : -1, leg = Math.abs(S.p - E.p), ok = leg > FLOOR, p25 = E.p + d * 0.25 * leg, p50 = E.p + d * 0.5 * leg;
        const fresh = (i) => i >= 0 && last - i < FRESH;
        let state = ok ? 'run' : 'small', refI = S.i;
        if (T && !T.done) { state = fresh(T.i) ? 'entry' : 'ride'; refI = T.i; }
        else if (T && (T.done === 'target' || T.done === 'stop') && fresh(T.doneI)) { state = T.done === 'target' ? 'target' : 'failed'; refI = T.doneI; }
        if (amberI >= 0 && state !== 'entry') { state = 'amber'; refI = amberI; }
        const t = (i) => b30[i].t;
        return {
            sym, state, key: `${state}|${t(refI)}`, fall, ok, leg, legSp: leg / spread, floor: FLOOR, rr: RR,
            turnP: S.p, turnT: t(S.i), extP: E.p, extT: t(E.i), p25, p50, brk: brk.slice(-400), back: leg > 0 ? (d * (C[last] - E.p)) / leg : 0, amberT: amberI >= 0 ? t(amberI) : 0,
            tr: T ? { side: T.side, t: t(T.i), price: T.price, stop: T.stop, tp: T.tp, turnP: T.turnP, turnT: t(T.turnI), line: T.line, done: T.done, doneT: T.doneI >= 0 ? t(T.doneI) : 0, alive: !T.done } : null,
            legs: legs.map((g) => ({ at: t(g.ai), ap: g.ap, bt: t(g.bi), bp: g.bp, et: t(g.end) })),
            price: C[last], macdUp: hist[last] > 0, macdNow: main[last], macdShrink: Math.abs(main[last]) < Math.abs(main[last - 1]),
        };
    }

    /** opts: { store, isOff(sym), onAlert(ev), onChange() }. ev.type: 'amber' | 'entry' | 'notrade' | 'out' | 'failed'. Nothing rings. */
    function create(opts) {
        const D = window.DerivAPI, isOff = opts.isOff || (() => false), onAlert = opts.onAlert || (() => {}), onChange = opts.onChange || (() => {});
        const M = new Map(LIST.map(([sym, name, dp]) => [sym, { sym, name, dp, spread: SPREAD[sym], bars: [], ready: false, sig: null, was: null, lastT: 0, stop: null }]));
        let sock = null, gen = 0, clockOff = 0, note = '', retry = 0, mult = +opts.mult > 0 ? +opts.mult : MULT;
        const nowS = () => Date.now() / 1000 + clockOff;

        function evaluate(m, live) {
            const s = readLive(m.sym, m.bars.slice(0, -1), m.spread, mult), was = m.was;
            m.sig = s;
            if (!s) return;
            if (live && !isOff(m.sym) && was) {
                if (s.key !== was.key && (s.state === 'amber' || s.state === 'entry' || s.state === 'target' || s.state === 'failed')) onAlert({ type: s.state, m, s });
            }
            m.was = { key: s.key, state: s.state };
        }
        async function history(m, g) {
            let end = Math.floor(nowS()), T = [], Pz = [];
            const from = end - WARM;
            for (let k = 0; k < 8; k++) {
                const h = (await sock.send({ ticks_history: m.sym, style: 'ticks', start: end - 2 * PAGE * tickSec(m.sym), end: String(end), count: PAGE })).history || {};
                if (g !== gen) return null;
                const t = h.times || [], p = h.prices || [];
                if (!t.length) break;
                T = t.concat(T); Pz = p.concat(Pz); end = +t[0] - 1;
                if (+t[0] < from) break;
            }
            const out = [];
            for (let i = 0; i < T.length; i++) { const t = +T[i], p = +Pz[i]; if (Number.isFinite(t) && Number.isFinite(p)) addTick(out, t, p); }
            out.shift();
            return { bars: out, lastT: T.length ? +T[T.length - 1] : 0 };
        }
        function onTick(m, t, p) {
            if (!Number.isFinite(t) || !Number.isFinite(p) || t <= m.lastT) return;
            m.lastT = t; clockOff = t - Date.now() / 1000;
            const n = addTick(m.bars, t, p);
            if (n > 0) { const keep = m.deep ? DEEPKEEP : KEEP; if (m.bars.length > keep) m.bars.splice(0, m.bars.length - keep); evaluate(m, true); }
            onChange();
        }
        async function loadAll(g) {
            for (const m of M.values()) {
                if (g !== gen || !sock || !sock.isOpen) return;
                const buf = [];
                try {
                    m.stop = sock.subscribe({ ticks: m.sym }, (msg) => {
                        if (g !== gen || !msg || !msg.tick) return;
                        const t = +msg.tick.epoch, p = +msg.tick.quote;
                        if (m.ready) onTick(m, t, p); else buf.push([t, p]);
                    });
                    const h = await history(m, g);
                    if (!h || g !== gen) return;
                    m.bars = h.bars; m.lastT = h.lastT;
                    for (const [t, p] of buf) if (t > m.lastT) { m.lastT = t; addTick(m.bars, t, p); }
                    m.was = null; evaluate(m, false); m.ready = true;
                    note = '';
                } catch (e) { note = `${m.name}: could not load (${e && e.message ? e.message : 'no answer'})`; }
                onChange();
            }
        }
        async function connect() {
            const g = ++gen;
            for (const m of M.values()) { m.ready = false; m.stop = null; m.deep = false; m.deeping = false; }
            try { sock = await D.connectPublic(); } catch { setTimeout(() => { if (g === gen) connect(); }, Math.min(15000, 2000 * ++retry)); return; }
            if (g !== gen) return;
            retry = 0;
            sock.onClose = () => { if (g === gen) setTimeout(connect, 2000); };
            loadAll(g);
        }
        /** The 12 hours behind one market (the one on the chart), fetched once, so its past swings and breaks can be drawn. */
        async function deepen(sym) {
            const m = M.get(sym), g = gen;
            if (!m || !m.ready || m.deep || m.deeping || !sock || !sock.isOpen || !m.bars.length) return;
            m.deeping = true;
            try {
                const first = m.bars[0].t, from = first - DEEP;
                let end = first - 1, T = [], Pz = [];
                for (let k = 0; k < 30 && end > from; k++) {
                    const h = (await sock.send({ ticks_history: m.sym, style: 'ticks', start: Math.max(from, end - 2 * PAGE * tickSec(m.sym)), end: String(end), count: PAGE })).history || {};
                    if (g !== gen) return;
                    const t = h.times || [], p = h.prices || [];
                    if (!t.length) break;
                    T = t.concat(T); Pz = p.concat(Pz); end = +t[0] - 1;
                }
                const old = [];
                for (let i = 0; i < T.length; i++) { const t = +T[i], p = +Pz[i]; if (Number.isFinite(t) && Number.isFinite(p) && t < first) addTick(old, t, p); }
                old.shift();
                if (g !== gen || !m.bars.length || m.bars[0].t !== first) return;
                while (old.length && old[old.length - 1].t >= first) old.pop();
                m.bars = old.concat(m.bars).slice(-DEEPKEEP); m.deep = true;
                m.was = null; evaluate(m, false); onChange();
            } catch { /* try again on the next draw */ } finally { m.deeping = false; }
        }
        const rank = { entry: 0, amber: 1, ride: 2, target: 3, failed: 4, run: 6, small: 7 };
        return {
            LIST, M, G, TEN, RR, nowS, deepen,
            get mult() { return mult; },
            /** The smallest swing that counts, in spreads. Every market is read again at once, quietly. */
            setMult(v) { mult = +v > 0 ? +v : MULT; for (const m of M.values()) if (m.ready) { m.was = null; evaluate(m, false); } onChange(); },
            get note() { return note; },
            start() { if (D && D.connectPublic) connect(); else note = 'deriv-api.js did not load.'; },
            watched: () => [...M.values()].filter((m) => !isOff(m.sym)),
            loaded() { return this.watched().every((m) => m.ready); },
            loadedN() { return this.watched().filter((m) => m.ready).length; },
            /** Entries first, then amber, then no-trade turns, then the rest by how far price has come back. */
            rows() {
                return this.watched().slice().sort((a, b) => {
                    const ra = a.sig ? rank[a.sig.state] : 8, rb = b.sig ? rank[b.sig.state] : 8;
                    return ra - rb || ((b.sig && b.sig.back) || 0) - ((a.sig && a.sig.back) || 0);
                });
            },
        };
    }
    window.NightMarks = { create, readSwing, readLive, to1m, addTick, SPREAD };
})();
