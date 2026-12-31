// Follow Your BTC — robot de trading SIMULÉ (aucun vrai argent, aucune connexion à un compte).
// Tourne sur GitHub Actions toutes les 10 minutes et écrit ses décisions dans bot-data/state.json.
// Stratégie « Patient » : il garde ou attend la plupart du temps, et n'agit que quand plusieurs signaux
// indépendants disent en même temps « creux probable » ou « sommet probable », et que le mouvement attendu
// rapporte nettement plus que les frais. Personne ne peut être certain d'un creux ou d'un sommet.
// L'app applique ensuite TA quantité, TES frais et TON coût pour calculer le résultat.
import fs from 'node:fs';

const FILE = process.argv[2] || 'state.json';
const NTFY_TOPIC = 'fybtc-0248632d0416e500'; // notifications: app ntfy, s'abonner à ce sujet
const APP = 'https://cedriereduquebec-bot.github.io/Follow-your-btc/#bot';
const DAYS = 14, VERSION = 2;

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
const sma = (arr, n) => arr.map((_, i) => i < n - 1 ? null : arr.slice(i - n + 1, i + 1).reduce((a, b) => a + b, 0) / n);
function stoch(arr, n = 14) { return arr.map((v, i) => { if (i < n) return 0.5; const w = arr.slice(i - n + 1, i + 1), lo = Math.min(...w), hi = Math.max(...w); return hi > lo ? (v - lo) / (hi - lo) : 0.5; }); }
function boll(arr, n = 20, k = 2.2) {
  return arr.map((_, i) => { if (i < n - 1) return null; const w = arr.slice(i - n + 1, i + 1), m = w.reduce((a, b) => a + b, 0) / n;
    const sd = Math.sqrt(w.reduce((a, b) => a + (b - m) ** 2, 0) / n); return { mid: m, up: m + k * sd, lo: m - k * sd }; });
}
const candles = async g => (await getJSON('https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=' + g))
  .map(x => ({ t: x[0] * 1000, lo: x[1], hi: x[2], open: x[3], close: x[4], vol: x[5] })).sort((a, b) => a.t - b.t);

let S = null;
try { S = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch {}

const h1 = await candles(3600); h1.pop();   // bougies d'une heure, la dernière n'est pas terminée
const h6 = await candles(21600); h6.pop();  // bougies de 6 heures (contexte)
let d1 = []; try { d1 = await candles(86400); } catch (e) { console.log('jour:', e.message); } // bougies d'un jour (MA 50 et 200 jours)
let rate = S?.rate || 1.38;
try { const j = await getJSON('https://api.coinbase.com/v2/exchange-rates?currency=USD'); rate = Number(j.data.rates.CAD) || rate; } catch {}
const spot = Number((await getJSON('https://api.coinbase.com/v2/prices/BTC-USD/spot')).data.amount);
const now = Date.now();

if (!S || S.version !== VERSION) { // remise à zéro : on garde le radar et les alertes du plan de vente
  const keep = S ? { radar: S.radar, planAlerts: S.planAlerts, welcomed: S.welcomed, px: S.px } : {};
  S = { version: VERSION, startedAt: now, endsAt: now + DAYS * 864e5, startPx: spot, startRate: rate, equity: [], ...keep,
        patient: { inPos: true, entry: spot, sellPx: 0, lastT: h1[h1.length - 1].t, lastTradeT: 0, trades: [] } };
  S.resetNotify = true;
  console.log('Remise à zéro à', spot);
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
// Pas d'achat dans les 2 heures qui précèdent une annonce macro majeure aux États-Unis (Fed, inflation, emploi)
const running = now < S.endsAt;
let CFG = { feePct: 1, marginPct: 0.3, minScore: 75, minGapH: 6 };
try { CFG = { ...CFG, ...JSON.parse(fs.readFileSync(new URL('./smart.json', import.meta.url), 'utf8')) }; } catch {}
const FEE = CFG.feePct / 100, NEED = 2 * FEE + CFG.marginPct / 100; // un aller-retour doit rapporter au moins ça
const C1 = h1.map(x => x.close), R1 = rsi(C1), B1 = boll(C1);
const C6 = h6.map(x => x.close), R6 = rsi(C6), E6a = ema(C6, 20), E6b = ema(C6, 50), S6a = sma(C6, 50), S6b = sma(C6, 200);
const M12 = ema(C1, 12), M26 = ema(C1, 26), MACD = M12.map((v, i) => v - M26[i]), SIG = ema(MACD, 9), HIST = MACD.map((v, i) => v - SIG[i]);
const SR = stoch(R1), V1 = h1.map(x => x.vol || 0);
const CD = d1.map(x => x.close), D50 = sma(CD, 50), D200 = sma(CD, 200);
const dMA = t => { let j = -1; for (let i = 0; i < d1.length; i++) if (d1[i].t <= t) j = i; return j >= 0 ? { ma50: D50[j], ma200: D200[j] } : {}; };
function ctx6(t) { let j = -1; for (let i = 0; i < h6.length; i++) if (h6[i].t + 216e5 <= t + 36e5) j = i; return j; }
function judge(i) {
  const k = h1[i], px = k.close, b = B1[i], j = ctx6(k.t), fng = S.radar?.fng?.value, mood = S.radar?.mood || 0;
  const w = h1.slice(Math.max(0, i - 167), i + 1), hi7 = Math.max(...w.map(x => x.hi)), lo7 = Math.min(...w.map(x => x.lo));
  const bot = [], top = [];
  // Creux probable
  if (b && px <= b.lo) bot.push(['Prix sous la bande basse de Bollinger', 25]);
  if (R1[i] <= 25) bot.push(['RSI 1 h ' + R1[i].toFixed(0) + ' : très survendu', 25]); else if (R1[i] < 30) bot.push(['RSI 1 h ' + R1[i].toFixed(0) + ' : survendu', 20]);
  if (j >= 0 && R6[j] < 35) bot.push(['RSI 6 h ' + R6[j].toFixed(0) + ' : survendu', 15]);
  if (fng != null && fng <= 25) bot.push(['Peur extrême (' + fng + ')', 15]);
  if (px <= hi7 * 0.92) bot.push(['Chute de ' + ((1 - px / hi7) * 100).toFixed(0) + ' % depuis le sommet de 7 jours', 10]);
  const upTurn = px > k.open && px > h1[i - 1].close && R1[i] > R1[i - 1];
  if (upTurn) bot.push(['Rebond confirmé (bougie verte, RSI qui remonte)', 20]);
  const D = dMA(k.t), mayer = D.ma200 ? px / D.ma200 : null;
  if (mayer && mayer <= 0.85) bot.push(['Prix ' + ((1 - mayer) * 100).toFixed(0) + ' % sous la moyenne 200 jours (zone d\'accumulation)', 10]);
  if (HIST[i] > HIST[i - 1] && HIST[i - 1] < 0 && HIST[i - 2] >= HIST[i - 1]) bot.push(['MACD 1 h qui se retourne à la hausse', 10]);
  if (SR[i] <= 0.1) bot.push(['RSI stochastique au plancher', 10]);
  const avgV = V1.slice(Math.max(0, i - 24), i).reduce((a, b) => a + b, 0) / Math.min(24, i);
  if (avgV && V1[i - 1] >= 2 * avgV && h1[i - 1].close < h1[i - 1].open) bot.push(['Volume de panique (capitulation)', 10]);
  if (j >= 1 && S6a[j] && S6b[j] && S6a[j] > S6b[j] && S6a[j - 1] <= S6b[j - 1]) bot.push(['Croisement doré MA 50 / MA 200 (6 h)', 10]);
  if (mood <= -5) bot.push(['Nouvelles très négatives', -15]);
  // Sommet probable
  if (b && px >= b.up) top.push(['Prix au-dessus de la bande haute de Bollinger', 25]);
  if (R1[i] >= 75) top.push(['RSI 1 h ' + R1[i].toFixed(0) + ' : très suracheté', 25]); else if (R1[i] > 70) top.push(['RSI 1 h ' + R1[i].toFixed(0) + ' : suracheté', 20]);
  if (j >= 0 && R6[j] > 65) top.push(['RSI 6 h ' + R6[j].toFixed(0) + ' : suracheté', 15]);
  if (fng != null && fng >= 70) top.push(['Avidité (' + fng + ')', 15]);
  if (px >= lo7 * 1.08) top.push(['Hausse de ' + ((px / lo7 - 1) * 100).toFixed(0) + ' % depuis le creux de 7 jours', 10]);
  const downTurn = px < k.open && px < h1[i - 1].close && R1[i] < R1[i - 1];
  if (downTurn) top.push(['Essoufflement confirmé (bougie rouge, RSI qui baisse)', 20]);
  if (mayer && mayer >= 2.4) top.push(['Prix à ' + mayer.toFixed(1) + ' fois la moyenne 200 jours (zone de sommet historique)', 15]);
  else if (mayer && mayer >= 1.6) top.push(['Prix ' + ((mayer - 1) * 100).toFixed(0) + ' % au-dessus de la moyenne 200 jours', 5]);
  if (HIST[i] < HIST[i - 1] && HIST[i - 1] > 0 && HIST[i - 2] <= HIST[i - 1]) top.push(['MACD 1 h qui se retourne à la baisse', 10]);
  if (SR[i] >= 0.9) top.push(['RSI stochastique au plafond', 10]);
  if (avgV && V1[i - 1] >= 2 * avgV && h1[i - 1].close > h1[i - 1].open) top.push(['Volume d\'euphorie', 10]);
  if (j >= 1 && S6a[j] && S6b[j] && S6a[j] < S6b[j] && S6a[j - 1] >= S6b[j - 1]) top.push(['Croisement de la mort MA 50 / MA 200 (6 h)', 10]);
  if (mood >= 5) top.push(['Nouvelles très positives', -15]);
  const info = [];
  if (D.ma50) info.push(['Prix ' + (px >= D.ma50 ? 'au-dessus' : 'sous') + ' la moyenne 50 jours (' + Math.round(D.ma50).toLocaleString('fr-CA') + ' $ US)', px >= D.ma50 ? 1 : -1]);
  if (D.ma200) info.push(['Prix ' + (px >= D.ma200 ? 'au-dessus' : 'sous') + ' la moyenne 200 jours (' + Math.round(D.ma200).toLocaleString('fr-CA') + ' $ US)', px >= D.ma200 ? 1 : -1]);
  if (D.ma50 && D.ma200) info.push([D.ma50 > D.ma200 ? 'MA 50 jours au-dessus de la MA 200 : marché haussier de fond' : 'MA 50 jours sous la MA 200 : marché baissier de fond', D.ma50 > D.ma200 ? 1 : -1]);
  info.push(['MACD 1 h ' + (HIST[i] >= 0 ? 'positif' : 'négatif'), HIST[i] >= 0 ? 1 : -1]);
  const sum = a => Math.max(0, Math.min(100, a.reduce((s, x) => s + x[1], 0)));
  const bull6 = j >= 0 && E6a[j] > E6b[j] && C6[j] > E6a[j];
  return { px, b, bot, top, info, botScore: sum(bot), topScore: sum(top), upTurn, downTurn, bull6,
           toMid: b ? Math.abs(b.mid / px - 1) : 0 };
}
const nP0 = S.patient.trades.length;
if (running) {
  const M = S.patient;
  for (let i = 60; i < h1.length; i++) {
    const k = h1[i]; if (k.t <= M.lastT) continue; M.lastT = k.t;
    const J = judge(i);
    const gapOk = k.t - M.lastTradeT >= CFG.minGapH * 36e5;
    const macro = (S.radar?.events || []).some(e => e.impact === 'High' && e.t > k.t && e.t - k.t < 2 * 36e5);
    const list = a => a.filter(x => x[1] > 0).map(x => x[0]).join(' · ');
    if (M.inPos) {
      const gain = J.px / M.entry - 1;
      if (gapOk && J.topScore >= CFG.minScore && J.downTurn && gain >= NEED && J.toMid >= NEED / 2) {
        M.trades.push({ t: k.t, side: 'vente', px: J.px, rate, score: J.topScore,
          why: `sommet probable (conviction ${J.topScore}/100), +${(gain * 100).toFixed(1)} % sur son achat, frais couverts. ${list(J.top)}` });
        M.inPos = false; M.sellPx = J.px; M.lastTradeT = k.t;
      }
    } else if (gapOk && !macro) {
      const locked = J.px <= M.sellPx * (1 - NEED);
      if (J.botScore >= CFG.minScore && J.upTurn && locked) {
        M.trades.push({ t: k.t, side: 'achat', px: J.px, rate, score: J.botScore,
          why: `creux probable (conviction ${J.botScore}/100), ${((1 - J.px / M.sellPx) * 100).toFixed(1)} % sous sa vente : plus de BTC qu'avant, frais payés. ${list(J.bot)}` });
        M.inPos = true; M.entry = J.px; M.lastTradeT = k.t;
      } else if (J.bull6 && J.px >= M.sellPx * 1.05) {
        M.trades.push({ t: k.t, side: 'achat', px: J.px, rate, score: 0,
          why: 'le marché repart nettement à la hausse (tendance 6 h haussière, 5 % au-dessus de sa vente) : il rachète pour ne pas rater la montée, quitte à perdre un peu' });
        M.inPos = true; M.entry = J.px; M.lastTradeT = k.t;
      }
    }
  }
  const J = judge(h1.length - 1);
  M.last = { botScore: J.botScore, topScore: J.topScore, bot: J.bot, top: J.top, info: J.info, rsi1: R1[R1.length - 1], needPct: NEED * 100, feePct: CFG.feePct,
             minScore: CFG.minScore, target: M.inPos ? M.entry * (1 + NEED) : null, rebuy: !M.inPos ? M.sellPx * (1 - NEED) : null,
             bandLo: J.b?.lo, bandUp: J.b?.up };
}
S.equity.push({ t: now, px: spot });

// --- Notifications (ntfy) pour les nouveaux signaux
async function notify(title, message, tags, priority = 4, click = APP) {
  try {
    await fetch('https://ntfy.sh', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ topic: NTFY_TOPIC, title, message, tags, click, priority }) });
  } catch (e) { console.log('ntfy:', e.message); }
}
const usdFmt = n => Math.round(n).toLocaleString('fr-CA') + ' $ US';
for (const t of S.patient.trades.slice(nP0)) {
  await notify((t.side === 'vente' ? 'VENDS' : 'ACHÈTE') + ' — bot Patient (simulation)',
    `${t.side === 'vente' ? 'Vente' : 'Achat'} à ${usdFmt(t.px)}. ${t.why}`, [t.side === 'vente' ? 'moneybag' : 'green_circle']);
}
if (process.env.TEST_NOTIFY) await notify('Test : alertes Follow Your BTC', 'Si tu vois ceci, tes alertes fonctionnent. Les signaux du bot et de ton plan de vente arriveront ici.', ['white_check_mark']);
if (S.resetNotify) { delete S.resetNotify; await notify('Bot remis à zéro : stratégie Patient', `Départ à ${usdFmt(spot)} pour ${DAYS} jours. Il agit seulement quand plusieurs signaux montrent un creux ou un sommet probable et que le gain dépasse les frais.`, ['hourglass']); }
// --- Alertes de marché (prix public seulement, aucun montant personnel)
try {
  const HOME = APP.replace('#bot', '#apercu');
  const X = S.px || (S.px = { k: Math.floor(spot / 1000), sent: {} });
  const day = new Date(now).toISOString().slice(0, 10), once = async (key, ...a) => { if (X.sent[key]) return; X.sent[key] = now; await notify(...a); };
  const ch24 = h1.length > 24 ? (spot / h1[h1.length - 24].close - 1) * 100 : 0;
  const pct = n => (n >= 0 ? '+' : '−') + Math.abs(n).toFixed(1).replace('.', ',') + ' %';
  // 1) Chaque mouvement de 1 000 $ US (nouveau millier franchi)
  if (Math.floor(spot / 1000) >= X.k + 1) {
    X.k = Math.floor(spot / 1000);
    await notify(`▲ BTC au-dessus de ${usdFmt(X.k * 1000)}`, `Prix : ${usdFmt(spot)} (${pct(ch24)} en 24 h).`, ['chart_with_upwards_trend'], 3, HOME);
  } else if (Math.ceil(spot / 1000) <= X.k - 1) {
    X.k = Math.ceil(spot / 1000);
    await notify(`▼ BTC sous ${usdFmt(X.k * 1000)}`, `Prix : ${usdFmt(spot)} (${pct(ch24)} en 24 h).`, ['chart_with_downwards_trend'], 3, HOME);
  }
  // 2) Mouvement fort sur 24 h (5 % et 10 %), une fois par jour et par sens
  for (const lim of [10, 5]) {
    if (ch24 >= lim) { await once(day + 'up' + lim, `Forte hausse : ${pct(ch24)} en 24 h`, `BTC à ${usdFmt(spot)}. Les grosses hausses attirent souvent de la volatilité : garde ton plan en tête.`, ['rocket'], 4, HOME); break; }
    if (ch24 <= -lim) { await once(day + 'dn' + lim, `Forte baisse : ${pct(ch24)} en 24 h`, `BTC à ${usdFmt(spot)}. Pas de panique : ton plan de vente ne dépend pas d'une journée.`, ['warning'], 4, HOME); break; }
  }
  // 3) Le prix franchit la moyenne 200 jours (signal de tendance de fond très suivi)
  const D = dMA(now);
  if (D.ma200) {
    const above = spot >= D.ma200;
    if (X.above200 != null && above !== X.above200)
      await notify(above ? 'BTC repasse au-dessus de sa moyenne 200 jours' : 'BTC passe sous sa moyenne 200 jours',
        `Prix ${usdFmt(spot)}, moyenne 200 jours ${usdFmt(D.ma200)}. ${above ? 'Historiquement, un signal que la tendance de fond redevient haussière.' : 'Historiquement, un signal de faiblesse de fond.'}`, [above ? 'green_circle' : 'red_circle'], 4, HOME);
    X.above200 = above;
  }
  // 4) Croisement MA 50 / MA 200 jours (croisement doré ou de la mort)
  if (D.ma50 && D.ma200) {
    const gold = D.ma50 > D.ma200;
    if (X.gold != null && gold !== X.gold)
      await notify(gold ? 'Croisement doré sur le BTC' : 'Croisement de la mort sur le BTC', `La moyenne 50 jours (${usdFmt(D.ma50)}) passe ${gold ? 'au-dessus' : 'sous'} la moyenne 200 jours (${usdFmt(D.ma200)}).`, ['bar_chart'], 4, HOME);
    X.gold = gold;
  }
  // 5) Peur ou avidité extrême (quand on y entre)
  const f = S.radar?.fng?.value;
  if (f != null) {
    const zone = f <= 15 ? 'peur' : f >= 80 ? 'avidite' : 'neutre';
    if (X.fz && zone !== X.fz && zone !== 'neutre')
      await notify(zone === 'peur' ? `Peur extrême sur le marché (${f}/100)` : `Avidité extrême sur le marché (${f}/100)`, zone === 'peur' ? 'Historiquement, les périodes de peur extrême sont plus proches des creux que des sommets.' : 'Historiquement, l\'avidité extrême arrive souvent près des sommets. Bon moment pour revoir ton plan de vente.', ['thermometer'], 3, HOME);
    X.fz = zone;
  }
  // 6) Annonce économique majeure aux États-Unis dans l'heure
  for (const e of S.radar?.events || []) {
    if (e.impact === 'High' && e.t > now && e.t - now <= 60 * 60e3)
      await once('ev' + e.t + e.title, `Dans moins d'une heure : ${e.title}`, `Annonce majeure aux États-Unis${e.forecast ? ' (prévu : ' + e.forecast + ')' : ''}. Le BTC bouge souvent fort à ce moment-là.`, ['calendar'], 3, HOME);
  }
  // 7) Le bot Patient s'approche d'une décision (60/100), une fois par montée
  const L = S.patient?.last;
  if (L) {
    for (const [k, v, lab] of [['wb', L.botScore, 'un creux probable (achat)'], ['wt', L.topScore, 'un sommet probable (vente)']]) {
      if (v >= 60 && !X[k]) { X[k] = 1; await notify(`Le bot Patient surveille ${lab}`, `Conviction ${v}/100. Il agit à ${L.minScore}/100. Prix : ${usdFmt(spot)}.`, ['eyes'], 3); }
      if (v < 40) X[k] = 0;
    }
  }
  for (const k of Object.keys(X.sent)) if (now - X.sent[k] > 10 * 864e5) delete X.sent[k];
} catch (e) { console.log('alertes marché:', e.message); }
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
if (!running && !S.doneNotified) { S.doneNotified = true; await notify(`Simulation de ${DAYS} jours terminée`, 'Ouvre Follow Your BTC pour voir si le bot a battu le fait de garder tes BTC.', ['checkered_flag']); }
if (S.equity.length > 3000) S.equity = S.equity.filter((_, i) => i % 2 === 0);
S.last = { t: now, px: spot, rate, running };
S.rate = rate;
fs.writeFileSync(FILE, JSON.stringify(S));
console.log(running ? 'En cours' : 'Terminé', S.patient.inPos ? 'en BTC' : 'en dollars', 'trades:', S.patient.trades.length, 'prix:', spot);
