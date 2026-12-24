// Scalp Bot — bot de signaux qui tourne sur GitHub
// Même stratégie que l'appli. Envoie une notification ntfy à chaque nouveau signal,
// gère les options break-even et confirmation, et tient le journal dans journal.json.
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

// Durée plus courte utilisée pour la confirmation d'entrée
const LTF = {60: 15, 30: 5, 15: 5, 5: 1};
function macdHist(c) {
  const m12 = ema(c, 12), m26 = ema(c, 26);
  const macd = c.map((_, i) => m12[i] !== null && m26[i] !== null ? m12[i] - m26[i] : null);
  const sig = emaN(macd, 9);
  return macd.map((v, i) => v !== null && sig[i] !== null ? v - sig[i] : null);
}
// Prépare les bougies courtes (15 min pour un signal 1 h) : tendance EMA 20 + momentum MACD
function prepLtf(bars, tf) {
  const c = bars.map(b => b.c);
  return {bars, tf, c, e20: ema(c, 20), hist: macdHist(c)};
}
function ltfOk(L, k, d) {
  const c = L.c[k], e = L.e20[k], h = L.hist[k];
  if (e === null || h === null) return false;
  return d > 0 ? c > e && h > 0 : c < e && h < 0;
}
// Cherche la confirmation dans les bougies courtes fermées pendant l'heure qui suit le signal
function findConfirm(L, sigClose, tfMs, d, nowMs) {
  const lms = L.tf * 60000;
  for (let k = 0; k < L.bars.length; k++) {
    const b = L.bars[k];
    if (b.t < sigClose) continue;
    if (b.t >= sigClose + tfMs) return {status: 'annulé'};
    if (b.t + lms > nowMs) return {status: 'attente'};          // bougie pas encore fermée
    if (ltfOk(L, k, d)) return {status: 'ok', k, entry: b.c, t: b.t + lms};
  }
  return {status: 'attente'};
}
// Suit un trade bougie par bougie : SL, TP, break-even et durée max
function simulate(xb, xms, startT, endT, d, entry, risk, s, costPct) {
  const cR = costPct / 100 * entry / risk;
  const tp = entry + d * s.tpM / s.slM * risk, trig = entry + d * (s.beAt || 1) * risk;
  let sl = entry - d * risk, be = false, beT = null, last = null;
  for (const b of xb) {
    if (b.t < startT) continue;
    if (b.t >= endT) break;
    last = b;
    const hitSL = d > 0 ? b.l <= sl : b.h >= sl, hitTP = d > 0 ? b.h >= tp : b.l <= tp;
    if (hitSL) return {outcome: be ? 'BE' : 'SL', R: (be ? 0 : -1) - cR, t: b.t, beT};
    if (hitTP) return {outcome: 'TP', R: s.tpM / s.slM - cR, t: b.t, beT};
    if (s.be && !be && (d > 0 ? b.h >= trig : b.l <= trig)) { be = true; sl = entry; beT = b.t; }
  }
  if (last && last.t + xms >= endT) return {outcome: 'Temps', R: d * (last.c - entry) / risk - cR, t: last.t, beT, exit: last.c};
  return {open: true, beT};   // trade pas encore terminé
}

// Rejoue la stratégie : un trade à la fois
function backtest(P, lastClosed, L) {
  const {bars, s, tf} = P, trades = [], tfMs = tf * 60000;
  const costPct = s.costs && P.m ? (COST[P.m.g] || 0) : 0;
  const useConf = s.conf && L && L.bars.length > 50;
  const hb = bars.slice(0, lastClosed + 1);
  const lb = useConf ? L.bars.filter(b => b.t + L.tf * 60000 <= bars[lastClosed].t + tfMs) : null;
  const Lc = useConf ? Object.assign({}, L, {bars: lb}) : null;
  const nowMs = bars[lastClosed].t + tfMs;
  let prev = 0, cancelled = 0;
  for (let i = 210; i <= lastClosed; i++) {
    const rd = readAt(P, i);
    if (!rd) continue;
    const isNew = rd.dir !== 0 && rd.dir !== prev;
    prev = rd.dir;
    if (!isNew || i >= lastClosed) continue;
    const d = rd.dir, risk = s.slM * rd.av, sigClose = bars[i].t + tfMs, endT = sigClose + s.hold * tfMs;
    let entry = rd.cl, startT = sigClose, xb = hb, xms = tfMs;
    if (useConf) {
      if (lb[0] && lb[0].t > sigClose) continue;                  // pas de bougies courtes pour cette période
      const cf = findConfirm(Lc, sigClose, tfMs, d, nowMs);
      if (cf.status === 'annulé') { cancelled++; continue; }
      if (cf.status !== 'ok') continue;
      entry = cf.entry; startT = cf.t; xb = lb; xms = L.tf * 60000;
    }
    const res = simulate(xb, xms, startT, endT, d, entry, risk, s, costPct);
    if (res.open) continue;
    trades.push({t: bars[i].t, d, entry, R: res.R, outcome: res.outcome, bars: Math.max(1, Math.round((res.t - sigClose) / tfMs) + 1), be: !!res.beT});
    while (i + 1 <= lastClosed && bars[i + 1].t <= res.t) i++;
    prev = 0;
  }
  const wins = trades.filter(t => t.R > 0).length;
  const gp = trades.filter(t => t.R > 0).reduce((x, t) => x + t.R, 0);
  const gl = -trades.filter(t => t.R < 0).reduce((x, t) => x + t.R, 0);
  return {trades, n: trades.length, wins, cancelled, winRate: trades.length ? wins / trades.length : 0, totalR: gp - gl, pf: gl ? gp / gl : (gp ? Infinity : 0)};
}
// Taille de lot MT5 : lot = risque en $ / (distance du stop × taille de contrat × valeur en $)
// cfg = {capital, riskPct, contracts: {Forex, Or, Crypto, Indices, Petrole}, px: {NAS100, US30}}
function lotFor(m, entry, riskDist, cfg) {
  if (!cfg || !(cfg.capital > 0)) return {err: 'Entre ton capital dans Réglages pour voir le lot.'};
  const riskUsd = cfg.capital * (cfg.riskPct || 1) / 100;
  const C = cfg.contracts || {};
  let contract, usd = 1, dist = riskDist;
  if (m.g === 'Forex') {
    contract = C.Forex || 100000;
    const [base, quote] = m.id.split('/');
    if (quote === 'USD') usd = 1; else if (base === 'USD') usd = 1 / entry;
    else return {err: 'Lot non calculé pour cette paire croisée : utilise le calculateur de ton courtier.'};
  } else if (m.g === 'Métaux') contract = C.Or || 100;
  else if (m.g === 'Crypto') contract = C.Crypto || 1;
  else if (m.g === 'Indices' || m.g === 'Pétrole') {
    contract = m.g === 'Indices' ? (C.Indices || 1) : (C.Petrole || 100);
    if (m.used && m.syms && m.used !== m.syms[0]) {          // prix d'un ETF : on passe par le pourcentage
      const px = cfg.px && cfg.px[m.id];
      if (!(px > 0)) return {err: `Entre le prix du ${m.id} chez ton courtier dans Réglages pour calculer le lot.`};
      dist = riskDist / entry * px;
    }
  } else contract = 1;
  const perLot = dist * contract * usd;                        // perte en $ pour 1 lot si le stop est touché
  if (!(perLot > 0)) return {err: 'Lot impossible à calculer.'};
  if (cfg.fixedLot > 0) {                                      // lot fixe choisi par la personne
    const lot = Math.round(cfg.fixedLot * 100) / 100, atRisk = lot * perLot, pct = atRisk / cfg.capital * 100;
    return {lot, riskUsd, atRisk, perLot, fixed: true, warn: pct > 3 ? `Attention : ce lot risque ${pct.toFixed(1).replace('.', ',')} % du capital sur ce trade.` : ''};
  }
  const lot = Math.floor(riskUsd / perLot * 100 + 1e-9) / 100;
  if (lot < 0.01) { const r = perLot * 0.01; return {lot: 0, minRisk: r, minPct: r / cfg.capital * 100, riskUsd, err: `Même 0,01 lot risque ${r.toFixed(2)} $ (${(r / cfg.capital * 100).toFixed(1).replace('.', ',')} % du capital) : trop gros pour ton risque.`}; }
  return {lot, riskUsd, atRisk: lot * perLot, perLot};
}
const dayKey = t => new Date(t).toLocaleDateString('en-CA', {timeZone: 'America/Toronto'});
// ===== Réglages du bot (variables GitHub, onglet « Variables ») =====
const yes = v => /^(1|oui|yes|true|on)$/i.test(String(v || '').trim());
const TF = +(process.env.BOT_TF || 60);
const WANT = (process.env.BOT_MARKETS || 'BTCUSDT,XAU/USD,USD/CHF,GBP/USD,NAS100,XRPUSDT').split(',').map(s => s.trim()).filter(Boolean);
const S = {minScore: 4, slM: 1.5, tpM: 2, hold: 15, volMin: 0.8, srLen: 50, sessMode: 'auto', sA: false, sL: true, sN: true, volF: true, volX: 1.0, costs: true,
  be: yes(process.env.BOT_BE), beAt: +(process.env.BOT_BE_AT || 1) || 1, conf: yes(process.env.BOT_CONF)};
const LT = LTF[TF];
// Gestion du risque (variables GitHub)
const CONTRACTS = Object.fromEntries(String(process.env.BOT_CONTRACTS || '').split(/[;,]/).map(p => p.split('=').map(s => s.trim())).filter(p => p[0] && +p[1] > 0).map(([k, v]) => [k, +v]));
const CAPITAL0 = +(process.env.BOT_CAPITAL || 0), RISK = +(process.env.BOT_RISK || 1) || 1, DAY_LOSS = +(process.env.BOT_DAILY_LOSS || 0);
const FIXED_LOT = +(process.env.BOT_LOT || 0), COMPOUND = yes(process.env.BOT_COMPOUND);
const PX = {NAS100: +(process.env.BOT_PX_NAS100 || 0), US30: +(process.env.BOT_PX_US30 || 0)};
if (!LT) S.conf = false;
const TD_KEY = process.env.TD_KEY || '';
const TOPIC = process.env.NTFY_TOPIC || '';
const JOURNAL = 'journal.json';
const NOW = Date.now();
const NEW_HOUR = new Date(NOW).getUTCMinutes() < 14;     // analyse des nouveaux signaux juste après chaque heure

const sleep = ms => new Promise(r => setTimeout(r, ms));
let tdLast = 0;
const ivBn = t => t >= 60 ? (t / 60) + 'h' : t + 'm', ivTd = t => t >= 60 ? (t / 60) + 'h' : t + 'min';
const tfName = t => t >= 60 ? (t / 60) + ' h' : t + ' min';
const dec = p => p >= 1000 ? 2 : p >= 100 ? 3 : p >= 1 ? 5 : 6;
const fmt = (v, ref) => Number.isFinite(v) ? v.toFixed(dec(ref ?? v)) : '—';

async function fetchBn(sym, tf, n) {
  for (const h of ['https://data-api.binance.vision', 'https://api.binance.com', 'https://api.binance.us']) {
    try {
      const r = await fetch(`${h}/api/v3/klines?symbol=${sym}&interval=${ivBn(tf)}&limit=${n}`);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const j = await r.json();
      if (Array.isArray(j) && j.length) return j.map(k => ({t: k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5]}));
    } catch (e) { /* hôte suivant */ }
  }
  return null;
}
async function fetchTdSym(sym, tf, n) {
  if (!TD_KEY) throw new Error('clé Twelve Data manquante');
  const wait = 8000 - (Date.now() - tdLast); if (wait > 0) await sleep(wait);
  tdLast = Date.now();
  const r = await fetch(`https://api.twelvedata.com/time_series?symbol=${encodeURIComponent(sym)}&interval=${ivTd(tf)}&outputsize=${n}&timezone=UTC&apikey=${encodeURIComponent(TD_KEY)}`);
  const j = await r.json();
  if (j.status === 'error' || !j.values) throw new Error(j.message || 'erreur Twelve Data');
  return j.values.map(v => {
    const b = {t: Date.parse(v.datetime.replace(' ', 'T') + 'Z'), o: +v.open, h: +v.high, l: +v.low, c: +v.close};
    if (v.volume !== undefined && v.volume !== '') b.v = +v.volume;
    return b;
  }).sort((a, b) => a.t - b.t);
}
const cache = new Map();
async function getBars(m, tf, n) {
  const ck = m.id + '|' + tf + '|' + n;
  if (cache.has(ck)) return cache.get(ck);
  let bars;
  if (m.src === 'bn') bars = (await fetchBn(m.id, tf, n)) || await fetchTdSym(m.id.replace(/USDT$/, '/USD'), tf, n);
  else {
    let last;
    for (const sym of (m.syms || [m.id])) {
      try { bars = await fetchTdSym(sym, tf, n); m.used = sym; break; }
      catch (e) { last = e; if (!/plan|upgrad|not found|invalid|symbol/i.test(e.message)) throw e; }
    }
    if (!bars) throw last;
  }
  cache.set(ck, bars);
  return bars;
}
async function notify(title, message, priority = 5, tags = []) {
  if (!TOPIC) { console.log('[pas de sujet ntfy]', title, '|', message); return; }
  const r = await fetch('https://ntfy.sh/', {method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({topic: TOPIC, title, message, priority, tags})});
  console.log('ntfy', r.status, title);
}
const closedOnly = (bars, tf) => bars.filter(b => b.t + tf * 60000 <= NOW);
const levels = tr => `Entrée ${fmt(tr.entry)} · SL ${fmt(tr.sl, tr.entry)} · TP ${fmt(tr.tp, tr.entry)}`;

let journalRef = [];
const done = t => ['TP', 'SL', 'BE', 'Temps'].includes(t.status);
const capitalNow = () => CAPITAL0 > 0 ? Math.max(0, CAPITAL0 + (COMPOUND ? journalRef.filter(t => done(t) && Number.isFinite(t.usd)).reduce((a, t) => a + t.usd, 0) : 0)) : 0;
const dayPnl = () => { const d = dayKey(NOW); return journalRef.filter(t => done(t) && t.closedAt && dayKey(t.closedAt) === d && Number.isFinite(t.usd)).reduce((a, t) => a + t.usd, 0); };
const dayStopped = () => DAY_LOSS > 0 && dayPnl() <= -DAY_LOSS;
let lotText = '';
function openTrade(tr, entry, tEntry, xtf, m) {
  tr.entry = entry; tr.tEntry = tEntry; tr.xtf = xtf; tr.status = 'open';
  tr.sl = entry - tr.dir * tr.risk; tr.tp = entry + tr.dir * S.tpM / S.slM * tr.risk;
  if (S.be) tr.beAt = entry + tr.dir * S.beAt * tr.risk;
  const lt = lotFor(m, entry, tr.risk, {capital: capitalNow(), riskPct: RISK, fixedLot: FIXED_LOT, contracts: CONTRACTS, px: PX});
  if (lt.lot) { tr.lot = lt.lot; tr.riskUsd = +lt.atRisk.toFixed(2); lotText = ` · Lot ${lt.lot.toFixed(2)} (risque ${lt.atRisk.toFixed(2)} $)${lt.warn ? ' ⚠ ' + lt.warn : ''}`; }
  else lotText = CAPITAL0 > 0 && lt.err ? ' · ' + lt.err : '';
}

async function main() {
  console.log(`Réglages : ${tfName(TF)} · break-even ${S.be ? 'oui (' + S.beAt + ' R)' : 'non'} · confirmation ${S.conf ? LT + ' min' : 'non'}`);
  let journal = [];
  try { journal = JSON.parse(fs.readFileSync(JOURNAL, 'utf8')); } catch (e) {}
  journalRef = journal;
  if (CAPITAL0 > 0) console.log(`Capital ${capitalNow().toFixed(2)} $ · risque ${FIXED_LOT ? 'lot fixe ' + FIXED_LOT : RISK + ' %'} · perte max/jour ${DAY_LOSS || 'aucune'} · aujourd'hui ${dayPnl().toFixed(2)} $`);
  const ids = new Set(NEW_HOUR ? WANT : []);
  for (const tr of journal) if (tr.status === 'open' || tr.status === 'attente') ids.add(tr.market);
  if (!ids.size) console.log('Rien à faire pour ce passage (prochaine analyse après la prochaine heure).');

  for (const id of ids) {
    const m = MARKETS.find(x => x.id === id);
    if (!m) { console.log('Marché inconnu :', id); continue; }
    try {
      // 1) Confirmation des signaux en attente
      for (const tr of journal.filter(x => x.status === 'attente' && x.market === id)) {
        const L = prepLtf(await getBars(m, tr.ltf, 300), tr.ltf);
        const cf = findConfirm(L, tr.sigClose, tr.tf * 60000, tr.dir, NOW);
        if (cf.status === 'ok' && dayStopped()) {
          tr.status = 'annulé';
          await notify(`Annulé : ${tr.name}`, `Limite de perte du jour atteinte (${dayPnl().toFixed(2)} $). Plus de trade aujourd'hui.`, 3, ['no_entry']);
        } else if (cf.status === 'ok') {
          openTrade(tr, cf.entry, cf.t, tr.ltf, m);
          await notify(`Confirmé ✓ ${tr.dir > 0 ? 'BUY ▲' : 'SELL ▼'} ${tr.name}`, `Entre maintenant. ${levels(tr)}${tr.beAt ? ` · Break-even à ${fmt(tr.beAt, tr.entry)}` : ''}${lotText}`, 5, [tr.dir > 0 ? 'chart_with_upwards_trend' : 'chart_with_downwards_trend']);
        } else if (cf.status === 'annulé') {
          tr.status = 'annulé';
          await notify(`Annulé : ${tr.name}`, `Pas de confirmation en ${tr.ltf} min. Ne prends pas ce trade.`, 3, ['no_entry']);
        }
      }
      // 2) Suivi des trades ouverts (TP, SL, break-even, durée max)
      for (const tr of journal.filter(x => x.status === 'open' && x.market === id)) {
        const xtf = tr.xtf || tr.tf, need = Math.ceil(tr.tf * S.hold / xtf) + 20;
        const xb = closedOnly(await getBars(m, xtf, Math.min(1000, need)), xtf);
        const res = simulate(xb, xtf * 60000, tr.tEntry, tr.sigClose + S.hold * tr.tf * 60000, tr.dir, tr.entry, tr.risk, Object.assign({}, S, {be: !!tr.beAt}), S.costs ? (COST[m.g] || 0) : 0);
        if (res.beT && !tr.beDone) {
          tr.beDone = true;
          if (res.open) await notify(`Break-even : ${tr.name}`, `Le trade a atteint ${S.beAt} R. Remonte ton stop loss au prix d'entrée : ${fmt(tr.entry)}.`, 4, ['shield']);
        }
        if (!res.open) {
          const wasStopped = dayStopped();
          tr.status = res.outcome; tr.R = res.R; tr.closedAt = res.t; if (res.exit) tr.exit = res.exit;
          if (tr.riskUsd > 0) tr.usd = +(res.R * tr.riskUsd).toFixed(2);
          const label = res.outcome === 'TP' ? 'TP touché' : res.outcome === 'SL' ? 'SL touché' : res.outcome === 'BE' ? 'Sorti à break-even' : 'Durée max atteinte : ferme le trade';
          await notify(`${res.R > 0 ? 'Gagné' : 'Terminé'} ${tr.name} : ${label}`, `${tr.dir > 0 ? 'BUY' : 'SELL'} à ${fmt(tr.entry)} → ${res.R >= 0 ? '+' : ''}${res.R.toFixed(2)} R${Number.isFinite(tr.usd) ? ` (${tr.usd >= 0 ? '+' : ''}${tr.usd.toFixed(2)} $)` : ''}`, 3, [res.R > 0 ? 'white_check_mark' : 'x']);
          if (!wasStopped && dayStopped()) await notify('Limite de perte du jour atteinte', `Aujourd'hui : ${dayPnl().toFixed(2)} $ (limite −${DAY_LOSS} $). Plus de nouveaux signaux jusqu'à demain. Ne prends plus de trade aujourd'hui.`, 5, ['octagonal_sign']);
        }
      }
      // 3) Nouveau signal sur la dernière bougie fermée
      if (!NEW_HOUR || !WANT.includes(id)) continue;
      if (dayStopped()) { console.log(m.name, ': limite de perte du jour atteinte, pas de nouveau signal'); continue; }
      const bars = await getBars(m, TF, 1000);
      if (bars.length < 260) { console.log(m.name, ': pas assez de bougies'); continue; }
      const P = prepare(bars, TF, S, m);
      const last = bars.length - 2;
      const rd = readAt(P, last), prev = readAt(P, last - 1);
      if (!rd || rd.dir === 0 || (prev && prev.dir === rd.dir)) { console.log(m.name, ': pas de nouveau signal (score', rd ? rd.score : '?', ')'); continue; }
      const t = bars[last].t, key = id + '|' + t;
      if (journal.some(x => x.key === key)) continue;
      if (journal.some(x => x.market === id && (x.status === 'open' || x.status === 'attente'))) { console.log(m.name, ': trade déjà en cours, signal ignoré'); continue; }
      const tr = {key, market: id, name: m.name + (m.used && m.syms && m.used !== m.syms[0] ? ' (via ' + m.used + ')' : ''), tf: TF, t,
        sigClose: t + TF * 60000, dir: rd.dir, risk: S.slM * rd.av, score: rd.score, sigPrice: rd.cl};
      journal.push(tr);
      const head = `${rd.dir > 0 ? 'BUY ▲' : 'SELL ▼'} ${tr.name} (${tfName(TF)})`;
      if (S.conf) {
        tr.status = 'attente'; tr.ltf = LT; tr.entry = rd.cl;
        tr.sl = rd.cl - rd.dir * tr.risk; tr.tp = rd.cl + rd.dir * S.tpM / S.slM * tr.risk;
        await notify(`Signal ${head} : attendre`, `Score ${rd.score}/6. Attends la confirmation en ${LT} min (1 h max) avant d'entrer. Prix ${fmt(rd.cl)}.`, 4, ['hourglass']);
      } else {
        openTrade(tr, rd.cl, tr.sigClose, TF, m);
        await notify(head, `${levels(tr)}${lotText} · score ${rd.score}/6 · durée max ${tfName(TF * S.hold)}${tr.beAt ? ` · break-even à ${fmt(tr.beAt, tr.entry)}` : ''}`, 5, [rd.dir > 0 ? 'chart_with_upwards_trend' : 'chart_with_downwards_trend']);
      }
    } catch (e) { console.log(m.name, ':', e.message); }
  }
  journal.sort((a, b) => a.t - b.t);
  fs.writeFileSync(JOURNAL, JSON.stringify(journal.slice(-500), null, 1));
  console.log('Journal :', journal.length, 'entrées');
}
main().catch(e => { console.error(e); process.exit(1); });
