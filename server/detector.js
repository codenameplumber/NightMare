// NightMare detector: runs Michael's hourly checks (engine.js) on the Volatility indices every minute, and alerts:
//   - the Terminal (it asks here every few seconds: it rings, pops up a notification, marks the chart)
//   - Telegram, so an alert reaches the phone when the app is closed (the bot from the Scanner: Scanner/telegram.json)
//   - a log: data/alerts.jsonl, one alert per line
// It never trades. Run it with start-detector.bat and leave the window open (START.bat starts it with everything else).
// Settings are changed from the Terminal (Setups > Settings) and kept in settings.json next to this file.
// Only this computer can talk to it (127.0.0.1), and only the Terminal pages on this computer may change it.
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const E = require('./engine.js');

const BUILD = '1.4.0';
const PORT = Number(process.env.NM_PORT) || 8141;
const DIR = __dirname;
const DATA = path.join(DIR, 'data');
const LOG = path.join(DATA, 'alerts.jsonl');
const SETTINGS = path.join(DIR, 'settings.json');
const TG_FILE = process.env.NM_TG_FILE || path.join(DIR, '..', '..', 'Scanner', 'telegram.json');
const PUBLIC_WS = 'wss://api.derivws.com/trading/v1/options/ws/public';
const PAGE_PORTS = [8137, 8138, 8140];
const ORIGINS = new Set(PAGE_PORTS.flatMap((p) => [`http://localhost:${p}`, `http://127.0.0.1:${p}`]));
const HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`]);
const MARKETS = [
    { sym: '1HZ10V', name: 'V10 (1s)', dp: 2 }, { sym: 'R_10', name: 'V10', dp: 3 },
    { sym: '1HZ25V', name: 'V25 (1s)', dp: 2 }, { sym: 'R_25', name: 'V25', dp: 3 },
    { sym: '1HZ50V', name: 'V50 (1s)', dp: 2 }, { sym: 'R_50', name: 'V50', dp: 4 },
    { sym: '1HZ75V', name: 'V75 (1s)', dp: 2 }, { sym: 'R_75', name: 'V75', dp: 4 },
    { sym: '1HZ100V', name: 'V100 (1s)', dp: 2 }, { sym: 'R_100', name: 'V100', dp: 2 },
];
const MK = new Map(MARKETS.map((m) => [m.sym, m]));
const LIVE_WINDOW = 90;          // an alert for a candle older than this (seconds) was found late: logged, never rung
const now = () => Math.floor(Date.now() / 1000);
const hhmmss = () => new Date().toISOString().slice(11, 19);
const say = (s) => console.log(`${hhmmss()}  ${s}`);

// ---------------------------------------------------------------- settings and the log
let S = E.clean({});
try { S = E.clean(JSON.parse(fs.readFileSync(SETTINGS, 'utf8'))); } catch { /* first run: the starting values */ }
function saveSettings() { fs.writeFileSync(SETTINGS, JSON.stringify(S, null, 2)); }
const watched = (sym) => !S.watch || S.watch.includes(sym);

fs.mkdirSync(DATA, { recursive: true });
let alerts = [], seq = 0;
const known = new Set();
try {
    const lines = fs.readFileSync(LOG, 'utf8').split('\n').filter(Boolean).slice(-3000);
    for (const l of lines) { try { const a = JSON.parse(l); alerts.push(a); known.add(a.id); seq = Math.max(seq, a.seq || 0); } catch { /* a broken line */ } }
} catch { /* no log yet */ }
alerts = alerts.slice(-1500);

// ---------------------------------------------------------------- Telegram (send only; the Scanner's bridge does the buttons)
const TG = { state: 'not checked', sent: 0 };
function tgConf() {
    try {
        const j = JSON.parse(fs.readFileSync(TG_FILE, 'utf8'));
        if (!j.token) { TG.state = 'Telegram is not set up (set it up in the Scanner)'; return null; }
        if (!j.chat) { TG.state = 'Telegram is not paired yet (pair it in the Scanner)'; return null; }
        return { token: j.token, chat: j.chat };
    } catch { TG.state = 'Telegram is not set up (set it up in the Scanner)'; return null; }
}
async function tgSend(text, silent) {
    const c = tgConf();
    if (!c) return false;
    try {
        const r = await fetch(`https://api.telegram.org/bot${c.token}/sendMessage`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ chat_id: c.chat, text: text.slice(0, 4000), disable_notification: !!silent, disable_web_page_preview: true }),
            signal: AbortSignal.timeout(20000),
        });
        const j = await r.json().catch(() => ({}));
        if (!j.ok) { TG.state = `Telegram refused: ${String(j.description || r.status).slice(0, 120)}`; say(TG.state); return false; }
        TG.state = 'ok'; TG.sent++;
        return true;
    } catch {
        TG.state = 'cannot reach Telegram'; say(TG.state);       // never print the error: its URL holds the token
        return false;
    }
}
tgConf() && (TG.state = 'ready');

// ---------------------------------------------------------------- the feed (Deriv's public WebSocket)
class Feed {
    constructor() { this.ws = null; this.id = 1; this.wait = new Map(); this.subs = new Map(); this.onClose = () => {}; this.last = 0; }
    open() {
        return new Promise((resolve, reject) => {
            let done = false;
            const ws = new WebSocket(PUBLIC_WS);
            this.ws = ws;
            ws.onopen = () => { done = true; this.ping = setInterval(() => { try { ws.send('{"ping":1}'); } catch { /* closing */ } }, 30000); resolve(); };
            ws.onerror = () => { if (!done) { done = true; reject(new Error('cannot reach Deriv')); } };
            ws.onclose = () => {
                clearInterval(this.ping);
                for (const w of this.wait.values()) { clearTimeout(w.timer); w.reject(new Error('closed')); }
                this.wait.clear(); this.subs.clear();
                if (!done) { done = true; reject(new Error('closed')); } else this.onClose();
            };
            ws.onmessage = (e) => {
                let m; try { m = JSON.parse(e.data); } catch { return; }
                this.last = now();
                const sub = this.subs.get(m.req_id);
                if (sub) { sub(m); return; }
                const w = this.wait.get(m.req_id);
                if (!w) return;
                this.wait.delete(m.req_id); clearTimeout(w.timer);
                if (m.error) { const err = new Error(m.error.message || 'Deriv error'); err.code = m.error.code; w.reject(err); } else w.resolve(m);
            };
        });
    }
    get isOpen() { return this.ws && this.ws.readyState === 1; }
    send(req) {
        return new Promise((resolve, reject) => {
            if (!this.isOpen) return reject(new Error('not connected'));
            const id = this.id++;
            const timer = setTimeout(() => { this.wait.delete(id); reject(new Error('timed out')); }, 20000);
            this.wait.set(id, { resolve, reject, timer });
            this.ws.send(JSON.stringify({ ...req, req_id: id }));
        });
    }
    sub(req, fn) {
        const id = this.id++;
        this.subs.set(id, fn);
        this.ws.send(JSON.stringify({ ...req, subscribe: 1, req_id: id }));
    }
    close() { try { this.ws.close(); } catch { /* gone */ } }
}
const toBars = (cs) => (cs || []).map((c) => ({ t: +c.epoch, o: +c.open, h: +c.high, l: +c.low, c: +c.close })).filter((b) => [b.t, b.o, b.h, b.l, b.c].every(Number.isFinite));
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/** A history page, waiting out Deriv's history ration (RateLimit) instead of giving up. */
async function history(req) {
    for (let k = 0; ; k++) {
        try { return toBars((await feed.send({ style: 'candles', ...req })).candles); }
        catch (e) { if (e.code === 'RateLimit' && k < 20) { await pause(4000); continue; } throw e; }
    }
}

// ---------------------------------------------------------------- the markets
let feed = null, conn = 'starting', startedAt = now(), retry = 0;
const live = new Map();          // sym -> { mk: Market, forming, view, chain, ready }

function seedTfs() { return [...new Set([3600, ...(S.macdTf >= 900 ? [S.macdTf] : [])])]; }

async function initMarket(m) {
    const mk = new E.Market(m.sym);
    for (const g of seedTfs()) mk.setSeed(g, await history({ ticks_history: m.sym, granularity: g, count: 300, end: 'latest' }));
    const st = { mk, forming: null, view: null, chain: Promise.resolve(), ready: false };
    live.set(m.sym, st);
    await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`no candles for ${m.name}`)), 30000);
        feed.sub({ ticks_history: m.sym, style: 'candles', granularity: 60, count: 1000, end: 'latest' }, (msg) => {
            if (msg.error) { clearTimeout(timer); reject(new Error(msg.error.message)); return; }
            if (msg.candles) {
                clearTimeout(timer);
                const cs = toBars(msg.candles);
                st.forming = cs.pop() || null;
                replay(m, st, cs);
                st.ready = true;
                resolve();
            } else if (msg.ohlc && st.ready) onOhlc(m, st, msg.ohlc);
        });
    });
}

/** The 1m candles from history, one at a time, as if they came live: alerts found this way are kept as found late. */
function replay(m, st, cs) {
    const warm = 300;
    for (let i = 0; i < cs.length; i++) {
        st.mk.push(cs[i]);
        if (i >= warm && watched(m.sym)) handle(m, st, st.mk.evaluate(S));
    }
    st.view = watched(m.sym) ? st.mk.evaluate(S) : null;
}

function onOhlc(m, st, o) {
    const t = +o.open_time, bar = { t, o: +o.open, h: +o.high, l: +o.low, c: +o.close };
    if (![bar.t, bar.o, bar.h, bar.l, bar.c].every(Number.isFinite)) return;
    if (!st.forming || t === st.forming.t) { st.forming = bar; return; }
    if (t < st.forming.t) return;
    const closed = st.forming;
    st.forming = bar;
    st.chain = st.chain.then(async () => {
        const lastT = st.mk.end() - 60;
        if (lastT > 0 && closed.t > lastT + 60) {          // missed minutes (a slow tick, a hiccup): fetch them first
            try {
                const gap = await history({ ticks_history: m.sym, granularity: 60, start: lastT + 60, end: String(closed.t - 1), count: 1000 });
                for (const b of gap) if (b.t > lastT && b.t < closed.t) step(m, st, b);
            } catch (e) { say(`${m.name}: could not fetch missed minutes (${e.message})`); }
        }
        step(m, st, closed);
    }).catch((e) => say(`${m.name}: ${e.message}`));
}

function step(m, st, bar) {
    if (!st.mk.push(bar)) return;
    if (!watched(m.sym)) { st.view = null; return; }
    const r = st.mk.evaluate(S);
    st.view = r;
    handle(m, st, r);
}

function handle(m, st, r) {
    if (!r) return;
    for (const ev of r.events) {
        if (!ev.ok || known.has(ev.id)) continue;
        const sideName = ev.dir < 0 ? 'sell' : 'buy';
        // the most entries per market per hour: once reached, that side is quiet until the next hour
        const entries = alerts.filter((a) => a.type === 'entry' && a.sym === ev.sym && a.hour === ev.hour && a.dir === ev.dir).length;
        if (entries >= S.perHour) continue;
        const late = ev.t < now() - LIVE_WINDOW;
        const w = E.words(ev, m.name, m.dp);
        const a = { ...ev, seq: ++seq, at: now(), late, name: m.name, dp: m.dp, side: sideName, title: w.title, lines: w.lines, marks: w.marks };
        known.add(a.id); alerts.push(a);
        if (alerts.length > 1500) alerts = alerts.slice(-1200);
        try { fs.appendFileSync(LOG, `${JSON.stringify(a)}\n`); } catch (e) { say(`could not write the log: ${e.message}`); }
        if (late) continue;
        say(`${a.type === 'entry' ? 'ENTRY' : 'READY'}  ${m.name} ${sideName.toUpperCase()}  ${w.lines.join(' · ')}`);
        if ((a.type === 'entry' && S.tgEntry) || (a.type === 'ready' && S.tgReady)) tgSend(w.text, a.type === 'ready');
    }
}

/** Every market's checks again (after the settings change), without alerting. */
function refreshViews() {
    for (const m of MARKETS) { const st = live.get(m.sym); if (st && st.ready) st.view = watched(m.sym) ? st.mk.evaluate(S) : null; }
}

// a gap in the feed (no internet, the PC asleep): when it is back, say so, so a quiet hour never looks like "no setups"
let gapFrom = 0;
function hhmm(t) { return new Date(t * 1000).toISOString().slice(11, 16); }
function feedBack() {
    if (gapFrom && now() - gapFrom > 180) {
        const mins = Math.round((now() - gapFrom) / 60);
        const text = `⚠️ The detector lost the Deriv prices from ${hhmm(gapFrom)} to ${hhmm(now())} UTC (${mins} min). It is checking again now. Setups in that time are in the Terminal's list; they did not ring.`;
        say(text.replace('⚠️ ', ''));
        tgSend(text, false);
    }
    gapFrom = 0;
}

async function connect() {
    conn = 'connecting';
    feed = new Feed();
    feed.onClose = () => {
        conn = 'reconnecting'; say('Deriv feed closed: reconnecting');
        gapFrom = gapFrom || feed.last || now();
        for (const st of live.values()) st.ready = false;
        setTimeout(connect, 3000);
    };
    try { await feed.open(); } catch (e) {
        gapFrom = gapFrom || now();
        conn = 'offline'; say(`cannot reach Deriv (${e.message}); trying again`);
        setTimeout(connect, Math.min(30000, 3000 * ++retry)); return;
    }
    retry = 0; conn = 'loading';
    say('connected to Deriv: loading the markets');
    try {
        for (const m of MARKETS) await initMarket(m);
        conn = 'live';
        const late = alerts.filter((a) => a.late && a.at >= now() - 120).length;
        say(`watching ${MARKETS.filter((m) => watched(m.sym)).length} markets${late ? ` (found ${late} earlier setups in today's candles: shown in the Terminal, not rung)` : ''}`);
        feedBack();
    } catch (e) {
        say(`loading failed (${e.message}); starting again`);
        feed.close();
    }
}

// a silent stream (no candle for 3 minutes) means a dead socket: start it again
setInterval(() => { if (conn === 'live' && feed && now() - feed.last > 180) { say('no prices for 3 minutes: reconnecting'); feed.close(); } }, 30000);

// ---------------------------------------------------------------- the Terminal talks to it here
const TF_LIST = E.TFS;
function viewOf(m) {
    const st = live.get(m.sym), r = st && st.view;
    if (!r) return { sym: m.sym, name: m.name, dp: m.dp, watched: watched(m.sym), ready: !!(st && st.ready) };
    const ctx = { open: r.open, mid: r.mid, red: r.red, green: r.green, dp: m.dp, need: r.need, macdZero: S.macdZero, red1m: S.red1m, red5m: S.red5m };
    const side = (x) => ({
        dir: x.dir, stage: x.stage, ok: x.ok, high: x.high, low: x.low, brk: x.brk && { t: x.brk.t, close: x.brk.close }, trade: x.trade, run: x.run,
        checks: E.checkLines(x, ctx),
    });
    return {
        sym: m.sym, name: m.name, dp: m.dp, watched: true, ready: st.ready, t: r.t, hour: r.hour, price: r.price, open: r.open, mid: r.mid,
        red: r.red, green: r.green, macd: r.macd, focus: r.focus, sell: side(r.sell), buy: side(r.buy),
    };
}
function stateOf(since) {
    return {
        ok: true, build: BUILD, now: now(), started: startedAt, conn, lastPrice: feed ? feed.last : 0,
        telegram: TG.state, settings: S, defaults: E.DEFAULTS, tfs: TF_LIST,
        markets: MARKETS.map(viewOf),
        seq, alerts: alerts.filter((a) => a.seq > since).slice(-300),
    };
}

function reply(res, code, obj, origin) {
    const body = JSON.stringify(obj);
    const h = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(body) };
    if (origin && ORIGINS.has(origin)) { h['Access-Control-Allow-Origin'] = origin; h.Vary = 'Origin'; }
    res.writeHead(code, h); res.end(body);
}

http.createServer((req, res) => {
    const origin = req.headers.origin, u = new URL(req.url, `http://127.0.0.1:${PORT}`);
    if (!HOSTS.has(req.headers.host || '')) return reply(res, 403, { error: 'wrong host' });
    if (origin && !ORIGINS.has(origin)) return reply(res, 403, { error: 'only the Terminal on this computer may use this' });
    if (req.method === 'OPTIONS') {
        res.writeHead(204, { 'Access-Control-Allow-Origin': origin || '', 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '600', Vary: 'Origin' });
        return res.end();
    }
    if (req.method === 'GET' && u.pathname === '/state') return reply(res, 200, stateOf(Number(u.searchParams.get('since')) || 0), origin);
    if (req.method === 'GET' && u.pathname === '/') return reply(res, 200, { detector: 'NightMare detector', build: BUILD, see: '/state' }, origin);
    if (req.method !== 'POST') return reply(res, 404, { error: 'not found' }, origin);
    if (!origin || !(req.headers['content-type'] || '').startsWith('application/json')) return reply(res, 403, { error: 'only the Terminal on this computer may change this' }, origin);
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 100000) req.destroy(); });
    req.on('end', async () => {
        let j; try { j = JSON.parse(body || '{}'); } catch { return reply(res, 400, { error: 'bad JSON' }, origin); }
        if (u.pathname === '/settings') {
            const before = S.macdTf;
            S = E.clean(j.reset ? {} : { ...S, ...j.settings });
            saveSettings();
            say('settings saved');
            if (S.macdTf !== before && S.macdTf >= 900 && conn === 'live') {         // a bigger MACD timeframe needs its older candles
                for (const m of MARKETS) { const st = live.get(m.sym); if (st) { try { st.mk.setSeed(S.macdTf, await history({ ticks_history: m.sym, granularity: S.macdTf, count: 300, end: 'latest' })); } catch { /* next start */ } } }
            }
            refreshViews();
            return reply(res, 200, stateOf(Number(j.since) || 0), origin);
        }
        if (u.pathname === '/test') {
            const a = { id: `test|${Date.now()}`, type: 'test', seq: ++seq, at: now(), t: now(), late: false, title: '🔔 Test alert from the NightMare detector', lines: ['Setup alerts will ring and come to Telegram like this.'], marks: [] };
            alerts.push(a);
            const sent = j.telegram ? await tgSend(`${a.title}\n${a.lines[0]}`) : null;
            return reply(res, 200, { ok: true, telegram: sent, state: TG.state }, origin);
        }
        return reply(res, 404, { error: 'not found' }, origin);
    });
}).on('error', (e) => {
    say(e.code === 'EADDRINUSE' ? `port ${PORT} is busy: the detector is already running in another window` : `server error: ${e.message}`);
    process.exit(1);
}).listen(PORT, '127.0.0.1', () => {
    say(`NightMare detector ${BUILD} on http://127.0.0.1:${PORT}  (never trades; leave this window open)`);
    say(`Telegram: ${TG.state === 'ready' ? 'ready' : TG.state}`);
    connect();
});
