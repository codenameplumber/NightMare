// NightMare detection engine: Michael's hourly checks, one market at a time.
// The same file runs in Node (the detector, now on this PC and later on the VPS) and in a browser (window.NightEngine).
// It never trades. Given the 1-minute candles up to a moment, it says what the checks show at that moment, and when a
// setup reaches READY (the high has formed and the first low is set) or ENTRY (a 1m candle broke the first low).
//
// SELL (a BUY is the mirror: low for high, green for red, under for over):
//   1 Open    the hour opened under the previous 1h candle's 50% (its high and low, halved)
//   2 MACD    over 0 and collapsing when the high shows: the bar is shorter than the bar `macdBack` bars before it
//   3 Bodies  this hour's red 5m candle bodies add up to more than the green ones (bodies only, never wicks)
//   4 High    from the candle that made the hour's high: `red1m` red 1m candles in a row, or `red5m` red 5m candles in a row
//   5 Entry   the first low = the lowest point after the high, up to the first candle that does not go lower;
//             ENTRY when a later 1m candle closes under it ('close') or trades under it ('wick')
//   Stop = the hour's high (+ stopPad points); target = rr x the stop distance.
// Checks 1-3 can each be switched off in the settings; 4 and 5 are what make a setup.
(function (root, make) {
    if (typeof module === 'object' && module.exports) module.exports = make();
    else root.NightEngine = make();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';
    const M1 = 60, M5 = 300, H1 = 3600;
    const TFS = [60, 300, 900, 1800, 3600];
    const TF_NAME = { 60: '1m', 300: '5m', 900: '15m', 1800: '30m', 3600: '1h' };

    /** The open numbers, with the values they start on. Michael changes them in the Terminal's Setups > Settings. */
    const DEFAULTS = Object.freeze({
        checkOpen: true,    // check 1 must pass
        checkMacd: true,    // check 2 must pass
        checkDom: true,     // check 3 must pass
        macdTf: 60,         // the MACD's timeframe, in seconds
        macdBack: 3,        // collapsing = shorter than the bar this many bars before
        macdZero: true,     // a sell needs the MACD over 0, a buy under 0
        domRatio: 1,        // red bodies must be more than green x this (1 = just more)
        red1m: 3,           // red 1m candles in a row from the high
        red5m: 2,           // or red 5m candles in a row from the high
        nearHigh: 1,        // the run may start on the candle that made the high or up to this many candles after it
        breakBy: 'close',   // 'close': a 1m candle closes past the first low; 'wick': any trade past it
        stopPad: 0,         // points beyond the hour's high (low for a buy) for the stop
        rr: 2,              // the target in R
        perHour: 2,         // the most ENTRY alerts per market per hour
        alertReady: true,   // also alert when the setup is ready (before the break)
        tgReady: true,      // send READY alerts to Telegram
        tgEntry: true,      // send ENTRY alerts to Telegram
        watch: null,        // null = all markets, or a list of symbols
    });

    function clean(s) {
        s = s && typeof s === 'object' ? s : {};
        const d = DEFAULTS, o = {};
        const num = (k, a, b, int) => { let v = Number(s[k]); if (s[k] === '' || s[k] == null || !Number.isFinite(v)) v = d[k]; v = Math.min(b, Math.max(a, v)); o[k] = int ? Math.round(v) : v; };
        for (const k of ['checkOpen', 'checkMacd', 'checkDom', 'macdZero', 'alertReady', 'tgReady', 'tgEntry']) o[k] = typeof s[k] === 'boolean' ? s[k] : d[k];
        o.macdTf = TFS.includes(Number(s.macdTf)) ? Number(s.macdTf) : d.macdTf;
        num('macdBack', 1, 30, true); num('domRatio', 0.1, 10); num('red1m', 1, 15, true); num('red5m', 1, 8, true); num('nearHigh', 0, 10, true);
        o.breakBy = s.breakBy === 'wick' ? 'wick' : 'close';
        num('stopPad', 0, 1e9); num('rr', 0.1, 20); num('perHour', 1, 20, true);
        o.watch = Array.isArray(s.watch) ? s.watch.filter((x) => typeof x === 'string').slice(0, 50) : null;
        return o;
    }

    /** MACD main (EMA 12 - EMA 26 of the closes), as MT5 and the Terminal draw it. Each value uses only the bars before it. */
    function macdMain(bars) {
        const out = new Array(bars.length);
        let ef = NaN, es = NaN;
        for (let i = 0; i < bars.length; i++) {
            const c = bars[i].c;
            ef = Number.isNaN(ef) ? c : ef + (2 / 13) * (c - ef);
            es = Number.isNaN(es) ? c : es + (2 / 27) * (c - es);
            out[i] = ef - es;
        }
        return out;
    }

    /** 1m candles -> candles of g seconds, using the 1m candles that closed by tEnd. done = the whole period has passed. */
    function aggregate(src, g, tEnd) {
        const out = [];
        for (const b of src) {
            if (b.t + M1 > tEnd) break;
            const k = b.t - (b.t % g), last = out[out.length - 1];
            if (last && last.t === k) { if (b.h > last.h) last.h = b.h; if (b.l < last.l) last.l = b.l; last.c = b.c; }
            else out.push({ t: k, o: b.o, h: b.h, l: b.l, c: b.c });
        }
        for (const x of out) x.done = x.t + g <= tEnd;
        return out;
    }

    const good = (b) => b && [b.t, b.o, b.h, b.l, b.c].every(Number.isFinite);

    /** One market: its closed 1m candles (oldest first) and older candles of bigger timeframes for the MACD and the 1h. */
    class Market {
        constructor(sym) { this.sym = sym; this.m1 = []; this.seed = {}; }

        /** Closed candles of timeframe g from the feed's history, for the time before the 1m candles start. */
        setSeed(g, bars) { this.seed[g] = (bars || []).filter(good).map(({ t, o, h, l, c }) => ({ t, o, h, l, c })).sort((a, b) => a.t - b.t); }

        /** A closed 1m candle, in time order. Returns false if it is not newer than the last one. */
        push(b) {
            const last = this.m1[this.m1.length - 1];
            if (!good(b) || (last && b.t <= last.t)) return false;
            this.m1.push({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c });
            if (this.m1.length > 3000) this.fold(2000);
            return true;
        }

        /** Keep the newest `keep` 1m candles; what falls off is kept as bigger-timeframe candles. */
        fold(keep) {
            const cut = this.m1[this.m1.length - keep].t, tEnd = this.end();
            for (const g of Object.keys(this.seed).map(Number)) {
                const first = Math.ceil(cut / g) * g;
                this.seed[g] = this.bars(g, tEnd).filter((b) => b.t < first).slice(-600).map(({ t, o, h, l, c }) => ({ t, o, h, l, c }));
            }
            this.m1 = this.m1.slice(-keep);
        }

        end() { const l = this.m1[this.m1.length - 1]; return l ? l.t + M1 : 0; }

        /** Candles of g seconds as they stood at tEnd (the last one may still be forming). */
        bars(g, tEnd = this.end()) {
            if (g === M1) return tEnd >= this.end() ? this.m1 : this.m1.filter((b) => b.t + M1 <= tEnd);
            const first = this.m1.length ? Math.ceil(this.m1[0].t / g) * g : Infinity;
            const seed = (this.seed[g] || []).filter((b) => b.t < first && b.t + g <= tEnd);
            let i0 = 0;
            while (i0 < this.m1.length && this.m1[i0].t < first) i0++;
            return seed.concat(aggregate(this.m1.slice(i0), g, tEnd));
        }

        macdAt(S, t) {
            const bs = this.bars(S.macdTf, t);
            if (bs.length < S.macdBack + 30) return null;
            const m = macdMain(bs), k = m.length - 1;
            return { tf: S.macdTf, now: m[k], before: m[k - S.macdBack], at: t };
        }

        /**
         * The checks at the newest closed 1m candle. Returns the hour's numbers, both sides (sell and buy), and the
         * events that happen on this very candle: { type: 'ready' | 'entry', ... }.
         */
        evaluate(settings) {
            const S = clean(settings);
            const m1 = this.m1, n = m1.length;
            if (n < 40) return null;
            const last = m1[n - 1], te = last.t + M1, hs = last.t - (last.t % H1);
            let a = n - 1;
            while (a > 0 && m1[a - 1].t >= hs) a--;
            const hour = m1.slice(a);
            if (!hour.length || hour[0].t < hs) return null;
            const h1 = this.bars(H1, te);
            let prev = null;
            for (let i = h1.length - 1; i >= 0; i--) if (h1[i].t === hs - H1) { prev = h1[i]; break; } else if (h1[i].t < hs - H1) break;
            const mid = prev ? (prev.h + prev.l) / 2 : NaN, open = hour[0].o;
            const b5 = aggregate(hour, M5, te);
            let red = 0, green = 0;
            for (const b of b5) { const d = b.c - b.o; if (d < 0) red -= d; else green += d; }
            const macNow = this.macdAt(S, te);
            const need = { open: S.checkOpen, macd: S.checkMacd, dom: S.checkDom };
            const out = {
                sym: this.sym, t: te, hour: hs, price: last.c, open, mid, prevH: prev ? prev.h : null, prevL: prev ? prev.l : null,
                red, green, macd: macNow, need, settings: S, events: [],
            };

            for (const dir of [-1, 1]) {
                const sell = dir < 0;
                const far = sell ? (b) => b.h : (b) => -b.l;
                let ih = 0;
                for (let i = 1; i < hour.length; i++) if (far(hour[i]) >= far(hour[ih])) ih = i;    // the last candle to touch it
                const X = sell ? hour[ih].h : hour[ih].l, tX = hour[ih].t;
                const against = (b) => (sell ? b.c < b.o : b.c > b.o);

                // 4: the run of candles against, from the high
                let conf = -1, run = null;
                for (let k0 = ih; k0 <= ih + S.nearHigh && k0 + S.red1m <= hour.length; k0++) {
                    let ok = true;
                    for (let j = k0; j < k0 + S.red1m; j++) if (!against(hour[j])) { ok = false; break; }
                    if (ok) { conf = k0 + S.red1m - 1; run = { tf: '1m', n: S.red1m }; break; }
                }
                const i5 = b5.findIndex((b) => b.t <= tX && tX < b.t + M5);
                for (let k0 = i5; i5 >= 0 && k0 <= i5 + S.nearHigh && k0 + S.red5m <= b5.length; k0++) {
                    let ok = true;
                    for (let j = k0; j < k0 + S.red5m; j++) if (!b5[j].done || !against(b5[j])) { ok = false; break; }
                    if (!ok) continue;
                    const endT = b5[k0 + S.red5m - 1].t + M5;
                    let ci = -1;
                    for (let i = hour.length - 1; i >= 0; i--) if (hour[i].t < endT) { ci = i; break; }
                    if (ci >= 0 && (conf < 0 || ci < conf)) { conf = ci; run = { tf: '5m', n: S.red5m }; }
                    break;
                }

                // 2: the MACD when the high showed (before that: the MACD now, for the screen)
                const mac = conf >= 0 ? this.macdAt(S, hour[conf].t + M1) : macNow;
                const macdOk = !!mac && (!S.macdZero || (sell ? mac.now > 0 : mac.now < 0)) && (sell ? mac.now < mac.before : mac.now > mac.before);
                const openOk = Number.isFinite(mid) && (sell ? open < mid : open > mid);
                const domOk = sell ? red > 0 && red > green * S.domRatio : green > 0 && green > red * S.domRatio;

                const side = {
                    dir, stage: conf >= 0 ? 'high' : 'none', high: { t: tX, price: X }, run, conf: conf >= 0 ? hour[conf].t + M1 : null,
                    low: null, brk: null, trade: null, macd: mac, checks: { open: openOk, macd: macdOk, dom: domOk },
                };
                side.ok = (!need.open || openOk) && (!need.macd || macdOk) && (!need.dom || domOk);

                // 5: the first low, then the break of it
                let setIdx = -1;
                if (conf >= 0) {
                    const further = (x, y) => (sell ? x.l < y.l : x.h > y.h);
                    let j = conf;
                    while (j + 1 < hour.length && further(hour[j + 1], hour[j])) j++;
                    if (j + 1 < hour.length) {
                        let il = ih;
                        for (let i = ih; i <= j; i++) if (sell ? hour[i].l < hour[il].l : hour[i].h > hour[il].h) il = i;
                        const lv = sell ? hour[il].l : hour[il].h;
                        side.low = { t: hour[il].t, price: lv, set: hour[j + 1].t + M1 };
                        side.stage = 'ready'; setIdx = j + 1;
                        for (let b = j + 2; b < hour.length; b++) {
                            const x = hour[b], past = S.breakBy === 'wick' ? (sell ? x.l < lv : x.h > lv) : (sell ? x.c < lv : x.c > lv);
                            if (past) { side.brk = { t: x.t, close: x.c, i: b }; side.stage = 'entry'; break; }
                        }
                        const entry = side.brk && S.breakBy === 'close' ? side.brk.close : lv;
                        const stop = sell ? X + S.stopPad : X - S.stopPad, risk = Math.abs(stop - entry);
                        side.trade = { entry, stop, target: sell ? entry - S.rr * risk : entry + S.rr * risk, risk, rr: S.rr };
                    }
                }
                out[sell ? 'sell' : 'buy'] = side;

                const lastI = hour.length - 1, ev = (type) => ({
                    id: `${this.sym}|${sell ? 'sell' : 'buy'}|${tX}|${type}`, type, sym: this.sym, dir, hour: hs, t: te,
                    high: side.high, low: side.low, run, trade: side.trade, open, mid, macd: mac, red, green,
                    checks: side.checks, need, ok: side.ok, macdZero: S.macdZero, breakBy: S.breakBy,
                });
                if (setIdx === lastI && S.alertReady) out.events.push(ev('ready'));
                if (side.brk && side.brk.i === lastI) out.events.push(ev('entry'));
            }
            // the side to show first: the one the hour's open points to, else the one further along
            const rank = { none: 0, high: 1, ready: 2, entry: 3 };
            out.focus = Number.isFinite(mid) && open !== mid ? (open < mid ? 'sell' : 'buy')
                : rank[out.buy.stage] > rank[out.sell.stage] ? 'buy' : 'sell';
            return out;
        }
    }

    // ------------------------------------------------------------ the words (Telegram, the Terminal)
    const sgn = (v) => (Number.isFinite(v) ? `${v >= 0 ? '+' : '−'}${Math.abs(v) < 1 ? Math.abs(v).toFixed(3) : Math.abs(v).toFixed(2)}` : '—');
    const hhmm = (t) => new Date(t * 1000).toISOString().slice(11, 16);

    /** The check lines for an event or a side: [{ key, ok, need, text }]. ctx: { open, mid, red, green, dp, macdZero } */
    function checkLines(x, ctx) {
        const sell = x.dir < 0, f = (v) => (Number.isFinite(v) ? v.toFixed(ctx.dp) : '—'), m = x.macd;
        const own = sell ? ctx.red : ctx.green, other = sell ? ctx.green : ctx.red;
        return [
            { key: 'open', ok: x.checks.open, need: ctx.need.open,
                text: Number.isFinite(ctx.mid) ? `Opened ${sell ? 'under' : 'over'} the last hour's 50% (open ${f(ctx.open)}, 50% ${f(ctx.mid)})` : `Opened ${sell ? 'under' : 'over'} the last hour's 50% (no last hour yet)` },
            { key: 'macd', ok: x.checks.macd, need: ctx.need.macd,
                text: m ? `MACD ${TF_NAME[m.tf]} ${ctx.macdZero ? `${sell ? 'over' : 'under'} 0 and ` : ''}collapsing${x.run ? ` at the ${sell ? 'high' : 'low'}` : ''} (${sgn(m.now)}, was ${sgn(m.before)})` : 'MACD: not enough candles yet' },
            { key: 'dom', ok: x.checks.dom, need: ctx.need.dom,
                text: `${sell ? 'Red' : 'Green'} 5m bodies beat ${sell ? 'green' : 'red'} (${f(own)} vs ${f(other)})` },
            { key: 'high', ok: !!x.run, need: true,
                text: x.run ? `${x.run.n} ${sell ? 'red' : 'green'} ${x.run.tf} candles in a row from the ${sell ? 'high' : 'low'} ${f(x.high.price)}`
                    : `Waiting: ${ctx.red1m} ${sell ? 'red' : 'green'} 1m or ${ctx.red5m} ${sell ? 'red' : 'green'} 5m in a row from the ${sell ? 'high' : 'low'} ${f(x.high.price)}` },
        ];
    }

    /** An alert in plain words. ev: an event from evaluate(); name: the market's short name; dp: its decimals. */
    function words(ev, name, dp) {
        const sell = ev.dir < 0, f = (v) => (Number.isFinite(v) ? v.toFixed(dp) : '—'), side = sell ? 'SELL' : 'BUY';
        const L = sell ? 'low' : 'high', tr = ev.trade;
        const title = ev.type === 'entry' ? `${sell ? '🔻' : '🟢'} ${side} · ${name} · ${hhmm(ev.t)} UTC` : `👀 ${side} getting ready · ${name} · ${hhmm(ev.t)} UTC`;
        const lines = ev.type === 'entry'
            ? [`Broke the first ${L} ${f(ev.low.price)}${ev.breakBy === 'close' ? ` (1m closed ${f(tr.entry)})` : ''}`,
                `Stop ${f(tr.stop)} · ${f(tr.risk)} points`, `Target 1:${tr.rr} ${f(tr.target)}`]
            : [`The ${sell ? 'high' : 'low'} ${f(ev.high.price)} has formed`,
                `First ${L} ${f(ev.low.price)}: alert when a 1m candle ${ev.breakBy === 'close' ? 'closes' : 'trades'} ${sell ? 'under' : 'over'} it`];
        const marks = checkLines(ev, { open: ev.open, mid: ev.mid, red: ev.red, green: ev.green, dp, need: ev.need, macdZero: ev.macdZero, red1m: 0, red5m: 0 })
            .map((c) => `${c.ok ? '✅' : c.need ? '❌' : '➖'} ${c.text}`);
        return { title, lines, marks, text: [title, ...lines, '', ...marks].join('\n') };
    }

    return { DEFAULTS, TFS, TF_NAME, clean, macdMain, aggregate, Market, checkLines, words };
});
