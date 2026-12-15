// Follow Your BTC — robot de trading SIMULÉ (aucun vrai argent, aucune connexion à un compte).
// Tourne sur GitHub Actions toutes les 10 minutes. Il décide d'acheter ou de vendre 1 BTC "virtuel"
// selon des règles techniques simples, et écrit ses décisions dans bot-data/state.json.
// L'app applique ensuite TA quantité, TES frais et TON coût pour calculer le résultat.
import fs from 'node:fs';

const FILE = process.argv[2] || 'state.json';
const NTFY_TOPIC = 'fybtc-0248632d0416e500'; // notifications: app ntfy, s'abonner à ce sujet
const APP = 'https://cedriereduquebec-bot.github.io/Follow-your-btc/#bot';
const DAYS = 5;

async function getJSON(u) {
  const r = await fetch(u, { headers: { 'User-Agent': 'follow-your-btc-bot' } });
  if (!r.ok) throw new Error(u + ' -> ' + r.status);
  return r.json();
}
const ema = (arr, n) => { const k = 2 / (n + 1); let e = arr[0]; return arr.map(v => (e = v * k + e * (1 - k))); };
function rsi(arr, n = 14) {
  const out = Array(arr.length).fill(50); let g = 0, l = 0;
  for (let i = 1; i < arr.length; i++) {
    const d = arr[i] - arr[i - 1], up = Math.max(d, 0), dn = Math.max(-d, 0);
    if (i <= n) { g += up / n; l += dn / n; } else { g = (g * (n - 1) + up) / n; l = (l * (n - 1) + dn) / n; }
    out[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
  }
  return out;
}

let S = null;
try { S = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch {}

// Bougies de 15 minutes, BTC-USD (Coinbase). Format: [time, low, high, open, close, volume], plus récente en premier.
const raw = await getJSON('https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=900');
const c = raw.map(x => ({ t: x[0] * 1000, close: x[4] })).sort((a, b) => a.t - b.t);
c.pop(); // la dernière bougie n'est pas terminée
const closes = c.map(x => x.close);
const e20 = ema(closes, 20), e50 = ema(closes, 50), r = rsi(closes);
let rate = S?.rate || 1.38;
try { const j = await getJSON('https://api.coinbase.com/v2/exchange-rates?currency=USD'); rate = Number(j.data.rates.CAD) || rate; } catch {}
const spot = Number((await getJSON('https://api.coinbase.com/v2/prices/BTC-USD/spot')).data.amount);
const now = Date.now();

if (!S) {
  S = { version: 1, startedAt: now, endsAt: now + DAYS * 864e5, startPx: spot, startRate: rate,
        inPos: true, lastT: c[c.length - 1].t, cooldown: 0, trades: [], equity: [] };
  console.log('Nouveau départ à', spot);
}

const running = now < S.endsAt;
const nT0 = S.trades.length, nG0 = S.grid ? S.grid.trades.length : 0;
if (running) {
  for (let i = 0; i < c.length; i++) {
    if (c[i].t <= S.lastT || i < 60) continue;
    S.lastT = c[i].t;
    if (S.cooldown > 0) { S.cooldown--; continue; }
    const px = c[i].close, why = [];
    if (S.inPos && px < e50[i] && e20[i] < e50[i] && r[i] < 45) {
      why.push('tendance baissière (prix sous la moyenne 50, moyenne 20 sous la 50)', 'RSI ' + r[i].toFixed(0));
      S.trades.push({ t: c[i].t, side: 'vente', px, rate, why: why.join(', ') });
      S.inPos = false; S.cooldown = 4;
    } else if (!S.inPos && e20[i] > e50[i] && px > e20[i] && r[i] > 52) {
      why.push('tendance haussière (moyenne 20 au-dessus de la 50, prix au-dessus)', 'RSI ' + r[i].toFixed(0));
      S.trades.push({ t: c[i].t, side: 'achat', px, rate, why: why.join(', ') });
      S.inPos = true; S.cooldown = 4;
    }
  }
}
// --- Stratégie 2 : petites transactions (vend à chaque hausse de STEP $ US, rachète à chaque baisse de STEP $ US)
const STEP = 100;
try {
  const m = (await getJSON('https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=60'))
    .map(x => ({ t: x[0] * 1000, lo: x[1], hi: x[2] })).sort((a, b) => a.t - b.t);
  m.pop();
  if (!S.grid) S.grid = { step: STEP, inPos: true, ref: spot, lastT: m[m.length - 1].t, trades: [] };
  const G = S.grid;
  if (running) for (const k of m) {
    if (k.t <= G.lastT) continue;
    G.lastT = k.t;
    if (G.inPos && k.hi >= G.ref + G.step) { const px = G.ref + G.step; G.trades.push({ t: k.t, side: 'vente', px, rate, why: 'hausse de ' + G.step + ' $ US' }); G.inPos = false; G.ref = px; }
    else if (!G.inPos && k.lo <= G.ref - G.step) { const px = G.ref - G.step; G.trades.push({ t: k.t, side: 'achat', px, rate, why: 'baisse de ' + G.step + ' $ US' }); G.inPos = true; G.ref = px; }
  }
  if (G.trades.length > 5000) G.trades = G.trades.slice(-5000);
} catch (e) { console.log('grille:', e.message); }

S.equity.push({ t: now, px: spot });

// --- Notifications (ntfy) pour les nouveaux signaux
async function notify(title, message, tags) {
  try {
    await fetch('https://ntfy.sh', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ topic: NTFY_TOPIC, title, message, tags, click: APP, priority: 4 }) });
  } catch (e) { console.log('ntfy:', e.message); }
}
const usdFmt = n => Math.round(n).toLocaleString('fr-CA') + ' $ US';
for (const t of S.trades.slice(nT0)) {
  await notify((t.side === 'vente' ? 'VENDS' : 'ACHÈTE') + ' — bot Tendance (simulation)',
    `${t.side === 'vente' ? 'Vente' : 'Achat'} à ${usdFmt(t.px)}. Raison : ${t.why}.`, [t.side === 'vente' ? 'red_circle' : 'green_circle']);
}
if (S.grid) {
  const g = S.grid.trades.slice(nG0);
  if (g.length) {
    const v = g.filter(x => x.side === 'vente').length, a = g.length - v, l = g[g.length - 1];
    await notify('Bot Petites transactions (simulation)',
      `${v} vente${v > 1 ? 's' : ''}, ${a} achat${a > 1 ? 's' : ''} depuis 10 min. Dernier : ${l.side} à ${usdFmt(l.px)}.`, ['repeat']);
  }
}
if (!S.welcomed) { S.welcomed = true; await notify('Follow Your BTC : notifications activées', 'Tu recevras ici les signaux d\'achat et de vente du bot (simulation).', ['bell']); }
if (!running && !S.doneNotified) { S.doneNotified = true; await notify('Simulation de 5 jours terminée', 'Ouvre Follow Your BTC pour voir si le bot a battu le fait de garder tes BTC.', ['checkered_flag']); }
if (S.equity.length > 3000) S.equity = S.equity.filter((_, i) => i % 2 === 0);
const i = closes.length - 1;
S.last = { t: now, px: spot, rate, ema20: e20[i], ema50: e50[i], rsi: r[i], running };
S.rate = rate;
fs.writeFileSync(FILE, JSON.stringify(S));
console.log(running ? 'En cours' : 'Terminé', S.inPos ? 'en BTC' : 'en dollars', 'trades:', S.trades.length, 'prix:', spot);
