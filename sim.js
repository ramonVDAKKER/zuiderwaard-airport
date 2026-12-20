/* Simulatiekern Zuiderwaard Airport.
   Wachtrijmodel per kwartier voor drie vertrekfilters. Geen DOM: draait in de browser en in Node.
   Alle getallen zijn gestileerd en niet gekalibreerd op een echte luchthaven. */
(function (root) {
  'use strict';

  const T = 72;            // kwartieren, 04:00 - 22:00
  const START_MIN = 240;   // 04:00
  const NB = 9;            // planblokken (dagdelen) van 2 uur
  const BLOCK = 8;         // kwartieren per blok
  const FILTERS = [
    { id: '1', name: 'Vertrekfilter 1', max: 16 },
    { id: '2', name: 'Vertrekfilter 2', max: 20 },
    { id: '3', name: 'Vertrekfilter 3', max: 18 },
  ];
  const NF = FILTERS.length;

  const P = {
    capPerLane: 40,        // passagiers per security lane per kwartier
    laneHour: 180,         // euro per lane-uur, 8 weken vooruit ingepland
    d3Factor: 1.5,         // bijplannen op D-3
    adhocFactor: 2.5,      // ad hoc bijschakelen op de dag
    adhocSize: 2,          // lanes per ad-hocinzet
    adhocLead: 2,          // kwartieren tot de ad-hoclanes open zijn
    adhocLen: 8,           // kwartieren dat ze open blijven
    adhocMax: 4,           // maximaal aantal keer per dag
    norm: 10,              // wachttijdnorm in minuten
    waitEuro: 1,           // euro per passagier per minuut boven de norm
    severe: 30,            // minuten waarboven het echt misgaat
    severeEuro: 1,         // extra euro per passagier per minuut boven 'severe'
    waitCap: 60,           // boven deze wachttijd lopen de kosten per passagier niet verder op
    rerouteEuro: 1,        // euro per omgeleide passagier (extra lopen)
    slotEuro: 0.25,        // euro per passagier met een time slot
    fbMax: 0.3,            // maximaal aandeel dat zich laat omleiden
    fbOn: 4,               // regel: omleiden vanaf deze wachttijd (minuten) bij het drukste filter
    fbFill: 0.92,          // geplande flow balancing vult de capaciteit tot dit aandeel
    odShare: 0.6,          // aandeel passagiers dat hier de reis begint en door een vertrekfilter gaat
    lfMean: 0.85, lfDaySd: 0.07, lfFlightSd: 0.07,
    lfBlockSd: 0.06, lfBlockRho: 0.5,     // bezetting per dagdeel, met samenhang tussen opeenvolgende dagdelen
    lfFilterSd: 0.04,                     // bezetting per vertrekfilter
    shiftDaySd: 0.9, shiftFilterSd: 0.3,  // aankomstmoment, in kwartieren
    shiftBlockSd: 0.5, shiftBlockRho: 0.5,
    noiseDisp: 2.5,
    pWeather: 0.25, pGate: 0.30, pOutage: 0.30,
    gateLen: 4, gateMax: 14, // een gatewissel raakt vluchten binnen een uur, hooguit veertien
    slotFill: 0.92,        // time slots vullen de geplande capaciteit tot dit aandeel
  };

  // show-up: aandeel passagiers dat k kwartieren voor vertrek bij security aankomt
  const SHOWUP = { 3: .03, 4: .07, 5: .12, 6: .17, 7: .19, 8: .16, 9: .12, 10: .08, 11: .04, 12: .02 };

  function rng32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function normal(r) {
    let u = 0; while (u === 0) u = r();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * r());
  }
  const zeros = () => Array.from({ length: NF }, () => new Array(T).fill(0));
  const clock = t => {
    const m = START_MIN + t * 15;
    return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
  };
  function ar1(r, n, sd, rho) {
    const out = new Array(n); let e = sd * normal(r);
    for (let i = 0; i < n; i++) { if (i) e = rho * e + Math.sqrt(1 - rho * rho) * sd * normal(r); out[i] = e; }
    return out;
  }

  /* Vast vluchtschema: drie golven, elk vertrekfilter een eigen zwaartepunt. */
  const SCHEDULE = (function () {
    const r = rng32(20261220);
    const flights = [];
    const g = (t, mu, sd) => Math.exp(-0.5 * ((t - mu) / sd) ** 2);
    for (let d = 12; d <= 75; d++) {
      const morning = g(d, 14, 4), midday = g(d, 34, 6), evening = g(d, 56, 5);
      const lam = 5.55 * (0.9 + 2.6 * morning + 1.3 * midday + 2.1 * evening);
      let n = Math.floor(lam); if (r() < lam - n) n++;
      for (let i = 0; i < n; i++) {
        const w1 = 0.30 + 0.16 * morning - 0.06 * midday;
        const w2 = 0.36 - 0.08 * morning + 0.14 * midday - 0.06 * evening;
        const u = r();
        const filter = u < w1 ? 0 : u < w1 + w2 ? 1 : 2;
        const v = r();
        const seats = v < 0.2 ? 100 + Math.floor(r() * 31) : v < 0.9 ? 150 + Math.floor(r() * 41) : 280 + Math.floor(r() * 71);
        flights.push({ dep: d, filter, seats });
      }
    }
    return flights;
  })();
  const NDB = Math.floor(75 / BLOCK) + 1;   // dagdelen waarin vluchten vertrekken

  /* Eén mogelijke dag. cond = wat op D-3 al bekend is (bezetting) en de kans op slecht weer. */
  function makeScenario(seed, cond) {
    const r = rng32(seed);
    let dayLF = Math.exp(P.lfDaySd * normal(r));
    let weather = r() < P.pWeather;
    const sigU = r();
    let blockLF = ar1(r, NDB, P.lfBlockSd, P.lfBlockRho);
    let filterLF = FILTERS.map(() => P.lfFilterSd * normal(r));
    if (cond) {
      if (cond.dayLF != null) dayLF = cond.dayLF * Math.exp(0.015 * normal(r));
      if (cond.blockLF) blockLF = cond.blockLF;
      if (cond.filterLF) filterLF = cond.filterLF;
      if (cond.pWeather != null) weather = r() < cond.pWeather;
    }
    // D-3-signaal: weerbericht dat vaak, maar niet altijd klopt
    const signalHigh = weather ? sigU < 0.75 : sigU < 0.20;
    const dayShift = P.shiftDaySd * normal(r);
    const filterShift = FILTERS.map(() => P.shiftFilterSd * normal(r));
    const blockShift = ar1(r, NDB, P.shiftBlockSd, P.shiftBlockRho);
    const events = [];

    let wx = null;
    if (weather) {
      const s = 8 + Math.floor(r() * 45), len = 8 + Math.floor(r() * 5);
      wx = { s, e: s + len };
      events.push({ t: Math.max(0, s - 14), kind: 'weer',
        text: `Slecht weer tussen ${clock(Math.min(T, s))} en ${clock(Math.min(T, s + len))}: vertrekken lopen 30 tot 90 minuten vertraging op. Passagiers komen later en meer gebundeld.` });
    }
    let gate = null;
    if (r() < P.pGate) {
      const g0 = 10 + Math.floor(r() * 47), from = Math.floor(r() * NF);
      let to = Math.floor(r() * (NF - 1)); if (to >= from) to++;
      gate = { g0, g1: g0 + P.gateLen, from, to };
    } else { r(); r(); r(); }
    let outage = null;
    if (r() < P.pOutage) {
      const f = Math.floor(r() * NF), s = 8 + Math.floor(r() * 53), len = 4 + Math.floor(r() * 5);
      const lanes = 2 + Math.floor(r() * 3);
      outage = { f, s, e: s + len, lanes };
      events.push({ t: s, kind: 'storing',
        text: `Storing bij ${FILTERS[f].name}: ${lanes} security lanes buiten gebruik tot ${clock(Math.min(T, s + len))}.` });
    } else { r(); r(); r(); r(); }

    const raw = zeros(), slot = zeros();
    let moved = 0;
    const put = (arr, f, x, n) => {
      const lo = Math.floor(x), fr = x - lo;
      const a = Math.min(T - 1, Math.max(0, lo)), b = Math.min(T - 1, Math.max(0, lo + 1));
      arr[f][a] += n * (1 - fr); arr[f][b] += n * fr;
    };
    for (const fl of SCHEDULE) {
      const db = Math.floor(fl.dep / BLOCK);
      const lf = P.lfMean * dayLF * Math.exp(blockLF[db] + filterLF[fl.filter] + P.lfFlightSd * normal(r));
      const pax = Math.min(fl.seats, fl.seats * lf) * P.odShare;
      const delay = wx && fl.dep >= wx.s && fl.dep < wx.e ? 2 + Math.floor(r() * 5) : (r(), 0);
      let f = fl.filter;
      if (gate && moved < P.gateMax && fl.filter === gate.from && fl.dep >= gate.g0 && fl.dep < gate.g1) { f = gate.to; moved++; }
      const sh = dayShift + filterShift[fl.filter] + blockShift[db] + 0.6 * delay;
      for (const k in SHOWUP) {
        put(raw, f, fl.dep - k + sh, pax * SHOWUP[k]);
        put(slot, f, fl.dep - k, pax * SHOWUP[k]);
      }
    }
    if (gate && moved > 0) {
      events.push({ t: Math.max(0, gate.g0 - 14), kind: 'gate',
        text: `Gatewissel: ${moved} ${moved === 1 ? 'vlucht' : 'vluchten'} met vertrek rond ${clock(Math.min(T, gate.g0))} ${moved === 1 ? 'krijgt' : 'krijgen'} een gate aan de andere kant van de terminal. Die passagiers gaan nu door ${FILTERS[gate.to].name} in plaats van ${FILTERS[gate.from].name}.` });
    }
    const z = zeros();
    for (let f = 0; f < NF; f++) for (let t = 0; t < T; t++) z[f][t] = normal(r);
    events.sort((a, b) => a.t - b.t);
    return { seed, dayLF, blockLF, filterLF, weather, signalHigh, raw, slot, z, outage, events };
  }

  /* Time slots (D-3): een aandeel van de passagiers krijgt een tijdstip toegewezen.
     Wie in een kwartier valt waar het plan te krap is, wordt naar een kwartier met ruimte gestuurd:
     liefst eerder, hooguit een kwartier later. Het plan bepaalt dus hoeveel time slots opleveren. */
  function slotProfile(scn, slots, plan, extra) {
    const out = zeros();
    for (let f = 0; f < NF; f++) {
      const base = scn.slot[f], head = new Array(T);
      for (let t = 0; t < T; t++) {
        const b = Math.floor(t / BLOCK);
        const cap = (plan[f][b] + (extra ? extra[f][b] : 0)) * P.capPerLane * P.slotFill;
        head[t] = Math.max(0, cap - (1 - slots) * base[t]);
      }
      for (let t = 0; t < T; t++) {
        let m = slots * base[t];
        const here = Math.min(m, head[t]); out[f][t] += here; head[t] -= here; m -= here;
        for (const o of [-1, 1, -2, -3, -4, -5, -6]) {
          if (m <= 0.01) break;
          const u = t + o; if (u < 0 || u >= T) continue;
          const x = Math.min(m, head[u]); out[f][u] += x; head[u] -= x; m -= x;
        }
        out[f][t] += m;
      }
    }
    return out;
  }

  /* Werkelijke instroom per vertrekfilter per kwartier. Zonder time slots is dit de natuurlijke vraag. */
  function arrivals(scn, slots, plan, extra) {
    if (!slots && scn._a0) return scn._a0;
    const a = zeros();
    const sp = slots > 0 && plan ? slotProfile(scn, slots, plan, extra) : null;
    for (let f = 0; f < NF; f++) for (let t = 0; t < T; t++) {
      const base = sp ? (1 - slots) * scn.raw[f][t] + sp[f][t] : scn.raw[f][t];
      a[f][t] = Math.max(0, Math.round(base + Math.sqrt(P.noiseDisp * base) * scn.z[f][t]));
    }
    if (!slots) scn._a0 = a;
    return a;
  }

  /* Verwachting en percentielen per filter per kwartier uit een verzameling dagen (n x NF x T). */
  function stats(days) {
    const n = days.length;
    const cols = Array.from({ length: NF }, (_, f) => Array.from({ length: T }, (_, t) => {
      const s = new Float64Array(n); for (let i = 0; i < n; i++) s[i] = days[i][f][t]; return s.sort();
    }));
    const mean = zeros();
    for (let f = 0; f < NF; f++) for (let t = 0; t < T; t++) { let m = 0; for (const v of cols[f][t]) m += v; mean[f][t] = m / n; }
    const q = p => {
      const out = zeros(), idx = Math.min(n - 1, Math.max(0, Math.round(p * (n - 1))));
      for (let f = 0; f < NF; f++) for (let t = 0; t < T; t++) out[f][t] = cols[f][t][idx];
      return out;
    };
    return { mean, q };
  }
  function forecast(n, seed0, cond, slots, plan, extra) {
    const days = [];
    for (let i = 0; i < n; i++) days.push(arrivals(makeScenario(seed0 + i * 7919, cond), slots || 0, plan, extra));
    return stats(days);
  }

  /* Plan: lanes per filter per blok, genoeg voor de hoogste vraag in het blok volgens 'series'. */
  function planFor(series) {
    return FILTERS.map((F, f) => Array.from({ length: NB }, (_, b) => {
      let mx = 0; for (let t = b * BLOCK; t < (b + 1) * BLOCK; t++) mx = Math.max(mx, series[f][t]);
      return Math.min(F.max, mx < 1 ? 0 : Math.max(1, Math.ceil(mx / P.capPerLane)));
    }));
  }
  const emptyPlan = () => FILTERS.map(() => new Array(NB).fill(0));
  const laneBlocks = plan => plan.reduce((s, row) => s + row.reduce((a, b) => a + b, 0), 0);
  const planCost = plan => laneBlocks(plan) * 2 * P.laneHour;

  /* Een dag die per kwartier vooruit gezet wordt. Het spel en de Monte Carlo gebruiken dezelfde code. */
  function createDay(scn, plan, opts) {
    opts = opts || {};
    const slots = opts.slots || 0, extra = opts.extra || emptyPlan();
    const arr = arrivals(scn, slots, plan, extra);
    let totalPax = 0; for (let f = 0; f < NF; f++) for (let t = 0; t < T; t++) totalPax += arr[f][t];
    const d = {
      t: 0, done: false, arr, scn, plan, extra, slots,
      q: new Array(NF).fill(0), wait: new Array(NF).fill(0),
      fb: FILTERS.map(() => ({ to: -1, share: 0 })),
      adhoc: [], adhocUsed: 0,
      hist: { q: zeros(), wait: zeros(), inflow: zeros(), cap: zeros(), out: zeros(), inn: zeros() },
      cost: { plan: planCost(plan), d3: planCost(extra) * P.d3Factor, adhoc: 0,
        slots: slots * totalPax * P.slotEuro, reroute: 0, wait: 0, severe: 0 },
      pax: 0, paxOver: 0, paxSevere: 0, maxWait: 0, rerouted: 0,
    };
    d.lanes = function (f, t) {
      const b = Math.min(NB - 1, Math.floor(t / BLOCK));
      let n = plan[f][b] + extra[f][b];
      for (const a of d.adhoc) if (a.f === f && t >= a.s && t < a.e) n += a.n;
      const o = scn.outage;
      if (o && o.f === f && t >= o.s && t < o.e) n = Math.max(Math.min(n, 1), n - o.lanes);
      return Math.max(0, n);
    };
    d.outageNow = (f, t) => { const o = scn.outage; return o && o.f === f && t >= o.s && t < o.e ? o.lanes : 0; };
    d.canAdhoc = () => !d.done && d.adhocUsed < P.adhocMax && d.t + P.adhocLead < T;
    d.addAdhoc = function (f) {
      if (!d.canAdhoc()) return false;
      const s = d.t + P.adhocLead, e = Math.min(T, s + P.adhocLen);
      d.adhoc.push({ f, s, e, n: P.adhocSize }); d.adhocUsed++;
      d.cost.adhoc += P.adhocSize * (e - s) / 4 * P.laneHour * P.adhocFactor;
      return true;
    };
    d.step = function () {
      if (d.done) return;
      const t = d.t, inflow = new Array(NF).fill(0);
      for (let f = 0; f < NF; f++) {
        const a = arr[f][t], fb = d.fb[f];
        let mv = 0;
        if (fb.to >= 0 && fb.to !== f && fb.share > 0) mv = Math.round(a * Math.min(P.fbMax, fb.share));
        inflow[f] += a - mv;
        if (mv) { inflow[fb.to] += mv; d.rerouted += mv; d.cost.reroute += mv * P.rerouteEuro; d.hist.out[f][t] = mv; d.hist.inn[fb.to][t] += mv; }
      }
      for (let f = 0; f < NF; f++) {
        const cap = d.lanes(f, t) * P.capPerLane;
        const q = Math.max(0, d.q[f] + inflow[f] - cap);
        const w = q === 0 ? 0 : cap > 0 ? Math.min(90, q / cap * 15) : 90;
        d.q[f] = q; d.wait[f] = w;
        d.hist.q[f][t] = q; d.hist.wait[f][t] = w; d.hist.inflow[f][t] = inflow[f]; d.hist.cap[f][t] = cap;
        d.pax += inflow[f];
        const wc = Math.min(w, P.waitCap);
        if (w > P.norm) { d.paxOver += inflow[f]; d.cost.wait += inflow[f] * (wc - P.norm) * P.waitEuro; }
        if (w > P.severe) { d.paxSevere += inflow[f]; d.cost.severe += inflow[f] * (wc - P.severe) * P.severeEuro; }
        if (inflow[f] > 0 && w > d.maxWait) d.maxWait = w;
      }
      d.t++; if (d.t >= T) d.done = true;
    };
    d.total = () => { const c = d.cost; return c.plan + c.d3 + c.adhoc + c.slots + c.reroute + c.wait + c.severe; };
    d.summary = () => ({ total: d.total(), cost: Object.assign({}, d.cost), pax: d.pax,
      within: d.pax ? 1 - d.paxOver / d.pax : 1, maxWait: d.maxWait, rerouted: d.rerouted, adhoc: d.adhocUsed });
    return d;
  }

  /* Vaste regel voor flow balancing, op basis van de wachttijden van het vorige kwartier:
     als het drukste filter boven fbOn minuten zit en het rustigste minder dan de helft daarvan,
     gaat 15% van de instroom naar het rustigste filter, en 30% zodra de norm overschreden is. */
  function balanceAdvice(d) {
    let hi = 0, lo = 0;
    for (let f = 1; f < NF; f++) { if (d.wait[f] > d.wait[hi]) hi = f; if (d.wait[f] < d.wait[lo]) lo = f; }
    if (hi !== lo && d.wait[hi] > P.fbOn && d.wait[lo] < d.wait[hi] / 2) return { from: hi, to: lo, share: d.wait[hi] > P.norm ? 0.3 : 0.15 };
    return null;
  }
  /* Geplande flow balancing: uit forecast en capaciteit volgt vooraf per kwartier een omleidschema.
     Waar de verwachte vraag boven fbFill x capaciteit uitkomt, gaat het overschot (hooguit fbMax van
     de instroom) naar het filter met de meeste ruimte, voor zover daar ruimte is. */
  function plannedFB(mean, plan, extra) {
    const sched = FILTERS.map(() => Array.from({ length: T }, () => ({ to: -1, share: 0, pax: 0 })));
    for (let t = 0; t < T; t++) {
      const b = Math.floor(t / BLOCK);
      const head = FILTERS.map((_, f) => (plan[f][b] + (extra ? extra[f][b] : 0)) * P.capPerLane * P.fbFill - mean[f][t]);
      for (let f = 0; f < NF; f++) {
        if (head[f] >= 0 || mean[f][t] < 1) continue;
        let g = -1; for (let k = 0; k < NF; k++) if (k !== f && head[k] > 0 && (g < 0 || head[k] > head[g])) g = k;
        if (g < 0) continue;
        const m = Math.min(-head[f], P.fbMax * mean[f][t], head[g]);
        if (m < 5) continue;
        sched[f][t] = { to: g, share: m / mean[f][t], pax: m }; head[g] -= m; head[f] += m;
      }
    }
    return sched;
  }
  const applySched = (mean, sched) => mean.map((row, f) => row.map((v, t) => {
    let x = v - sched[f][t].pax; for (let k = 0; k < NF; k++) if (sched[k][t].to === f) x += sched[k][t].pax; return x;
  }));
  /* Geintegreerd plan: eerst het omleidschema tegen de fysieke maxima, dan lanes voor de vraag na omleiden. */
  function integratedPlan(mean) {
    const maxPlan = FILTERS.map(F => new Array(NB).fill(F.max));
    return planFor(applySched(mean, plannedFB(mean, maxPlan)));
  }

  /* Automatische piloot: het geplande schema, aangevuld met de reactieve regel. */
  function applyPolicy(d, pol) {
    const t = d.t;
    for (let f = 0; f < NF; f++) {
      const s = pol.sched ? pol.sched[f][t] : null;
      d.fb[f].to = s && s.share > 0 ? s.to : -1; d.fb[f].share = s && s.share > 0 ? s.share : 0; d.fb[f].why = s && s.share > 0 ? 'gepland' : '';
    }
    if (pol.reactive) {
      const a = balanceAdvice(d);
      if (a && a.share > d.fb[a.from].share && d.fb[a.to].to !== a.from) { d.fb[a.from].to = a.to; d.fb[a.from].share = a.share; d.fb[a.from].why = 'regel'; }
    }
  }
  function policyOf(plan, opts) {
    if (!opts) return null;
    if (opts.sched || opts.reactive) return { sched: opts.sched || null, reactive: !!opts.reactive };
    if (opts.auto) return { sched: plannedFB(opts.auto, plan, opts.extra), reactive: true };
    return null;
  }
  function simulateDay(scn, plan, opts, pol) {
    const d = createDay(scn, plan, opts);
    if (pol === undefined) pol = policyOf(plan, opts);
    while (!d.done) { if (pol) applyPolicy(d, pol); d.step(); }
    return d;
  }

  /* n dagen met hetzelfde plan. Geeft per dag de totale kosten en een samenvatting. */
  function evaluate(plan, opts, n, seed0, scns) {
    const totals = new Float64Array(n), pol = policyOf(plan, opts);
    let bad = 0, wait = 0, pax = 0, over = 0, rer = 0;
    for (let i = 0; i < n; i++) {
      const s = simulateDay(scns ? scns[i] : makeScenario(seed0 + i * 104729), plan, opts, pol).summary();
      totals[i] = s.total; pax += s.pax; over += s.pax * (1 - s.within); rer += s.rerouted;
      wait += s.cost.wait + s.cost.severe; if (s.maxWait > P.severe) bad++;
    }
    const sorted = Float64Array.from(totals).sort();
    const qq = p => sorted[Math.min(n - 1, Math.round(p * (n - 1)))];
    let mean = 0; for (const v of totals) mean += v; mean /= n;
    const k = Math.max(1, Math.round(0.1 * n)); let cv = 0; for (let i = n - k; i < n; i++) cv += sorted[i];
    return { totals, mean, p10: qq(.1), p50: qq(.5), p90: qq(.9), max: sorted[n - 1], cvar: cv / k,
      within: pax ? 1 - over / pax : 1, badDays: bad / n, waitMean: wait / n, rerouted: rer / n, staff: planCost(plan) };
  }
  const scenarios = (n, seed0, cond) => Array.from({ length: n }, (_, i) => makeScenario(seed0 + i * 104729, cond));

  /* Robuuste planmethode: scenario-optimalisatie met een risicomaat.
     Doel = (1 - alpha) x gemiddelde dagkosten + alpha x CVaR (gemiddelde van de duurste 10% dagen),
     over n getrokken dagen. Zoekt lokaal: per filter en blok een lane erbij of eraf zolang het doel daalt. */
  function optimizePlan(o) {
    const scns = scenarios(o.n || 40, o.seed0 || 700001);
    const opts = { auto: o.auto || null }, alpha = o.alpha == null ? 0.5 : o.alpha;
    const J = plan => { const e = evaluate(plan, opts, scns.length, 0, scns); return (1 - alpha) * e.mean + alpha * e.cvar; };
    const plan = o.start.map(r => r.slice());
    let best = J(plan), evals = 1;
    for (let sweep = 0; sweep < (o.maxSweeps || 12); sweep++) {
      let improved = false;
      for (let f = 0; f < NF; f++) for (let b = 0; b < NB; b++) for (const dlt of [1, -1]) {
        for (;;) {
          const v0 = plan[f][b], v1 = v0 + dlt;
          if (v1 < 0 || v1 > FILTERS[f].max) break;
          plan[f][b] = v1; const v = J(plan); evals++;
          if (v < best - 1) { best = v; improved = true; } else { plan[f][b] = v0; break; }
        }
      }
      if (!improved) break;
    }
    return { plan, value: best, evals };
  }

  /* Leercyclus: forecast -> plan en omleidschema -> operatie -> data -> nieuwe forecast.
     'naive' leert van de getelde passagiers per filter, dus na omleiden.
     'corrected' telt met het interventielog de omgeleide passagiers terug naar het filter van herkomst. */
  function learnLoop(o) {
    const periods = o.periods || 6, days = o.days || 30, seed0 = o.seed0 || 900001;
    const tracks = {};
    for (const key of o.tracks || ['naive', 'corrected']) {
      let series = o.start; const out = [];
      for (let k = 0; k < periods; k++) {
        const plan = integratedPlan(series), sched = plannedFB(series, plan), pol = { sched, reactive: true }, obs = [];
        let cost = 0, wait = 0, pax = 0, over = 0, planned = 0, reactive = 0;
        for (let i = 0; i < days; i++) {
          const d = createDay(makeScenario(seed0 + k * 1000003 + i * 7919), plan, {});
          while (!d.done) {
            applyPolicy(d, pol);
            const why = d.fb.map(x => x.why), before = d.rerouted;
            d.step();
            if (d.rerouted > before) for (let f = 0; f < NF; f++) { const m = d.hist.out[f][d.t - 1]; if (why[f] === 'gepland') planned += m; else reactive += m; }
          }
          const s = d.summary(); cost += s.total; wait += s.cost.wait + s.cost.severe; pax += s.pax; over += s.pax * (1 - s.within);
          obs.push(key === 'naive' ? d.hist.inflow : d.hist.inflow.map((row, f) => row.map((v, t) => v + d.hist.out[f][t] - d.hist.inn[f][t])));
        }
        out.push({ k, plan, lanes: plan.map(r => r.reduce((a, b) => a + b, 0)), staff: planCost(plan), forecast: series,
          cost: cost / days, wait: wait / days, within: 1 - over / pax, planned: planned / days, reactive: reactive / days });
        series = stats(obs).mean;
      }
      out.next = series; tracks[key] = out;
    }
    return tracks;
  }

  const api = { T, NB, BLOCK, NF, FILTERS, P, SCHEDULE, clock, makeScenario, arrivals, stats, forecast, slotProfile,
    planFor, emptyPlan, laneBlocks, planCost, createDay, balanceAdvice, plannedFB, applySched, integratedPlan, applyPolicy, policyOf, simulateDay, evaluate,
    scenarios, optimizePlan, learnLoop };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Sim = api;
})(typeof self !== 'undefined' ? self : this);
