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

// --- Radar du marché : peur et avidité, calendrier macro, nouvelles (rafraîchi aux 30 min)
const POS = ['etf inflow','inflows','approval','approved','adoption','rally','surge','soar','record high','all-time high','bullish','buys bitcoin','reserve','rate cut','cuts rates','accumulat'];
const NEG = ['hack','exploit','ban','lawsuit','sues','outflow','crash','plunge','sell-off','selloff','liquidat','bearish','fraud','collapse','rate hike','hikes rates','dump','fear'];
function score(t) { t = t.toLowerCase(); let s = 0; POS.forEach(k => { if (t.includes(k)) s++; }); NEG.forEach(k => { if (t.includes(k)) s--; }); return s; }
async function getText(u) { const r = await fetch(u, { headers: { 'User-Agent': 'Mozilla/5.0 follow-your-btc-bot' } }); if (!r.ok) throw new Error(u + ' ' + r.status); return r.text(); }
function rss(xml, source) {
  const out = [];
  for (const m of xml.matchAll(/<item[\s>][\s\S]*?<\/item>/g)) {
    const it = m[0], g = tag => { const x = it.match(new RegExp('<' + tag + '[^>]*>([\\s\\S]*?)<\\/' + tag + '>')); return x ? x[1].replace(/<!\[CDATA\[|\]\]>/g, '').replace(/<[^>]+>/g, '').trim() : ''; };
    const title = g('title').replace(/&amp;/g, '&').replace(/&#039;|&#39;/g, "'").replace(/&quot;/g, '"');
    const link = g('link'), date = Date.parse(g('pubDate')) || now;
    if (title) out.push({ title, link, source, date, score: score(title) });
  }
  return out;
}
const RS = S.radar || {};
if (!RS.t || now - RS.t > 30 * 60e3) {
  try { const j = await getJSON('https://api.alternative.me/fng/?limit=2'); RS.fng = { value: Number(j.data[0].value), label: j.data[0].value_classification, prev: Number(j.data[1].value) }; } catch (e) { console.log('fng', e.message); }
  try {
    const cal = await getJSON('https://nfs.faireconomy.media/ff_calendar_thisweek.json');
    RS.events = cal.filter(e => e.country === 'USD' && (e.impact === 'High' || e.impact === 'Medium'))
      .map(e => ({ t: Date.parse(e.date), title: e.title, impact: e.impact, forecast: e.forecast, previous: e.previous, actual: e.actual || '' }))
      .filter(e => e.t > now - 864e5).sort((a, b) => a.t - b.t).slice(0, 12);
  } catch (e) { console.log('calendrier', e.message); }
  let news = [];
  for (const [u, src] of [['https://www.coindesk.com/arc/outboundfeeds/rss/', 'CoinDesk'], ['https://cointelegraph.com/rss', 'Cointelegraph'], ['https://bitcoinmagazine.com/.rss/full/', 'Bitcoin Magazine'], ['https://decrypt.co/feed', 'Decrypt']]) {
    try { news = news.concat(rss(await getText(u), src)); } catch (e) { console.log('rss', src, e.message); }
  }
  { const seen = new Set(); news = news.filter(n => { const k = n.title.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; }); }
  news = news.filter(n => /bitcoin|btc|crypto|fed|etf|saylor|strategy|musk|trump|sec/i.test(n.title)).sort((a, b) => b.date - a.date).slice(0, 15);
  if (news.length) RS.news = news;
  const recent = (RS.news || []).filter(n => now - n.date < 12 * 36e5);
  RS.mood = recent.reduce((a, n) => a + n.score, 0);
  RS.t = now;
  S.radar = RS;
}
// Pas d'achat dans l'heure qui précède une annonce macro majeure aux États-Unis (Fed, inflation, emploi)
const bigSoon = (S.radar?.events || []).some(e => e.impact === 'High' && e.t > now && e.t - now < 60 * 60e3);

const running = now < S.endsAt;
const nT0 = S.trades.length, nG0 = S.grid ? S.grid.trades.length : 0, nS0 = S.smart ? S.smart.trades.length : 0;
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
    } else if (!S.inPos && e20[i] > e50[i] && px > e20[i] && r[i] > 52 && !(bigSoon && i === c.length - 1)) {
      if ((S.radar?.mood || 0) <= -3) why.push('malgré des nouvelles négatives');
      why.push('tendance haussière (moyenne 20 au-dessus de la 50, prix au-dessus)', 'RSI ' + r[i].toFixed(0));
      S.trades.push({ t: c[i].t, side: 'achat', px, rate, why: why.join(', ') });
      S.inPos = true; S.cooldown = 4;
    }
  }
}
// Bougies d'une minute (servent aux stratégies 2 et 3)
let m = [];
try {
  m = (await getJSON('https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=60'))
    .map(x => ({ t: x[0] * 1000, lo: x[1], hi: x[2], close: x[4] })).sort((a, b) => a.t - b.t);
  m.pop();
} catch (e) { console.log('bougies 1 min:', e.message); }
// --- Stratégie 2 : petites transactions (vend à chaque hausse de STEP $ US, rachète à chaque baisse de STEP $ US)
const STEP = 100;
if (m.length) {
  if (!S.grid) S.grid = { step: STEP, inPos: true, ref: spot, lastT: m[m.length - 1].t, trades: [] };
  const G = S.grid;
  if (running) for (const k of m) {
    if (k.t <= G.lastT) continue;
    G.lastT = k.t;
    if (G.inPos && k.hi >= G.ref + G.step) { const px = G.ref + G.step; G.trades.push({ t: k.t, side: 'vente', px, rate, why: 'hausse de ' + G.step + ' $ US' }); G.inPos = false; G.ref = px; }
    else if (!G.inPos && k.lo <= G.ref - G.step) { const px = G.ref - G.step; G.trades.push({ t: k.t, side: 'achat', px, rate, why: 'baisse de ' + G.step + ' $ US' }); G.inPos = true; G.ref = px; }
  }
  if (G.trades.length > 5000) G.trades = G.trades.slice(-5000);
}

// --- Stratégie 3 : intelligente.
// Combine tendance, élan (RSI), volatilité, peur et avidité, ton des nouvelles et annonces macro.
// Règle d'or : elle ne vend JAMAIS à perte. Elle vend dès que le gain couvre les frais (aller-retour) plus une marge,
// et laisse courir avec un petit stop suiveur si le marché est fort. Elle ne rachète que si ça vaut les frais.
let CFG = { feePct: 1, marginPct: 0.3 };
try { CFG = { ...CFG, ...JSON.parse(fs.readFileSync(new URL('./smart.json', import.meta.url), 'utf8')) }; } catch {}
const FEE = CFG.feePct / 100, NEED = 2 * FEE + CFG.marginPct / 100; // gain minimum pour que l'aller-retour rapporte
function volAt(j) { // mouvement moyen d'une bougie de 15 min, en %
  let s = 0, n = 0; for (let k = Math.max(1, j - 13); k <= j; k++) { s += Math.abs(closes[k] / closes[k - 1] - 1); n++; } return n ? s / n : 0;
}
function scoreAt(j) {
  const p = [], px = closes[j], fng = S.radar?.fng?.value, mood = S.radar?.mood || 0;
  if (e20[j] > e50[j]) p.push(['Tendance haussière', 1]); else p.push(['Tendance baissière', -1]);
  if (px > e20[j]) p.push(['Prix au-dessus de sa moyenne', 1]); else p.push(['Prix sous sa moyenne', -1]);
  if (r[j] > 75) p.push(['RSI ' + r[j].toFixed(0) + ' : surchauffe', -1]);
  else if (r[j] < 30) p.push(['RSI ' + r[j].toFixed(0) + ' : survendu, rebond possible', 1]);
  else if (r[j] >= 52 && r[j] > r[j - 1]) p.push(['RSI ' + r[j].toFixed(0) + ' en hausse', 1]);
  else if (r[j] <= 45 && r[j] < r[j - 1]) p.push(['RSI ' + r[j].toFixed(0) + ' en baisse', -1]);
  if (fng != null && fng <= 20) p.push(['Peur extrême (' + fng + ') : souvent proche d\'un creux', 1]);
  else if (fng != null && fng >= 80) p.push(['Avidité extrême (' + fng + ') : souvent proche d\'un sommet', -1]);
  if (mood >= 2) p.push(['Nouvelles positives', 1]); else if (mood <= -3) p.push(['Nouvelles négatives', -1]);
  return { score: p.reduce((a, x) => a + x[1], 0), parts: p };
}
if (m.length && closes.length > 60) {
  if (!S.smart) {
    const t0 = Math.max(S.startedAt, m[0].t - 1);
    const k0 = m.find(k => k.t >= t0);
    S.smart = { inPos: true, entry: k0 ? k0.close : spot, armed: false, peak: 0, sellPx: 0, outSince: 0, lastT: t0, trades: [] };
  }
  const M = S.smart;
  let j = 0;
  if (running) for (const k of m) {
    if (k.t <= M.lastT) continue;
    M.lastT = k.t;
    while (j + 1 < c.length && c[j + 1].t + 900e3 <= k.t) j++; // dernière bougie de 15 min terminée
    if (j < 55) continue;
    const { score, parts } = scoreAt(j), vol = volAt(j), trail = Math.max(0.004, vol);
    const macro = (S.radar?.events || []).some(e => e.impact === 'High' && e.t > k.t && e.t - k.t < 60 * 60e3);
    const sum = parts.map(x => (x[1] > 0 ? '+ ' : '− ') + x[0]).join(' · ');
    if (M.inPos) {
      const target = M.entry * (1 + NEED);
      if (!M.armed && k.hi >= target) {
        if (score >= 2) { M.armed = true; M.peak = k.hi; }  // marché fort : on laisse courir, gain minimum verrouillé
        else { M.trades.push({ t: k.t, side: 'vente', px: target, rate, why: `gain net atteint (+${(NEED * 100).toFixed(1)} % sur l'achat à ${Math.round(M.entry)} $ US, frais payés). ${sum}` });
               M.inPos = false; M.sellPx = target; M.outSince = k.t; }
      } else if (M.armed) {
        M.peak = Math.max(M.peak, k.hi);
        const stop = Math.max(target, M.peak * (1 - trail));
        if (k.lo <= stop || score <= 0) {
          const px = k.lo <= stop ? stop : Math.max(target, k.close);
          M.trades.push({ t: k.t, side: 'vente', px, rate, why: `prise de profit après avoir laissé courir (sommet ${Math.round(M.peak)} $ US, +${((px / M.entry - 1) * 100).toFixed(1)} % sur l'achat). ${sum}` });
          M.inPos = false; M.armed = false; M.sellPx = px; M.outSince = k.t;
        }
      }
    } else if (!macro) {
      const px = k.close, dip = px <= M.sellPx * (1 - NEED);
      const strong = score >= 3 && vol * 6 > NEED;           // le mouvement attendu vaut les frais
      const late = k.t - M.outSince > 24 * 36e5 && score >= 2; // dehors depuis 24 h et le marché repart
      if (dip || strong || late) { // dip : le gain est verrouillé dès que le rachat couvre les frais
        const why = dip ? `rachat ${((1 - px / M.sellPx) * 100).toFixed(1)} % sous la vente : l'aller-retour a rapporté plus que les frais`
          : strong ? 'tendance forte, pour ne pas rater la hausse' : 'dehors depuis 24 h et le marché repart';
        M.trades.push({ t: k.t, side: 'achat', px, rate, why: why + '. ' + sum });
        M.inPos = true; M.entry = px; M.armed = false; M.peak = 0;
      }
    }
  }
  const jl = c.length - 1, sc = scoreAt(jl);
  M.last = { score: sc.score, parts: sc.parts, vol: volAt(jl), needPct: NEED * 100, feePct: CFG.feePct,
             target: M.inPos ? M.entry * (1 + NEED) : null, rebuy: !M.inPos ? M.sellPx * (1 - NEED) : null };
}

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
for (const t of (S.smart?.trades || []).slice(nS0)) {
  await notify((t.side === 'vente' ? 'VENDS' : 'ACHÈTE') + ' — bot Intelligent (simulation)',
    `${t.side === 'vente' ? 'Vente' : 'Achat'} à ${usdFmt(t.px)}. ${t.why}`, [t.side === 'vente' ? 'moneybag' : 'green_circle']);
}
if (S.grid) {
  const g = S.grid.trades.slice(nG0);
  if (g.length) {
    const v = g.filter(x => x.side === 'vente').length, a = g.length - v, l = g[g.length - 1];
    await notify('Bot Petites transactions (simulation)',
      `${v} vente${v > 1 ? 's' : ''}, ${a} achat${a > 1 ? 's' : ''} depuis 10 min. Dernier : ${l.side} à ${usdFmt(l.px)}.`, ['repeat']);
  }
}
// --- Plan de sortie (vraies alertes sur le vrai prix, pas une simulation)
try {
  const plan = JSON.parse(fs.readFileSync(new URL('./plan.json', import.meta.url), 'utf8'));
  const pc = spot * rate, A = S.planAlerts || (S.planAlerts = { fired: {}, peak: 0 });
  const cad = n => Math.round(n).toLocaleString('fr-CA') + ' $ CA';
  const fire = async (key, title, msg, tags) => { if (A.fired[key]) return; A.fired[key] = now; await notify(title, msg, tags); };
  const lvl = t => t.usd ? t.usd * rate : t.cad;           // palier en $ CA
  const show = t => t.usd ? usdFmt(t.usd) + ' (' + cad(t.usd * rate) + ')' : cad(t.cad) + ' (' + usdFmt(t.cad / rate) + ')';
  const first = plan.tranches[0];
  for (const p of [...plan.nearPct].sort((x, y) => x - y)) {
    if (pc < lvl(first) && pc >= lvl(first) * (1 - p / 100)) {
      plan.nearPct.filter(q => q > p).forEach(q => { A.fired['near' + q] = A.fired['near' + q] || now; });
      await fire('near' + p, `Ton premier palier de vente approche (${p} %)`, `BTC à ${usdFmt(spot)} (${cad(pc)}). Premier palier : ${show(first)}. Prépare-toi.`, ['eyes']);
    }
  }
  for (const t of plan.tranches) {
    if (pc >= lvl(t)) await fire(t.id, `VENDS ${t.part} — ${t.label}`, `BTC à ${usdFmt(spot)} (${cad(pc)}). Ton plan : vendre ${t.part} de tes BTC à partir de ${show(t)}. Fais-le sur ta plateforme.`, ['moneybag']);
  }
  if (A.fired[first.id] && pc < lvl(first)) await fire('back', 'Tu redescends sous ton seuil', `BTC à ${usdFmt(spot)}, sous ton premier palier (${show(first)}). Si tu n'as pas vendu ta première tranche, c'est ton dernier rappel.`, ['warning']);
  if (A.fired[plan.trailAfter || first.id]) {
    A.peak = Math.max(A.peak || 0, spot);
    if (spot <= A.peak * (1 - plan.trailPct / 100)) await fire('trail' + Math.round(A.peak), `Recul de ${plan.trailPct} % depuis le sommet : VENDS le reste`, `Le BTC est passé de ${usdFmt(A.peak)} à ${usdFmt(spot)}. Ton plan dit de vendre ce qui reste pour protéger tes gains.`, ['rotating_light']);
  }
  for (const d of plan.dates || []) {
    if (now >= Date.parse(d.date + 'T14:00:00Z')) await fire(d.id, d.title, d.msg, ['calendar']);
  }
  A.lastCad = pc; A.plan = plan;
} catch (e) { console.log('plan:', e.message); }
if (!S.welcomed) { S.welcomed = true; await notify('Follow Your BTC : notifications activées', 'Tu recevras ici les signaux d\'achat et de vente du bot (simulation).', ['bell']); }
if (!running && !S.doneNotified) { S.doneNotified = true; await notify('Simulation de 5 jours terminée', 'Ouvre Follow Your BTC pour voir si le bot a battu le fait de garder tes BTC.', ['checkered_flag']); }
if (S.equity.length > 3000) S.equity = S.equity.filter((_, i) => i % 2 === 0);
const i = closes.length - 1;
S.last = { t: now, px: spot, rate, ema20: e20[i], ema50: e50[i], rsi: r[i], running };
S.rate = rate;
fs.writeFileSync(FILE, JSON.stringify(S));
console.log(running ? 'En cours' : 'Terminé', S.inPos ? 'en BTC' : 'en dollars', 'trades:', S.trades.length, 'prix:', spot);
