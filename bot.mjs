// Scalp Bot — bot de signaux qui tourne sur GitHub (toutes les heures)
// Même stratégie que l'appli. Envoie une notification ntfy à chaque nouveau signal
// et tient le journal des trades dans journal.json.
import fs from 'node:fs';

// ===== Moteur (copie exacte de l'appli) =====
const MARKETS = [
  // ss = sessions permises en mode auto : 'all' = 24 h, 'asia' = Asie + Londres + New York, 'eu' = Londres + New York
  {id:'BTCUSDT', name:'BTC/USD', src:'bn', g:'Crypto', ss:'all'},
  {id:'ETHUSDT', name:'ETH/USD', src:'bn', g:'Crypto', ss:'all'},
  {id:'SOLUSDT', name:'SOL/USD', src:'bn', g:'Crypto', ss:'all'},
  {id:'XRPUSDT', name:'XRP/USD', src:'bn', g:'Crypto', ss:'all'},
  {id:'BNBUSDT', name:'BNB/USD', src:'bn', g:'Crypto', ss:'all'},
  {id:'XAU/USD', name:'Or (XAU/USD)', src:'td', g:'Métaux', ss:'eu'},
  {id:'EUR/USD', name:'EUR/USD', src:'td', g:'Forex', ss:'eu'},
  {id:'GBP/USD', name:'GBP/USD', src:'td', g:'Forex', ss:'eu'},
  {id:'USD/JPY', name:'USD/JPY', src:'td', g:'Forex', ss:'asia'},
  {id:'USD/CAD', name:'USD/CAD', src:'td', g:'Forex', ss:'eu'},
  {id:'AUD/USD', name:'AUD/USD', src:'td', g:'Forex', ss:'asia'},
  {id:'USD/CHF', name:'USD/CHF', src:'td', g:'Forex', ss:'eu'},
  {id:'EUR/GBP', name:'EUR/GBP', src:'td', g:'Forex', ss:'eu'},
  {id:'NZD/USD', name:'NZD/USD', src:'td', g:'Forex', ss:'asia'},
  {id:'EUR/JPY', name:'EUR/JPY', src:'td', g:'Forex', ss:'asia'},
  {id:'AUD/JPY', name:'AUD/JPY', src:'td', g:'Forex', ss:'asia'},
  // syms : symboles essayés dans l'ordre. Si l'indice n'est pas dans le forfait gratuit, on prend l'ETF qui le suit (QQQ, DIA, USO)
  {id:'NAS100', name:'NAS100 (Nasdaq 100)', src:'td', g:'Indices', ss:'ny', syms:['NDX', 'QQQ']},
  {id:'US30', name:'US30 (Dow Jones)', src:'td', g:'Indices', ss:'ny', syms:['DJI', 'DIA']},
  {id:'OIL', name:'Pétrole (WTI)', src:'td', g:'Pétrole', ss:'eu', syms:['WTI/USD', 'USO']}
];
// Marchés actifs par défaut : ceux qui ont donné les meilleurs premiers résultats + les nouveaux
const DEFAULT_ON = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XRPUSDT', 'BNBUSDT', 'XAU/USD', 'EUR/USD', 'GBP/USD', 'USD/CHF', 'EUR/GBP', 'NAS100', 'US30', 'OIL'];
// Coût moyen d'un trade aller-retour (frais + écart achat/vente), en % du prix
const COST = {Crypto: 0.05, 'Métaux': 0.01, Forex: 0.01, Indices: 0.02, 'Pétrole': 0.04};
const TFS = [1, 3, 5, 15, 30, 60];
const tfL = t => t >= 60 ? (t / 60) + ' h' : t + ' min';

function ema(a, p) {
  const out = new Array(a.length).fill(null), k = 2 / (p + 1);
  let s = 0;
  for (let i = 0; i < a.length; i++) {
    if (i < p) { s += a[i]; if (i === p - 1) out[i] = s / p; continue; }
    out[i] = a[i] * k + out[i - 1] * (1 - k);
  }
  return out;
}
function emaN(a, p) { // ema sur une série qui commence par des null
  const start = a.findIndex(v => v !== null);
  const out = new Array(a.length).fill(null);
  if (start < 0) return out;
  const e = ema(a.slice(start), p);
  for (let i = 0; i < e.length; i++) out[start + i] = e[i];
  return out;
}
function sma(a, p) {
  const out = new Array(a.length).fill(null);
  let s = 0, n = 0;
  for (let i = 0; i < a.length; i++) {
    if (a[i] === null) { s = 0; n = 0; continue; }
    s += a[i]; n++;
    if (n > p) { s -= a[i - p]; n = p; }
    if (n === p) out[i] = s / p;
  }
  return out;
}
function rsi(c, p = 14) {
  const out = new Array(c.length).fill(null);
  let g = 0, l = 0;
  for (let i = 1; i < c.length; i++) {
    const d = c[i] - c[i - 1], up = Math.max(d, 0), dn = Math.max(-d, 0);
    if (i <= p) { g += up; l += dn; if (i === p) { g /= p; l /= p; out[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l); } continue; }
    g = (g * (p - 1) + up) / p; l = (l * (p - 1) + dn) / p;
    out[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
  }
  return out;
}
function atr(b, p = 14) {
  const out = new Array(b.length).fill(null);
  let s = 0;
  for (let i = 0; i < b.length; i++) {
    const tr = i === 0 ? b[i].h - b[i].l : Math.max(b[i].h - b[i].l, Math.abs(b[i].h - b[i - 1].c), Math.abs(b[i].l - b[i - 1].c));
    if (i < p) { s += tr; if (i === p - 1) out[i] = s / p; continue; }
    out[i] = (out[i - 1] * (p - 1) + tr) / p;
  }
  return out;
}
function aggregate(bars, minutes) {
  const ms = minutes * 60000, out = [];
  for (const b of bars) {
    const t = Math.floor(b.t / ms) * ms, last = out[out.length - 1];
    if (last && last.t === t) { last.h = Math.max(last.h, b.h); last.l = Math.min(last.l, b.l); last.c = b.c; if (b.v !== undefined) last.v += b.v; }
    else out.push(b.v !== undefined ? {t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v} : {t, o: b.o, h: b.h, l: b.l, c: b.c});
  }
  return out;
}
function htfFactor(tf) { return tf < 15 ? Math.round(15 / tf) : 4; }

// Calcule tous les indicateurs une seule fois
function allowedSessions(m, s) {
  if (s.sessMode === 'off') return {asia: true, london: true, ny: true, off: true};
  if (s.sessMode === 'manuel') return {asia: s.sA, london: s.sL, ny: s.sN, off: false};
  const ss = m ? m.ss : 'eu';
  if (ss === 'ny') return {asia: false, london: false, ny: true, off: false};
  return ss === 'all' ? {asia: true, london: true, ny: true, off: true}
       : ss === 'asia' ? {asia: true, london: true, ny: true, off: false}
       : {asia: false, london: true, ny: true, off: false};
}

function prepare(bars, tf, s, m) {
  const c = bars.map(b => b.c);
  const hasVol = bars.length > 0 && bars.every(b => b.v !== undefined) && bars.some(b => b.v > 0);
  const vol = hasVol ? bars.map(b => b.v) : null;
  const volAvg = hasVol ? sma(vol, 20) : null;
  const allowed = allowedSessions(m, s);
  const e20 = ema(c, 20), s50 = sma(c, 50), s200 = sma(c, 200), r = rsi(c, 14);
  const m12 = ema(c, 12), m26 = ema(c, 26);
  const macd = c.map((_, i) => m12[i] !== null && m26[i] !== null ? m12[i] - m26[i] : null);
  const sig = emaN(macd, 9);
  const hist = macd.map((v, i) => v !== null && sig[i] !== null ? v - sig[i] : null);
  const a = atr(bars, 14), aAvg = sma(a, 50);
  // Tendance supérieure : bougies regroupées, EMA 20, dernière bougie supérieure FERMÉE
  const k = htfFactor(tf), htfMin = tf * k, msH = htfMin * 60000;
  const hb = aggregate(bars, htfMin), he = ema(hb.map(b => b.c), 20);
  const hIdx = new Map(hb.map((b, i) => [b.t, i]));
  const htf = bars.map(b => {
    const gi = hIdx.get(Math.floor(b.t / msH) * msH) - 1;
    if (gi < 0 || he[gi] === null) return 0;
    return hb[gi].c > he[gi] ? 1 : hb[gi].c < he[gi] ? -1 : 0;
  });
  return {bars, tf, c, e20, s50, s200, r, hist, a, aAvg, htf, htfMin, s, hasVol, vol, volAvg, allowed, m};
}

// Heures UTC : Asie 0 h–8 h, Londres 7 h–16 h, New York 12 h–21 h
function sessionOf(t, allowed) {
  const h = new Date(t).getUTCHours();
  const asia = h < 8, london = h >= 7 && h < 16, ny = h >= 12 && h < 21, off = !asia && !london && !ny;
  const parts = [asia && 'Asie', london && 'Londres', ny && 'New York'].filter(Boolean);
  const name = off ? 'Hors session' : parts.join(' + ');
  const ok = (asia && allowed.asia) || (london && allowed.london) || (ny && allowed.ny) || (off && allowed.off);
  return {name, ok};
}

// Lecture à la bougie i (bougie fermée)
function readAt(P, i) {
  const {bars, c, e20, s50, s200, r, hist, a, aAvg, htf, s} = P;
  if (i < 210 || e20[i - 3] === null || a[i] === null) return null;
  const cl = c[i];
  const tDir = cl > e20[i] && e20[i] > e20[i - 3] ? 1 : cl < e20[i] && e20[i] < e20[i - 3] ? -1 : 0;
  const maDir = s50[i] === null || s200[i] === null ? 0 : s50[i] > s200[i] ? 1 : s50[i] < s200[i] ? -1 : 0;
  const h0 = hist[i], h1 = hist[i - 1];
  const momDir = h0 === null || h1 === null ? 0 : h0 > 0 && h0 > h1 ? 1 : h0 < 0 && h0 < h1 ? -1 : 0;
  const rv = r[i];
  const rDir = rv >= 70 || rv <= 30 ? 0 : rv > 55 ? 1 : rv < 45 ? -1 : 0;
  let res = -Infinity, sup = Infinity;
  for (let j = i - s.srLen; j < i; j++) { res = Math.max(res, bars[j].h); sup = Math.min(sup, bars[j].l); }
  const av = a[i];
  const srDir = cl > res ? 1 : cl < sup ? -1 : (res - cl) < 0.5 * av ? -1 : (cl - sup) < 0.5 * av ? 1 : 0;
  const srText = cl > res ? 'Cassure haussière' : cl < sup ? 'Cassure baissière' : srDir < 0 ? 'Proche résistance' : srDir > 0 ? 'Proche support' : 'Zone neutre';
  const volOk = aAvg[i] !== null && av >= aAvg[i] * s.volMin;
  const sess = sessionOf(bars[i].t, P.allowed);
  // Volume (crypto seulement) : volume de la bougie comparé à la moyenne des 20 dernières
  const vRatio = P.hasVol && P.volAvg[i] ? P.vol[i] / P.volAvg[i] : null;
  const vOk = !P.hasVol || !s.volF || (vRatio !== null && vRatio >= s.volX);
  const score = tDir + htf[i] + maDir + momDir + rDir + srDir;
  const filtersOk = volOk && sess.ok && vOk;
  const dir = filtersOk && score >= s.minScore ? 1 : filtersOk && score <= -s.minScore ? -1 : 0;
  return {i, cl, tDir, htfDir: htf[i], maDir, momDir, rv, rDir, res, sup, srDir, srText, av, volOk, volRatio: aAvg[i] ? av / aAvg[i] : 0, sess, vRatio, vOk, hasVol: P.hasVol, score, filtersOk, dir};
}

// Rejoue la stratégie : un trade à la fois
function backtest(P, lastClosed) {
  const {bars, s} = P, trades = [];
  const costPct = s.costs && P.m ? (COST[P.m.g] || 0) : 0;
  let prev = 0;
  for (let i = 210; i <= lastClosed; i++) {
    const rd = readAt(P, i);
    if (!rd) continue;
    const isNew = rd.dir !== 0 && rd.dir !== prev;
    prev = rd.dir;
    if (!isNew || i >= lastClosed) continue;
    const d = rd.dir, entry = rd.cl, risk = s.slM * rd.av;
    const sl = entry - d * risk, tp = entry + d * s.tpM * rd.av;
    let exitI = -1, outcome = '', R = 0;
    for (let j = i + 1; j <= Math.min(i + s.hold, lastClosed); j++) {
      const b = bars[j];
      const hitSL = d > 0 ? b.l <= sl : b.h >= sl;
      const hitTP = d > 0 ? b.h >= tp : b.l <= tp;
      if (hitSL) { exitI = j; outcome = 'SL'; R = -1; break; }
      if (hitTP) { exitI = j; outcome = 'TP'; R = s.tpM / s.slM; break; }
    }
    if (exitI < 0) {
      exitI = Math.min(i + s.hold, lastClosed);
      if (exitI === i) continue;
      outcome = 'Temps';
      R = d * (bars[exitI].c - entry) / risk;
    }
    R -= costPct / 100 * entry / risk;   // frais + écart
    trades.push({t: bars[i].t, d, entry, R, outcome, bars: exitI - i});
    i = exitI; prev = 0;
  }
  const wins = trades.filter(t => t.R > 0).length;
  const gp = trades.filter(t => t.R > 0).reduce((x, t) => x + t.R, 0);
  const gl = -trades.filter(t => t.R < 0).reduce((x, t) => x + t.R, 0);
  return {trades, n: trades.length, wins, winRate: trades.length ? wins / trades.length : 0, totalR: gp - gl, pf: gl ? gp / gl : (gp ? Infinity : 0)};
}

// ===== Réglages du bot =====
const TF = +(process.env.BOT_TF || 60);                       // durée des bougies en minutes
const WANT = (process.env.BOT_MARKETS || 'BTCUSDT,XAU/USD,USD/CHF,GBP/USD,NAS100,XRPUSDT')
  .split(',').map(s => s.trim()).filter(Boolean);
const S = {minScore: 4, slM: 1.5, tpM: 2, hold: 15, volMin: 0.8, srLen: 50, sessMode: 'auto', sA: false, sL: true, sN: true, volF: true, volX: 1.0, costs: true};
const TD_KEY = process.env.TD_KEY || '';
const TOPIC = process.env.NTFY_TOPIC || '';
const JOURNAL = 'journal.json';

const sleep = ms => new Promise(r => setTimeout(r, ms));
let tdLast = 0;
const tfStr = t => t >= 60 ? (t / 60) + 'h' : t + 'm';
const tfName = t => t >= 60 ? (t / 60) + ' h' : t + ' min';
const dec = p => p >= 1000 ? 2 : p >= 100 ? 3 : p >= 1 ? 5 : 6;
const fmt = (v, ref) => Number.isFinite(v) ? v.toFixed(dec(ref ?? v)) : '—';

async function fetchBn(sym) {
  for (const h of ['https://data-api.binance.vision', 'https://api.binance.com', 'https://api.binance.us']) {
    try {
      const r = await fetch(`${h}/api/v3/klines?symbol=${sym}&interval=${tfStr(TF)}&limit=1000`);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const j = await r.json();
      if (Array.isArray(j) && j.length > 300) return j.map(k => ({t: k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5]}));
    } catch (e) { /* hôte suivant */ }
  }
  return null;
}
async function fetchTdSym(sym) {
  if (!TD_KEY) throw new Error('clé Twelve Data manquante');
  const wait = 8000 - (Date.now() - tdLast); if (wait > 0) await sleep(wait);
  tdLast = Date.now();
  const iv = TF >= 60 ? (TF / 60) + 'h' : TF + 'min';
  const r = await fetch(`https://api.twelvedata.com/time_series?symbol=${encodeURIComponent(sym)}&interval=${iv}&outputsize=1000&timezone=UTC&apikey=${encodeURIComponent(TD_KEY)}`);
  const j = await r.json();
  if (j.status === 'error' || !j.values) throw new Error(j.message || 'erreur Twelve Data');
  return j.values.map(v => {
    const b = {t: Date.parse(v.datetime.replace(' ', 'T') + 'Z'), o: +v.open, h: +v.high, l: +v.low, c: +v.close};
    if (v.volume !== undefined && v.volume !== '') b.v = +v.volume;
    return b;
  }).sort((a, b) => a.t - b.t);
}
async function getBars(m) {
  if (m.src === 'bn') {
    const b = await fetchBn(m.id);
    if (b) return b;
    return fetchTdSym(m.id.replace(/USDT$/, '/USD'));     // secours : crypto via Twelve Data
  }
  let last;
  for (const sym of (m.syms || [m.id])) {
    try { const b = await fetchTdSym(sym); m.used = sym; return b; }
    catch (e) { last = e; if (!/plan|upgrad|not found|invalid|symbol/i.test(e.message)) throw e; }
  }
  throw last;
}
async function notify(title, message, priority = 5, tags = []) {
  if (!TOPIC) { console.log('[pas de sujet ntfy]', title, message); return; }
  const r = await fetch('https://ntfy.sh/', {method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({topic: TOPIC, title, message, priority, tags})});
  console.log('ntfy', r.status, title);
}

// Résout un trade ouvert avec les mêmes règles que l'Historique de l'appli
function resolve(tr, bars, m) {
  const i = bars.findIndex(b => b.t === tr.t);
  if (i < 0) return false;
  const last = bars.length - 2, risk = Math.abs(tr.entry - tr.sl);
  const costPct = S.costs ? (COST[m.g] || 0) : 0;
  for (let j = i + 1; j <= Math.min(i + S.hold, last); j++) {
    const b = bars[j], hitSL = tr.dir > 0 ? b.l <= tr.sl : b.h >= tr.sl, hitTP = tr.dir > 0 ? b.h >= tr.tp : b.l <= tr.tp;
    if (hitSL || hitTP) {
      tr.status = hitSL ? 'SL' : 'TP';
      tr.R = (hitSL ? -1 : S.tpM / S.slM) - costPct / 100 * tr.entry / risk;
      tr.closedAt = b.t; return true;
    }
    if (j === i + S.hold) {
      tr.status = 'Temps'; tr.R = tr.dir * (b.c - tr.entry) / risk - costPct / 100 * tr.entry / risk;
      tr.exit = b.c; tr.closedAt = b.t; return true;
    }
  }
  return false;
}

async function main() {
  let journal = [];
  try { journal = JSON.parse(fs.readFileSync(JOURNAL, 'utf8')); } catch (e) {}
  const ids = new Set(WANT);
  for (const tr of journal) if (tr.status === 'open') ids.add(tr.market);
  for (const id of ids) {
    const m = MARKETS.find(x => x.id === id);
    if (!m) { console.log('Marché inconnu :', id); continue; }
    let bars;
    try { bars = await getBars(m); } catch (e) { console.log(m.name, ':', e.message); continue; }
    if (!bars || bars.length < 260) { console.log(m.name, ': pas assez de bougies'); continue; }
    // 1) Mettre à jour les trades ouverts
    for (const tr of journal.filter(x => x.status === 'open' && x.market === id)) {
      if (resolve(tr, bars, m)) {
        const ok = tr.R > 0;
        await notify(`${ok ? 'Gagné' : 'Perdu'} ${tr.name} : ${tr.status}`, `${tr.dir > 0 ? 'BUY' : 'SELL'} à ${fmt(tr.entry)} → ${tr.R >= 0 ? '+' : ''}${tr.R.toFixed(2)} R`, 3, [ok ? 'white_check_mark' : 'x']);
      }
    }
    if (!WANT.includes(id)) continue;
    // 2) Chercher un nouveau signal sur la dernière bougie fermée
    const P = prepare(bars, TF, S, m);
    const last = bars.length - 2;
    const rd = readAt(P, last), prev = readAt(P, last - 1);
    if (!rd || rd.dir === 0 || (prev && prev.dir === rd.dir)) { console.log(m.name, ': pas de nouveau signal (score', rd ? rd.score : '?', ')'); continue; }
    const t = bars[last].t, key = id + '|' + t;
    if (journal.some(x => x.key === key)) continue;
    if (journal.some(x => x.market === id && x.status === 'open')) { console.log(m.name, ': trade déjà en cours, signal ignoré'); continue; }
    const risk = S.slM * rd.av;
    const tr = {key, market: id, name: m.name + (m.used && m.syms && m.used !== m.syms[0] ? ' (via ' + m.used + ')' : ''), tf: TF, t,
      dir: rd.dir, entry: rd.cl, sl: rd.cl - rd.dir * risk, tp: rd.cl + rd.dir * S.tpM * rd.av, score: rd.score, status: 'open'};
    journal.push(tr);
    await notify(`${rd.dir > 0 ? 'BUY ▲' : 'SELL ▼'} ${tr.name} (${tfName(TF)})`,
      `Entrée ${fmt(tr.entry)} · SL ${fmt(tr.sl, tr.entry)} · TP ${fmt(tr.tp, tr.entry)} · score ${rd.score}/6. Durée max ${tfName(TF * S.hold)}.`, 5, [rd.dir > 0 ? 'chart_with_upwards_trend' : 'chart_with_downwards_trend']);
  }
  journal.sort((a, b) => a.t - b.t);
  fs.writeFileSync(JOURNAL, JSON.stringify(journal.slice(-500), null, 1));
  console.log('Journal :', journal.length, 'trades');
}
main().catch(e => { console.error(e); process.exit(1); });
