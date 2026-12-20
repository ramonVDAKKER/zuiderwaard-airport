/* Spel-schil rond de simulatiekern (sim.js): vijf fases, grafieken en bediening. */
(function () {
  'use strict';
  const S = self.Sim, { T, NB, BLOCK, NF, FILTERS, P } = S;
  const $ = id => document.getElementById(id);
  const nl = (v, d = 0) => v.toLocaleString('nl-NL', { minimumFractionDigits: d, maximumFractionDigits: d });
  const eur = v => '€ ' + nl(Math.round(v));
  const keur = v => '€ ' + nl(v / 1000, 1) + 'k';
  const pct = (v, d = 1) => nl(v * 100, d) + '%';
  const spct = v => (v >= 0 ? '+' : '−') + pct(Math.abs(v), 0);
  const FCOL = ['var(--fa)', 'var(--fb)', 'var(--fc)'];
  const DOT = 25;
  const clone = p => p.map(r => r.slice());
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const blockLabel = b => S.clock(b * BLOCK) + ' tot ' + S.clock((b + 1) * BLOCK);
  const newSeed = () => 1 + Math.floor(Math.random() * 9999);
  const tile = (label, value, sub) => `<div class="tile"><span>${label}</span><b>${value}</b>${sub ? `<small>${sub}</small>` : ''}</div>`;
  const later = fn => setTimeout(fn, 30);

  const state = { phase: 'plan', plan: null, extra: S.emptyPlan(), slots: 0, seed: newSeed() };
  let fc0, planPoint, planP85, planRobust = null, scn = null, d3Scns = null, d3EvalScns = null, fcD3 = null, d3Sched = null, slotAdvice = null;
  let day = null, timer = null, speed = 1, shown = 0, myResult = null, learn = null, method = 'point';
  const evalOpt = { fb: true, slots: 0 };
  const curveCache = {};

  const METHOD = {
    point: 'Puntforecast: per vertrekfilter genoeg security lanes voor de verwachte vraag in het drukste kwartier van elk blok. Zo plan je als je alleen de forecast per vertrekfilter gebruikt.',
    p85: 'Percentiel P85: dezelfde regel, maar op het 85e percentiel van de vraag. Eenvoudig robuust: elk vertrekfilter krijgt los van de andere een buffer.',
    robust: 'Robuust (CVaR): het plan met de laagste kosten over 200 getrokken dagen, waarbij het gemiddelde en de duurste 10% van de dagen even zwaar wegen. De automatische piloot voor flow balancing rekent mee, dus de vertrekfilters worden samen gepland.',
    own: 'Eigen plan. De knoppen hierboven zetten een van de drie methodes terug.',
    empty: 'Leeg plan. Vul zelf in, of kies een methode.',
  };

  /* ---------- tooltip ---------- */
  const tip = $('tip');
  function showTip(e, html) {
    tip.innerHTML = html; tip.hidden = false;
    const r = tip.getBoundingClientRect();
    let x = e.clientX + 14, y = e.clientY + 14;
    if (x + r.width > innerWidth - 8) x = e.clientX - r.width - 14;
    if (y + r.height > innerHeight - 8) y = e.clientY - r.height - 14;
    tip.style.left = Math.max(8, x) + 'px'; tip.style.top = Math.max(8, y) + 'px';
  }
  const hideTip = () => { tip.hidden = true; };
  function bindHover(svg, fn) {
    const first = !svg._h; svg._h = fn;
    if (!first) return;
    svg.addEventListener('pointermove', e => {
      const r = svg.getBoundingClientRect(), html = svg._h(e.clientX - r.left, e.clientY - r.top);
      if (html) showTip(e, html); else hideTip();
    });
    svg.addEventListener('pointerleave', () => {
      hideTip(); const xh = svg.querySelector('.xh'); if (xh) xh.setAttribute('visibility', 'hidden');
    });
  }
  function crosshair(svg, x) {
    const xh = svg.querySelector('.xh'); if (!xh) return;
    xh.setAttribute('x1', x); xh.setAttribute('x2', x); xh.setAttribute('visibility', 'visible');
  }

  /* ---------- tijdgrafieken ---------- */
  function timeGeom(svg, H) {
    const W = Math.max(260, Math.round(svg.getBoundingClientRect().width) || 600);
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.setAttribute('height', H);
    const mL = 38, mR = 8, mT = 8, mB = 20, iw = W - mL - mR, ih = H - mT - mB;
    return { W, H, mL, mR, mT, mB, iw, ih, x: t => mL + t / T * iw, tAt: px => clamp(Math.floor((px - mL) / iw * T), 0, T - 1) };
  }
  function timeAxis(g, y0) {
    let s = `<line class="axis" x1="${g.mL}" x2="${g.W - g.mR}" y1="${y0}" y2="${y0}"/>`;
    const every = g.iw < 400 ? 2 : 1;
    for (let b = 0; b <= NB; b += every) s += `<text x="${g.x(b * BLOCK).toFixed(1)}" y="${g.H - 5}" text-anchor="middle">${S.clock(b * BLOCK)}</text>`;
    return s;
  }
  function yGrid(g, yMax, step, y) {
    let s = '';
    for (let v = 0; v <= yMax; v += step) s += `<line class="grid" x1="${g.mL}" x2="${g.W - g.mR}" y1="${y(v)}" y2="${y(v)}"/><text x="${g.mL - 6}" y="${y(v) + 3.5}" text-anchor="end">${v}</text>`;
    for (let b = 1; b < NB; b++) s += `<line class="grid" x1="${g.x(b * BLOCK)}" x2="${g.x(b * BLOCK)}" y1="${g.mT}" y2="${y(0)}"/>`;
    return s;
  }
  const linePath = (g, y, arr, n) => { let d = ''; for (let t = 0; t < (n == null ? T : n); t++) d += (t ? 'L' : 'M') + g.x(t + .5).toFixed(1) + ' ' + y(arr[t]).toFixed(1); return d; };
  function stepPath(g, y, arr) {
    let d = `M${g.x(0).toFixed(1)} ${y(arr[0]).toFixed(1)}`;
    for (let t = 0; t < T; t++) {
      if (t && arr[t] !== arr[t - 1]) d += `V${y(arr[t]).toFixed(1)}`;
      d += `H${g.x(t + 1).toFixed(1)}`;
    }
    return d;
  }
  const capArray = (f, plan, extra) => Array.from({ length: T }, (_, t) => {
    const b = Math.floor(t / BLOCK); return (plan[f][b] + (extra ? extra[f][b] : 0)) * P.capPerLane;
  });
  const lanesTxt = n => `${nl(n)} security ${n === 1 ? 'lane' : 'lanes'}`;

  /* Vraag en capaciteit van één vertrekfilter. o = {mean, lo, hi, cap, cap0?, actual?, now?, h?} */
  function drawFilterChart(svg, f, o) {
    const g = timeGeom(svg, o.h || 150), live = !!o.actual;
    let top = FILTERS[f].max * P.capPerLane;
    for (let t = 0; t < T; t++) { top = Math.max(top, o.hi[t]); if (live && t < o.now) top = Math.max(top, o.actual[t]); }
    const yMax = Math.ceil(top / 200) * 200, cw = g.iw / T;
    const y = v => g.mT + (1 - Math.min(v, yMax) / yMax) * g.ih;
    let s = yGrid(g, yMax, 200, y), d = '';
    for (let t = 0; t < T; t++) d += (t ? 'L' : 'M') + g.x(t + .5).toFixed(1) + ' ' + y(o.hi[t]).toFixed(1);
    for (let t = T - 1; t >= 0; t--) d += 'L' + g.x(t + .5).toFixed(1) + ' ' + y(o.lo[t]).toFixed(1);
    s += `<path d="${d}Z" fill="${FCOL[f]}" opacity="${live ? .13 : .2}"/>`;
    if (live) for (let t = 0; t < o.now; t++) {
      const yy = y(o.actual[t]);
      s += `<rect x="${(g.x(t) + .5).toFixed(1)}" y="${yy.toFixed(1)}" width="${Math.max(1, cw - 1).toFixed(1)}" height="${(y(0) - yy).toFixed(1)}" fill="${FCOL[f]}" rx="1"/>`;
    }
    s += live ? `<path d="${linePath(g, y, o.mean)}" fill="none" stroke="var(--ink2)" stroke-width="1.5" stroke-dasharray="4 3"/>`
      : `<path d="${linePath(g, y, o.mean)}" fill="none" stroke="${FCOL[f]}" stroke-width="2" stroke-linejoin="round"/>`;
    if (o.cap0) s += `<path class="cap0" d="${stepPath(g, y, o.cap0)}"/>`;
    s += `<path class="cap" d="${stepPath(g, y, o.cap)}"/>`;
    if (live && o.now < T) s += `<line class="now" x1="${g.x(o.now)}" x2="${g.x(o.now)}" y1="${g.mT}" y2="${y(0)}"/>`;
    s += timeAxis(g, y(0)) + `<line class="xh" y1="${g.mT}" y2="${y(0)}" visibility="hidden"/>`;
    svg.innerHTML = s;
    bindHover(svg, px => {
      if (px < g.mL || px > g.W - g.mR) return null;
      const t = g.tAt(px); crosshair(svg, g.x(t + .5));
      let h = `<b>${S.clock(t)} tot ${S.clock(t + 1)}</b><br>Forecast: <b>${nl(o.mean[t])}</b> (P10 tot P90: ${nl(o.lo[t])} tot ${nl(o.hi[t])})<br>Capaciteit: <b>${nl(o.cap[t])}</b>, ${lanesTxt(o.cap[t] / P.capPerLane)}`;
      if (live && t < o.now) h += `<br>Werkelijk: <b>${nl(o.actual[t])}</b>`;
      return h;
    });
  }

  /* ---------- planrijen (fase 1 en 2) ---------- */
  function buildRows(host, mode) {
    if (host._built) return; host._built = true;
    host.innerHTML = FILTERS.map((F, f) => `
      <div class="frow">
        <div class="frow-h"><span class="sw" style="background:${FCOL[f]}"></span><h3>${F.name}</h3><span class="meta">maximaal ${F.max} security lanes</span></div>
        <svg class="chart" id="${mode}-svg-${f}" role="img" aria-label="Forecast en capaciteit van ${F.name}, passagiers per kwartier"></svg>
        <div class="steps" role="group" aria-label="Security lanes per blok, ${F.name}">${Array.from({ length: NB }, (_, b) => `
          <div class="step">
            <button type="button" class="sb" data-f="${f}" data-b="${b}" data-d="1" aria-label="${F.name}, ${blockLabel(b)}: security lane erbij">+</button>
            <output id="${mode}-v-${f}-${b}">0</output>
            <button type="button" class="sb" data-f="${f}" data-b="${b}" data-d="-1" aria-label="${F.name}, ${blockLabel(b)}: security lane eraf">−</button>
          </div>`).join('')}
        </div>
      </div>`).join('');
    host.addEventListener('click', e => {
      const b = e.target.closest('.sb'); if (!b) return;
      const f = +b.dataset.f, k = +b.dataset.b, d = +b.dataset.d;
      if (mode === 'plan') { state.plan[f][k] = clamp(state.plan[f][k] + d, 0, FILTERS[f].max); method = 'own'; renderPlan(); }
      else { state.extra[f][k] = clamp(state.extra[f][k] + d, 0, FILTERS[f].max - state.plan[f][k]); computeD3(); renderD3(); }
    });
  }
  function tightCount(series, plan, extra) {
    let n = 0;
    for (let f = 0; f < NF; f++) { const cap = capArray(f, plan, extra); for (let t = 0; t < T; t++) if (series[f][t] > cap[t]) n++; }
    return n;
  }
  function getRobust() {
    if (!planRobust) planRobust = S.optimizePlan({ start: S.planFor(fc0.q(.7)), alpha: 0.5, auto: fc0.mean, n: 200 }).plan;
    return planRobust;
  }

  function renderPlan() {
    buildRows($('plan-rows'), 'plan');
    for (let f = 0; f < NF; f++) {
      for (let b = 0; b < NB; b++) $(`plan-v-${f}-${b}`).textContent = state.plan[f][b];
      drawFilterChart($(`plan-svg-${f}`), f, { mean: fc0.mean[f], lo: fc0.lo[f], hi: fc0.hi[f], cap: capArray(f, state.plan) });
    }
    $('method-note').textContent = METHOD[method];
    const lb = S.laneBlocks(state.plan);
    $('plan-tiles').innerHTML =
      tile('Personeelskosten', eur(S.planCost(state.plan)), `${lb} lane-blokken van 2 uur`) +
      tile('Krap op de forecast', tightCount(fc0.mean, state.plan) + ' kwartieren', 'verwachte vraag boven capaciteit') +
      tile('Krap op P90', tightCount(fc0.hi, state.plan) + ' kwartieren', 'drukke dag boven capaciteit');
  }

  /* ---------- fase 2: D-3 ---------- */
  const d3Mean = slots => S.stats(d3Scns.map(sc => S.arrivals(sc, slots, state.plan, state.extra)));
  function computeD3() {
    fcD3 = d3Mean(state.slots); fcD3.lo = fcD3.q(.1); fcD3.hi = fcD3.q(.9);
    d3Sched = S.plannedFB(fcD3.mean, state.plan, state.extra);
    slotAdvice = [0, .1, .2, .3].map(s => {
      const sched = s === state.slots ? d3Sched : S.plannedFB(d3Mean(s).mean, state.plan, state.extra);
      const e = S.evaluate(state.plan, { slots: s, extra: state.extra, sched, reactive: true }, d3EvalScns.length, 0, d3EvalScns);
      return { s, mean: e.mean, p90: e.p90, within: e.within };
    });
  }
  function enterD3() {
    scn = S.makeScenario(state.seed);
    const cond = { dayLF: scn.dayLF, blockLF: scn.blockLF, filterLF: scn.filterLF, pWeather: scn.signalHigh ? 0.56 : 0.09 };
    d3Scns = Array.from({ length: 200 }, (_, i) => S.makeScenario(424242 + i * 7919, cond));
    d3EvalScns = S.scenarios(100, 333331, cond);
    computeD3();
    for (const r of document.querySelectorAll('input[name=slots]')) r.checked = +r.value === state.slots;
    show('d3');
  }
  function schedRuns(sched) {
    const runs = [];
    for (let f = 0; f < NF; f++) {
      let cur = null;
      for (let t = 0; t <= T; t++) {
        const s = t < T ? sched[f][t] : null;
        if (s && s.share > 0 && cur && cur.to === s.to) { cur.t1 = t + 1; cur.pax += s.pax; cur.max = Math.max(cur.max, s.share); }
        else { if (cur) runs.push(cur); cur = s && s.share > 0 ? { f, to: s.to, t0: t, t1: t + 1, pax: s.pax, max: s.share } : null; }
      }
    }
    return runs.sort((a, b) => a.t0 - b.t0);
  }
  function renderD3() {
    buildRows($('d3-rows'), 'd3');
    for (let f = 0; f < NF; f++) {
      for (let b = 0; b < NB; b++) {
        const x = state.extra[f][b];
        $(`d3-v-${f}-${b}`).innerHTML = (state.plan[f][b] + x) + `<small>${x ? '+' + x : ''}</small>`;
      }
      drawFilterChart($(`d3-svg-${f}`), f, { mean: fcD3.mean[f], lo: fcD3.lo[f], hi: fcD3.hi[f],
        cap: capArray(f, state.plan, state.extra), cap0: capArray(f, state.plan) });
    }
    const dl = scn.dayLF - 1, pax = fcD3.mean.reduce((s, r) => s + r.reduce((a, b) => a + b, 0), 0);
    $('d3-tiles').innerHTML =
      tile('Boekingen', (dl >= 0 ? '+' : '−') + pct(Math.abs(dl)), 'ten opzichte van de forecast van 8 weken geleden') +
      tile('Weerbericht', scn.signalHigh ? 'Onstuimig' : 'Rustig', scn.signalHigh ? 'kans op slecht weer ongeveer 55%' : 'kans op slecht weer ongeveer 10%') +
      tile('Verwachte passagiers', nl(Math.round(pax / 100) * 100), 'over de drie vertrekfilters');
    const xb = S.laneBlocks(state.extra);
    $('d3-cost').innerHTML =
      tile('Bijgeplande lanes', eur(S.planCost(state.extra) * P.d3Factor), `${xb} ${xb === 1 ? 'blok' : 'blokken'} extra`) +
      tile('Time slots', eur(state.slots * pax * P.slotEuro), state.slots ? `ongeveer ${nl(Math.round(state.slots * pax / 100) * 100)} passagiers` : 'niet ingezet') +
      tile('Krap op de forecast', tightCount(fcD3.mean, state.plan, state.extra) + ' kwartieren', 'verwachte vraag boven capaciteit') +
      tile('Krap op P90', tightCount(fcD3.hi, state.plan, state.extra) + ' kwartieren', 'drukke dag boven capaciteit');
    const best = slotAdvice.reduce((m, o) => o.mean < m.mean ? o : m, slotAdvice[0]);
    $('slot-advice').innerHTML = '<thead><tr><th>Time slots voor</th><th class="n">Verwachte dagkosten</th><th class="n">Slechte dag (P90)</th><th class="n">Binnen norm</th></tr></thead><tbody>' +
      slotAdvice.map(o => `<tr${o === best ? ' class="best"' : ''}><td>${pct(o.s, 0)}${o === best ? ' · advies' : ''}${o.s === state.slots ? ' · gekozen' : ''}</td><td class="n">${eur(o.mean)}</td><td class="n">${eur(o.p90)}</td><td class="n">${pct(o.within)}</td></tr>`).join('') + '</tbody>';
    const cur = slotAdvice.find(o => o.s === state.slots);
    $('slot-apply').disabled = best.s === state.slots;
    $('slot-advice-note').textContent = best.s === state.slots ? 'Je volgt het advies.' : `Scheelt naar verwachting ${eur(cur.mean - best.mean)} op deze dag.`;
    $('slot-apply').onclick = () => { state.slots = best.s; for (const r of document.querySelectorAll('input[name=slots]')) r.checked = +r.value === state.slots; computeD3(); renderD3(); };
    const all = schedRuns(d3Sched), runs = all.filter(r => r.pax >= 50), small = all.filter(r => r.pax < 50);
    $('sched-list').innerHTML = (runs.map(r => `<li><b>${S.clock(r.t0)} tot ${S.clock(r.t1)}</b> · ${FILTERS[r.f].name} naar ${FILTERS[r.to].name} · tot ${pct(r.max, 0)} van de instroom, ongeveer ${nl(Math.round(r.pax / 10) * 10)} passagiers</li>`).join('') +
      (small.length ? `<li>${runs.length ? 'Daarnaast' : 'Alleen'} ${small.length} korte ${small.length === 1 ? 'omleiding' : 'omleidingen'} van samen ongeveer ${nl(Math.round(small.reduce((s, r) => s + r.pax, 0) / 10) * 10)} passagiers.</li>` : '')) ||
      '<li>Geen omleiden nodig: de forecast past overal binnen de capaciteit.</li>';
  }

  /* ---------- fase 3: de dag ---------- */
  const dayPolicy = () => ({ sched: d3Sched, reactive: true });
  function policyNow() {   // wat de automatische piloot dit kwartier zou doen, zonder iets te wijzigen
    const keep = day.fb.map(x => Object.assign({}, x));
    S.applyPolicy(day, dayPolicy());
    const adv = day.fb.map(x => Object.assign({}, x));
    day.fb.forEach((x, f) => Object.assign(x, { why: '' }, keep[f]));
    return adv;
  }
  function buildCards() {
    const host = $('cards'); if (host._built) return; host._built = true;
    host.innerHTML = FILTERS.map((F, f) => `
      <article class="panel card" style="border-top-color:${FCOL[f]}">
        <div class="card-h"><h3>${F.name}</h3><span class="pill good" id="pill-${f}"></span></div>
        <div class="big"><span class="w"><b id="w-${f}">0</b>min wachten</span><span class="s">in de rij <b id="q-${f}">0</b></span><span class="s">instroom <b id="in-${f}">0</b> per kwartier</span></div>
        <canvas class="queue" id="cv-${f}" aria-hidden="true"></canvas>
        <div class="lanes" id="lanes-${f}"></div>
        <svg class="chart" id="day-svg-${f}" role="img" aria-label="Instroom en capaciteit van ${F.name} vandaag"></svg>
        <div class="ctl">
          <div class="auto-line" id="auto-${f}"></div>
          <div class="row">
            <label class="t" for="fbto-${f}">Leid om naar</label>
            <select id="fbto-${f}" data-f="${f}"><option value="-1">niemand</option>${FILTERS.map((G, k) => k === f ? '' : `<option value="${k}">${G.name}</option>`).join('')}</select>
            <div class="seg" role="radiogroup" aria-label="Aandeel omleiden bij ${F.name}">${[10, 20, 30].map(v => `
              <label><input type="radio" name="fbsh-${f}" id="fbsh-${f}-${v}" value="${v / 100}" data-f="${f}"${v === 20 ? ' checked' : ''}><span>${v}%</span></label>`).join('')}
            </div>
          </div>
          <div class="row">
            <button class="btn ghost sm" type="button" id="adhoc-${f}" data-f="${f}">${P.adhocSize} security lanes ad hoc · ${eur(P.adhocSize * P.adhocLen / 4 * P.laneHour * P.adhocFactor)}</button>
            <span class="note" id="adhoc-n-${f}"></span>
          </div>
        </div>
      </article>`).join('');
    const setFB = f => {
      const to = +$(`fbto-${f}`).value, sh = +document.querySelector(`input[name=fbsh-${f}]:checked`).value;
      if (day && !$('pilot').checked) day.fb[f] = { to, share: to >= 0 ? sh : 0, why: '' };
    };
    host.addEventListener('change', e => { if (e.target.dataset.f != null) { setFB(+e.target.dataset.f); renderDay(); } });
    host.addEventListener('click', e => {
      const b = e.target.closest('button[id^=adhoc-]'); if (!b || !day) return;
      if (day.addAdhoc(+b.dataset.f)) renderDay();
    });
  }
  function status(w) {
    return w > P.severe ? { c: 'crit', i: '✕', l: 'Kritiek' } : w > P.norm ? { c: 'serious', i: '◆', l: 'Boven de norm' }
      : w > 5 ? { c: 'warn', i: '▲', l: 'Druk' } : { c: 'good', i: '●', l: 'Rustig' };
  }
  function lanesAt(f, t, known) {   // lanes die op t open zijn, met alleen de storingen die al bekend zijn
    const b = Math.min(NB - 1, Math.floor(t / BLOCK)); let n = state.plan[f][b] + state.extra[f][b];
    for (const a of day.adhoc) if (a.f === f && t >= a.s && t < a.e) n += a.n;
    const o = scn.outage; if (o && o.f === f && o.s <= known && t >= o.s && t < o.e) n = Math.max(Math.min(n, 1), n - o.lanes);
    return n;
  }
  const capView = (f, t) => t < day.t ? day.hist.cap[f][t] : lanesAt(f, t, day.t) * P.capPerLane;
  function drawQueue(cv, q, w) {
    const dpr = self.devicePixelRatio || 1, W = cv.clientWidth, H = cv.clientHeight; if (!W) return;
    if (cv.width !== Math.round(W * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
    const c = cv.getContext('2d'), cs = getComputedStyle(document.documentElement);
    c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, W, H);
    c.fillStyle = (w > P.severe ? cs.getPropertyValue('--crit') : cs.getPropertyValue('--ink')).trim();
    const rows = 4, sp = 8, cols = Math.floor((W - 6) / sp), n = Math.min(Math.ceil(q / DOT), rows * cols);
    for (let i = 0; i < n; i++) {
      c.beginPath(); c.arc(W - 5 - Math.floor(i / rows) * sp, 6 + (i % rows) * sp, 2.6, 0, 6.2832); c.fill();
    }
  }
  function drawWait() {
    const svg = $('wait-svg'), g = timeGeom(svg, 210);
    let mx = 30; for (let f = 0; f < NF; f++) for (let t = 0; t < day.t; t++) mx = Math.max(mx, day.hist.wait[f][t]);
    const yMax = Math.ceil(mx / 10) * 10, stepY = yMax > 50 ? 20 : 10;
    const y = v => g.mT + (1 - v / yMax) * g.ih;
    let s = '';
    for (let v = 0; v <= yMax; v += stepY) s += `<line class="grid" x1="${g.mL}" x2="${g.W - g.mR}" y1="${y(v)}" y2="${y(v)}"/><text x="${g.mL - 6}" y="${y(v) + 3.5}" text-anchor="end">${v}</text>`;
    s += `<line class="cap0" x1="${g.mL}" x2="${g.W - g.mR}" y1="${y(P.norm)}" y2="${y(P.norm)}"/><text x="${g.W - g.mR}" y="${y(P.norm) - 4}" text-anchor="end">norm ${P.norm} min</text>`;
    for (let f = 0; f < NF; f++) {
      if (!day.t) break;
      s += `<path d="${linePath(g, y, day.hist.wait[f], day.t)}" fill="none" stroke="${FCOL[f]}" stroke-width="2" stroke-linejoin="round"/>`;
      s += `<circle cx="${g.x(day.t - .5)}" cy="${y(day.hist.wait[f][day.t - 1])}" r="4.5" fill="${FCOL[f]}" stroke="var(--panel)" stroke-width="2"/>`;
    }
    s += timeAxis(g, y(0)) + `<line class="xh" y1="${g.mT}" y2="${y(0)}" visibility="hidden"/>`;
    svg.innerHTML = s;
    $('wait-legend').innerHTML = FILTERS.map((F, f) => `<span><i class="sw" style="background:${FCOL[f]};display:inline-block"></i>${F.name}: <b class="num" style="color:var(--ink);font-weight:600">${nl(day.wait[f])} min</b></span>`).join('') + '<span>wachttijd in minuten</span>';
    bindHover(svg, px => {
      if (px < g.mL || px > g.W - g.mR || !day.t) return null;
      const t = Math.min(g.tAt(px), day.t - 1); crosshair(svg, g.x(t + .5));
      return `<b>${S.clock(t)} tot ${S.clock(t + 1)}</b>` + FILTERS.map((F, f) => `<br>${F.name}: <b>${nl(day.hist.wait[f][t])} min</b>, ${nl(day.hist.q[f][t])} in de rij`).join('');
    });
  }
  const WHY = { gepland: 'gepland schema', regel: `regel: wachttijd boven ${P.fbOn} min` };
  function renderDay() {
    const t = day.t, tn = Math.min(t, T - 1), ck = S.clock(t), fl = $('flap').children, pilot = $('pilot').checked;
    [ck[0], ck[1], ':', ck[3], ck[4]].forEach((ch, i) => { fl[i].textContent = ch; });
    $('prog').style.width = (t / T * 100) + '%';
    $('day-tiles').innerHTML =
      tile('Wachtkosten', eur(day.cost.wait + day.cost.severe)) +
      tile('Binnen de norm', day.pax ? pct(1 - day.paxOver / day.pax) : '—') +
      tile('Omgeleid', nl(day.rerouted), 'passagiers, gelogd per kwartier') +
      tile('Ad hoc ingezet', `${day.adhocUsed} van ${P.adhocMax}`);
    const adv = day.done ? null : policyNow();
    for (let f = 0; f < NF; f++) {
      const w = day.wait[f], st = status(w), b = Math.floor(tn / BLOCK);
      const pill = $(`pill-${f}`); pill.className = 'pill ' + st.c; pill.innerHTML = `<i aria-hidden="true">${st.i}</i>${st.l}`;
      $(`w-${f}`).textContent = nl(w);
      $(`q-${f}`).textContent = nl(day.q[f]);
      $(`in-${f}`).textContent = t ? nl(day.hist.inflow[f][t - 1]) : '0';
      drawQueue($(`cv-${f}`), day.q[f], w);
      const planned = state.plan[f][b] + state.extra[f][b];
      const adhoc = day.adhoc.filter(a => a.f === f && tn >= a.s && tn < a.e).reduce((s, a) => s + a.n, 0);
      const open = lanesAt(f, tn, t), out = planned + adhoc - open;
      let h = '';
      for (let i = 0; i < FILTERS[f].max; i++) {
        const c = i < planned - out ? 'on' : i < planned ? 'out' : i < planned + adhoc ? 'adhoc' : '';
        h += `<span class="lane ${c}"></span>`;
      }
      $(`lanes-${f}`).innerHTML = h + `<span>${open} open${out > 0 ? `, ${out} in storing` : ''}${adhoc ? `, ${adhoc} ad hoc` : ''}</span>`;
      drawFilterChart($(`day-svg-${f}`), f, { mean: fcD3.mean[f], lo: fcD3.lo[f], hi: fcD3.hi[f], h: 130,
        cap: Array.from({ length: T }, (_, u) => capView(f, u)), actual: day.hist.inflow[f], now: t });
      const soon = Math.min(T - 1, t + P.adhocLead), full = lanesAt(f, soon, -1) + P.adhocSize > FILTERS[f].max;
      $(`adhoc-${f}`).disabled = !day.canAdhoc() || full;
      const pend = day.adhoc.filter(a => a.f === f && a.s > tn);
      $(`adhoc-n-${f}`).textContent = pend.length ? `gaan open om ${S.clock(pend[0].s)}` : full ? 'geen ruimte meer' : `open na ${P.adhocLead * 15} min, voor ${P.adhocLen / 4} uur`;
      const a = adv && adv[f], sel = $(`fbto-${f}`);
      sel.disabled = pilot; for (const r of document.querySelectorAll(`input[name=fbsh-${f}]`)) r.disabled = pilot;
      if (pilot) sel.value = a && a.to >= 0 ? String(a.to) : '-1';
      const what = a && a.to >= 0 ? `<b>${pct(a.share, 0)} naar ${FILTERS[a.to].name}</b> (${WHY[a.why] || ''})` : '<b>niet omleiden</b>';
      $(`auto-${f}`).innerHTML = day.done ? '' : (pilot ? 'Automatische piloot: ' : 'Advies van het systeem: ') + what;
    }
    drawWait();
  }
  function revealEvents() {
    let any = false; const log = $('log');
    while (shown < scn.events.length && scn.events[shown].t <= day.t) {
      const e = scn.events[shown++];
      if (!any && shown === 1) log.innerHTML = '';
      const li = document.createElement('li'); li.className = e.kind;
      li.innerHTML = `<time>${S.clock(Math.max(e.t, 0))}</time><span>${e.text}</span>`;
      log.prepend(li); any = true;
    }
    return any;
  }
  function pause(byEvent) {
    clearInterval(timer); timer = null;
    $('play').textContent = day && day.t ? 'Verder' : 'Start';
    if (byEvent) { $('day-banner').hidden = false; $('day-banner').textContent = 'Gepauzeerd bij een nieuwe melding. Stuur bij als je wilt en druk op Verder.'; }
  }
  function play() {
    if (!day || day.done) return;
    clearInterval(timer); timer = setInterval(tick, 1400 / speed);
    $('play').textContent = 'Pauze'; $('day-banner').hidden = true;
  }
  function tick() {
    if (!day || day.done) return;
    if ($('pilot').checked) S.applyPolicy(day, dayPolicy());
    day.step();
    const ev = revealEvents();
    renderDay();
    if (day.done) { pause(); finishDay(); return; }
    if (ev && timer && $('pause-ev').checked) pause(true);
  }
  function startDay() {
    clearInterval(timer); timer = null;
    day = S.createDay(scn, state.plan, { slots: state.slots, extra: state.extra });
    shown = 0; myResult = null;
    buildCards();
    for (let f = 0; f < NF; f++) $(`fbto-${f}`).value = '-1';
    $('log').innerHTML = '<li><time>04:00</time><span>Nog geen meldingen.</span></li>';
    $('day-banner').hidden = false;
    $('day-banner').textContent = 'De dag begint om 04:00. Druk op Start. Per vertrekfilter kun je passagiers omleiden en ad hoc security lanes openen, of je zet de automatische piloot aan.';
    $('play').textContent = 'Start';
    show('day');
    if (revealEvents()) $('day-banner').textContent = 'Er ligt al een melding voor vandaag. Lees die en druk op Start.';
  }
  function finishDay() { myResult = day.summary(); evalOpt.slots = state.slots; evalOpt.fb = true; show('eval'); }

  /* ---------- fase 4: evaluatie ---------- */
  const KIND = { weer: 'slecht weer', gate: 'een gatewissel', storing: 'een storing aan security lanes' };
  function renderEvalDay() {
    const r = myResult, dl = scn.dayLF - 1, ev = scn.events.map(e => KIND[e.kind]);
    $('day-story').textContent = `Dagcode ${state.seed}. De bezetting van de vluchten lag ${pct(Math.abs(dl))} ${dl >= 0 ? 'boven' : 'onder'} de forecast. ` +
      (ev.length ? `Verstoringen: ${ev.join(', ')}.` : 'Er waren geen verstoringen.');
    $('res-tiles').innerHTML =
      tile('Totale dagkosten', eur(r.total)) +
      tile('Binnen de norm', pct(r.within), `van ${nl(r.pax)} passagiers`) +
      tile('Langste wachttijd', nl(r.maxWait) + ' min') +
      tile('Ingrepen', `${nl(r.rerouted)} omgeleid`, `${r.adhoc} keer ad hoc`);
    $('cf-table').innerHTML = '<tbody><tr><td>Bezig met doorrekenen.</td></tr></tbody>';
  }
  function renderCounterfactuals() {
    const base = { slots: state.slots, extra: state.extra }, auto = { auto: fc0.mean };
    const rows = [
      ['Jouw spel', myResult, true],
      ['Jouw plan, zonder ingrepen op de dag', S.simulateDay(scn, state.plan, base).summary()],
      ['Jouw plan, automatische piloot', S.simulateDay(scn, state.plan, Object.assign({ sched: d3Sched, reactive: true }, base)).summary()],
      ['Puntforecast-plan, automatische piloot', S.simulateDay(scn, planPoint, auto).summary()],
      ['Robuust plan (CVaR), automatische piloot', S.simulateDay(scn, getRobust(), auto).summary()],
    ];
    $('cf-table').innerHTML = '<thead><tr><th>Variant</th><th class="n">Personeel</th><th class="n">Ingrepen</th><th class="n">Wachtkosten</th><th class="n">Totaal</th><th class="n">Binnen norm</th><th class="n">Langste wachttijd</th></tr></thead><tbody>' +
      rows.map(([name, s, me]) => `<tr${me ? ' class="me"' : ''}><td>${name}</td><td class="n">${eur(s.cost.plan + s.cost.d3)}</td><td class="n">${eur(s.cost.adhoc + s.cost.reroute + s.cost.slots)}</td><td class="n">${eur(s.cost.wait + s.cost.severe)}</td><td class="n">${eur(s.total)}</td><td class="n">${pct(s.within)}</td><td class="n">${nl(s.maxWait)} min</td></tr>`).join('') + '</tbody>';
  }

  function logTicks(lo, hi, lx, minGap) {
    const out = []; let last = -1e9;
    for (const m of [40, 50, 60, 70, 80, 90, 100, 110, 120, 130, 140, 150, 170, 200, 250, 300, 400, 500, 600, 800, 1000, 1500, 2000]) {
      const v = m * 1000; if (v < lo || v > hi) continue;
      const x = lx(v); if (x - last < minGap) continue; out.push(v); last = x;
    }
    return out;
  }
  function drawStrips(svg, rows) {
    const rowH = 66, H = rows.length * rowH + 24;
    const W = Math.max(260, Math.round(svg.getBoundingClientRect().width) || 600), mL = 10, mR = 18, iw = W - mL - mR;
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.setAttribute('height', H);
    let lo = Infinity, hi = 0;
    for (const r of rows) for (const v of r.ev.totals) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    lo *= 0.97; hi *= 1.04;
    const lx = v => mL + (Math.log(v) - Math.log(lo)) / (Math.log(hi) - Math.log(lo)) * iw;
    const yB = rows.length * rowH;
    let s = '';
    for (const v of logTicks(lo, hi, lx, 50)) s += `<line class="grid" x1="${lx(v)}" x2="${lx(v)}" y1="20" y2="${yB}"/><text x="${lx(v)}" y="${H - 6}" text-anchor="middle">€ ${v / 1000}k</text>`;
    s += `<line class="axis" x1="${mL}" x2="${W - mR}" y1="${yB}" y2="${yB}"/>`;
    rows.forEach((r, i) => {
      const y0 = i * rowH, yc = y0 + 42, e = r.ev;
      s += `<text class="lbl" x="${mL}" y="${y0 + 15}">${r.label}</text>`;
      s += `<text x="${W - mR}" y="${y0 + 15}" text-anchor="end">${W < 500 ? 'gem.' : 'gemiddeld'} ${keur(e.mean)}${W < 500 ? '' : ' · P90 ' + keur(e.p90)}</text>`;
      s += `<rect x="${lx(e.p10)}" y="${yc - 13}" width="${Math.max(2, lx(e.p90) - lx(e.p10))}" height="26" fill="var(--ink2)" opacity=".22" rx="3"/>`;
      for (let k = 0; k < e.totals.length; k++) s += `<circle cx="${lx(e.totals[k]).toFixed(1)}" cy="${(yc + ((k * 7919 % 17) / 16 - .5) * 20).toFixed(1)}" r="2.6" fill="var(--ink)" opacity=".4"/>`;
      s += `<line x1="${lx(e.mean)}" x2="${lx(e.mean)}" y1="${yc - 17}" y2="${yc + 17}" stroke="var(--ink)" stroke-width="2.5"/>`;
    });
    svg.innerHTML = s;
    bindHover(svg, (px, py) => {
      const i = Math.floor(py / rowH); if (i < 0 || i >= rows.length) return null;
      const e = rows[i].ev; let best = -1, bd = 7;
      for (let k = 0; k < e.totals.length; k++) { const d = Math.abs(lx(e.totals[k]) - px); if (d < bd) { bd = d; best = k; } }
      return `<b>${rows[i].label}</b><br>` + (best >= 0 ? `Dag ${best + 1}: <b>${eur(e.totals[best])}</b><br>` : '') +
        `Gemiddeld ${keur(e.mean)} · mediaan ${keur(e.p50)}<br>P10 ${keur(e.p10)} · P90 ${keur(e.p90)}`;
    });
  }
  const mcOpts = () => evalOpt.fb ? { auto: fc0.mean, slots: evalOpt.slots } : { slots: evalOpt.slots };
  function renderMC() {
    $('mc-insight').textContent = 'Bezig met doorrekenen.';
    later(() => {
      if (state.phase !== 'eval') return;
      if (myResult && $('cf-table').rows.length < 2) renderCounterfactuals();
      const rows = [
        { label: 'Jouw plan (8 weken vooruit)', plan: state.plan },
        { label: 'Puntforecast-plan', plan: planPoint },
        { label: 'Percentiel-plan (P85)', plan: planP85 },
        { label: 'Robuust plan (CVaR)', plan: getRobust() },
      ];
      for (const r of rows) r.ev = S.evaluate(r.plan, mcOpts(), 200, 5000);
      drawStrips($('strip-svg'), rows);
      $('mc-table').innerHTML = '<thead><tr><th>Plan</th><th class="n">Personeel</th><th class="n">Gemiddeld</th><th class="n">P90</th><th class="n">Duurste 10% (CVaR)</th><th class="n">Binnen norm</th><th class="n">Dagen boven 30 min wachten</th></tr></thead><tbody>' +
        rows.map((r, i) => `<tr${i ? '' : ' class="me"'}><td>${r.label}</td><td class="n">${eur(r.ev.staff)}</td><td class="n">${eur(r.ev.mean)}</td><td class="n">${eur(r.ev.p90)}</td><td class="n">${eur(r.ev.cvar)}</td><td class="n">${pct(r.ev.within)}</td><td class="n">${pct(r.ev.badDays, 0)}</td></tr>`).join('') + '</tbody>';
      const a = rows[1].ev, b = rows[3].ev, d = a.mean - b.mean, ds = b.staff - a.staff;
      $('mc-insight').textContent = `Het robuuste plan kost ${eur(Math.abs(ds))} ${ds >= 0 ? 'meer' : 'minder'} personeel per dag dan het puntforecast-plan en is gemiddeld ${eur(Math.abs(d))} ${d >= 0 ? 'goedkoper' : 'duurder'}. ` +
        `Op de duurste 10% van de dagen kost het puntforecast-plan gemiddeld ${eur(a.cvar)} en het robuuste plan ${eur(b.cvar)}.`;
      later(renderCurve);
    });
  }
  function renderCurve() {
    if (state.phase !== 'eval') return;
    const key = String(evalOpt.slots);
    if (!curveCache[key]) {
      const pts = [];
      for (let p = 50; p <= 95; p += 5) {
        const pl = S.planFor(fc0.q(p / 100));
        pts.push({ p, a: S.evaluate(pl, { slots: evalOpt.slots }, 200, 5000).mean, b: S.evaluate(pl, { auto: fc0.mean, slots: evalOpt.slots }, 200, 5000).mean, staff: S.planCost(pl) });
      }
      curveCache[key] = pts;
    }
    const pts = curveCache[key], svg = $('curve-svg');
    const W = Math.max(260, Math.round(svg.getBoundingClientRect().width) || 600), H = 250, mL = 54, mR = 18, mT = 12, mB = 38, iw = W - mL - mR, ih = H - mT - mB;
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.setAttribute('height', H);
    let lo = Infinity, hi = 0; for (const q of pts) { lo = Math.min(lo, q.a, q.b); hi = Math.max(hi, q.a, q.b); }
    const span = hi - lo, stepY = span > 60000 ? 20000 : span > 30000 ? 10000 : span > 12000 ? 5000 : 2000;
    lo = Math.floor(lo / stepY) * stepY; hi = Math.ceil(hi / stepY) * stepY;
    const x = p => mL + (p - 50) / 45 * iw, y = v => mT + (1 - (v - lo) / (hi - lo)) * ih;
    let s = '';
    for (let v = lo; v <= hi; v += stepY) s += `<line class="grid" x1="${mL}" x2="${W - mR}" y1="${y(v)}" y2="${y(v)}"/><text x="${mL - 6}" y="${y(v) + 3.5}" text-anchor="end">€ ${v / 1000}k</text>`;
    pts.forEach((q, i) => { if (iw >= 400 || i % 2 === 0) s += `<text x="${x(q.p)}" y="${H - 20}" text-anchor="middle">P${q.p}</text>`; });
    s += `<text x="${mL + iw / 2}" y="${H - 4}" text-anchor="middle">plan afgestemd op dit percentiel van de vraag</text>`;
    const best = k => pts.reduce((m, q) => q[k] < m[k] ? q : m, pts[0]);
    [['a', 'var(--ink)'], ['b', 'var(--alt)']].forEach(([k, col]) => {
      s += `<path d="${pts.map((q, i) => (i ? 'L' : 'M') + x(q.p).toFixed(1) + ' ' + y(q[k]).toFixed(1)).join('')}" fill="none" stroke="${col}" stroke-width="2" stroke-linejoin="round"/>`;
      for (const q of pts) s += `<circle cx="${x(q.p)}" cy="${y(q[k])}" r="4.5" fill="${col}" stroke="var(--panel)" stroke-width="2"/>`;
      const m = best(k), up = k === 'a';
      s += `<circle cx="${x(m.p)}" cy="${y(m[k])}" r="8.5" fill="none" stroke="${col}" stroke-width="1.5"/>`;
      if (W >= 470) {
        const low = !up && y(m[k]) + 26 > mT + ih;
        s += low ? `<text class="lbl" x="${x(m.p) + 14}" y="${y(m[k]) + 4}">laagst: ${keur(m[k])}</text>`
          : `<text class="lbl" x="${x(m.p)}" y="${y(m[k]) + (up ? -14 : 22)}" text-anchor="${m.p >= 85 ? 'end' : m.p <= 55 ? 'start' : 'middle'}">laagst: ${keur(m[k])}</text>`;
      }
    });
    s += `<line class="xh" y1="${mT}" y2="${mT + ih}" visibility="hidden"/>`;
    svg.innerHTML = s;
    $('curve-legend').innerHTML = '<span><i class="lg-line" style="border-color:var(--ink)"></i>zonder flow balancing</span><span><i class="lg-line" style="border-color:var(--alt)"></i>met de automatische piloot</span><span>gemiddelde dagkosten over 200 dagen</span>';
    bindHover(svg, px => {
      if (px < mL - 10 || px > W - mR + 10) return null;
      const q = pts[clamp(Math.round(((px - mL) / iw * 45) / 5), 0, pts.length - 1)]; crosshair(svg, x(q.p));
      return `<b>Plan op P${q.p}</b><br>Personeel: <b>${eur(q.staff)}</b><br>Zonder flow balancing: <b>${eur(q.a)}</b><br>Met de automatische piloot: <b>${eur(q.b)}</b>`;
    });
    const ma = best('a'), mb = best('b');
    $('curve-insight').textContent = `Zonder flow balancing zijn de kosten het laagst bij een plan op P${ma.p} (${eur(ma.a)} per dag). Met de automatische piloot ligt het optimum bij P${mb.p} (${eur(mb.b)} per dag)` +
      (mb.p < ma.p ? ': wie passagiers kan omleiden, kan krapper plannen.' : '.') +
      ` Het verschil tussen de twee lijnen is wat flow balancing oplevert.`;
  }
  function renderEval() {
    renderEvalDay();
    for (const r of document.querySelectorAll('input[name=evslots]')) r.checked = +r.value === evalOpt.slots;
    for (const r of document.querySelectorAll('input[name=evfb]')) r.checked = (r.value === '1') === evalOpt.fb;
    renderMC();
  }

  /* ---------- fase 5: leren ---------- */
  const PEAK = [4, 16];   // 05:00 tot 08:00
  const peakSum = (ser, f) => { let s = 0; for (let t = PEAK[0]; t < PEAK[1]; t++) s += ser[f][t]; return s; };
  function drawCompare(svg, f, nat, naive) {
    const g = timeGeom(svg, 150), cap = FILTERS[f].max * P.capPerLane;
    let top = cap; for (let t = 0; t < T; t++) top = Math.max(top, nat[t], naive[t]);
    const yMax = Math.ceil(top / 200) * 200, y = v => g.mT + (1 - Math.min(v, yMax) / yMax) * g.ih;
    let s = yGrid(g, yMax, 200, y);
    s += `<line class="cap0" x1="${g.mL}" x2="${g.W - g.mR}" y1="${y(cap)}" y2="${y(cap)}"/>`;
    s += `<path d="${linePath(g, y, naive)}" fill="none" stroke="var(--alt)" stroke-width="2" stroke-linejoin="round"/>`;
    s += `<path d="${linePath(g, y, nat)}" fill="none" stroke="var(--ink)" stroke-width="2" stroke-linejoin="round"/>`;
    s += timeAxis(g, y(0)) + `<line class="xh" y1="${g.mT}" y2="${y(0)}" visibility="hidden"/>`;
    svg.innerHTML = s;
    bindHover(svg, px => {
      if (px < g.mL || px > g.W - g.mR) return null;
      const t = g.tAt(px); crosshair(svg, g.x(t + .5));
      return `<b>${S.clock(t)} tot ${S.clock(t + 1)}</b><br>Natuurlijke vraag: <b>${nl(nat[t])}</b><br>Forecast op tellingen: <b>${nl(naive[t])}</b>` + (nat[t] > 20 ? ` (${spct(naive[t] / nat[t] - 1)})` : '') + `<br>Maximale capaciteit: ${nl(cap)}`;
    });
  }
  function drawPeriods(svg, L) {
    const W = Math.max(260, Math.round(svg.getBoundingClientRect().width) || 600), H = 230, mL = 54, mR = 18, mT = 12, mB = 38, iw = W - mL - mR, ih = H - mT - mB;
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.setAttribute('height', H);
    const n = L.naive.length; let hi = 0; for (const k of ['naive', 'corrected']) for (const p of L[k]) hi = Math.max(hi, p.wait);
    const stepY = hi > 60000 ? 20000 : hi > 30000 ? 10000 : 5000; hi = Math.ceil(hi / stepY) * stepY;
    const x = i => mL + (n > 1 ? i / (n - 1) : 0) * iw, y = v => mT + (1 - v / hi) * ih;
    let s = '';
    for (let v = 0; v <= hi; v += stepY) s += `<line class="grid" x1="${mL}" x2="${W - mR}" y1="${y(v)}" y2="${y(v)}"/><text x="${mL - 6}" y="${y(v) + 3.5}" text-anchor="end">${v ? `€ ${v / 1000}k` : '€ 0'}</text>`;
    for (let i = 0; i < n; i++) s += `<text x="${x(i)}" y="${H - 20}" text-anchor="middle">${i + 1}</text>`;
    s += `<text x="${mL + iw / 2}" y="${H - 4}" text-anchor="middle">periode van 60 dagen</text>`;
    [['corrected', 'var(--ink)'], ['naive', 'var(--alt)']].forEach(([k, col]) => {
      s += `<path d="${L[k].map((p, i) => (i ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(p.wait).toFixed(1)).join('')}" fill="none" stroke="${col}" stroke-width="2" stroke-linejoin="round"/>`;
      L[k].forEach((p, i) => { s += `<circle cx="${x(i)}" cy="${y(p.wait)}" r="4.5" fill="${col}" stroke="var(--panel)" stroke-width="2"/>`; });
    });
    s += `<line class="xh" y1="${mT}" y2="${mT + ih}" visibility="hidden"/>`;
    svg.innerHTML = s;
    bindHover(svg, px => {
      if (px < mL - 10 || px > W - mR + 10) return null;
      const i = clamp(Math.round((px - mL) / iw * (n - 1)), 0, n - 1), a = L.naive[i], b = L.corrected[i]; crosshair(svg, x(i));
      return `<b>Periode ${i + 1}</b><br>Forecast op tellingen: <b>${eur(a.wait)}</b> wachtkosten per dag, ${nl(a.planned)} gepland en ${nl(a.reactive)} reactief omgeleid<br>Forecast op gecorrigeerde data: <b>${eur(b.wait)}</b>, ${nl(b.planned)} gepland en ${nl(b.reactive)} reactief`;
    });
  }
  function renderLearn() {
    const host = $('learn-charts');
    if (!host._built) {
      host._built = true;
      host.innerHTML = FILTERS.map((F, f) => `<div class="frow"><div class="frow-h"><span class="sw" style="background:${FCOL[f]}"></span><h3>${F.name}</h3><span class="meta" id="learn-m-${f}"></span></div><svg class="chart" id="learn-svg-${f}" role="img" aria-label="Natuurlijke vraag en forecast op tellingen bij ${F.name}"></svg></div>`).join('');
    }
    if (!learn) { $('learn-insight').textContent = 'Bezig met doorrekenen.'; }
    later(() => {
      if (state.phase !== 'learn') return;
      if (!learn) learn = S.learnLoop({ start: fc0.mean, periods: 7, days: 60 });
      const L = learn, tail = k => L[k].slice(1), avg = (k, fn) => tail(k).reduce((s, p) => s + fn(p), 0) / tail(k).length;
      const fcAvg = k => fc0.mean.map((row, f) => row.map((_, t) => avg(k, p => p.forecast[f][t])));
      const naiveFc = fcAvg('naive'), corrFc = fcAvg('corrected');
      const bias = (ser, f) => peakSum(ser, f) / peakSum(fc0.mean, f) - 1;
      const row = (label, a, b) => `<tr><td>${label}</td><td class="n">${a}</td><td class="n">${b}</td></tr>`;
      const m = { nw: avg('naive', p => p.wait), cw: avg('corrected', p => p.wait) };
      $('learn-table').innerHTML = '<thead><tr><th>Gemiddelde van periode 2 tot 7</th><th class="n">Forecast leert van tellingen</th><th class="n">Forecast leert van gecorrigeerde data</th></tr></thead><tbody>' +
        FILTERS.map((F, f) => row(`Forecast ochtendpiek ${F.name}, afwijking van de natuurlijke vraag`, spct(bias(naiveFc, f)), spct(bias(corrFc, f)))).join('') +
        row('Gepland omgeleid per dag', nl(avg('naive', p => p.planned)), nl(avg('corrected', p => p.planned))) +
        row('Reactief omgeleid per dag, nadat er een rij staat', nl(avg('naive', p => p.reactive)), nl(avg('corrected', p => p.reactive))) +
        row('Binnen de norm', pct(avg('naive', p => p.within)), pct(avg('corrected', p => p.within))) +
        row('Wachtkosten per dag', eur(m.nw), eur(m.cw)) +
        row('Totale kosten per dag', eur(avg('naive', p => p.cost)), eur(avg('corrected', p => p.cost))) + '</tbody>';
      $('learn-insight').textContent = `De forecast die van tellingen leert, schat de ochtendpiek bij ${FILTERS[0].name} ${pct(Math.abs(bias(naiveFc, 0)), 0)} te laag in. ` +
        `Het systeem plant daardoor minder omleiden vooraf en moet vaker ingrijpen als de rij er al staat. De wachtkosten zijn ${pct(m.nw / m.cw - 1, 0)} hoger dan met gecorrigeerde data (${eur(m.nw)} tegen ${eur(m.cw)} per dag).`;
      for (let f = 0; f < NF; f++) {
        $(`learn-m-${f}`).textContent = `ochtendpiek ${spct(bias(naiveFc, f))} ten opzichte van de natuurlijke vraag`;
        drawCompare($(`learn-svg-${f}`), f, fc0.mean[f], naiveFc[f]);
      }
      drawPeriods($('learn-svg'), L);
    });
  }

  /* ---------- navigatie ---------- */
  function render() {
    if (state.phase === 'plan') renderPlan();
    else if (state.phase === 'd3') renderD3();
    else if (state.phase === 'day') renderDay();
    else if (state.phase === 'eval') renderEval();
    else if (state.phase === 'learn') renderLearn();
  }
  const canGo = ph => ph === 'plan' || ph === 'learn' || (ph === 'd3' && !!scn) || (ph === 'day' && !!day && !day.done) || (ph === 'eval' && !!myResult);
  function show(phase) {
    if (phase !== 'day') { clearInterval(timer); timer = null; if (day && !day.done) $('play').textContent = day.t ? 'Verder' : 'Start'; }
    state.phase = phase; hideTip();
    for (const p of ['plan', 'd3', 'day', 'eval', 'learn']) $('ph-' + p).hidden = p !== phase;
    for (const b of $('phases').querySelectorAll('button')) {
      if (b.dataset.ph === phase) b.setAttribute('aria-current', 'step'); else b.removeAttribute('aria-current');
      b.disabled = !canGo(b.dataset.ph) && b.dataset.ph !== phase;
    }
    render();
    self.scrollTo(0, 0);
  }

  function wire() {
    $('phases').addEventListener('click', e => { const b = e.target.closest('button'); if (b && canGo(b.dataset.ph) && b.dataset.ph !== state.phase) show(b.dataset.ph); });
    $('pre-point').onclick = () => { state.plan = clone(planPoint); method = 'point'; renderPlan(); };
    $('pre-p85').onclick = () => { state.plan = clone(planP85); method = 'p85'; renderPlan(); };
    $('pre-robust').onclick = () => {
      $('method-note').textContent = 'Bezig met optimaliseren over 200 dagen.';
      later(() => { state.plan = clone(getRobust()); method = 'robust'; renderPlan(); });
    };
    $('pre-empty').onclick = () => { state.plan = S.emptyPlan(); method = 'empty'; renderPlan(); };
    $('seed').addEventListener('change', e => { state.seed = clamp(parseInt(e.target.value, 10) || 1, 1, 999999); e.target.value = state.seed; });
    $('to-d3').onclick = () => { state.extra = S.emptyPlan(); state.slots = 0; day = null; myResult = null; enterD3(); };
    $('back-plan').onclick = () => show('plan');
    $('to-day').onclick = startDay;
    $('slots-seg').addEventListener('change', e => { state.slots = +e.target.value; computeD3(); renderD3(); });
    $('play').onclick = () => { if (timer) pause(); else play(); };
    $('stepb').onclick = () => { if (timer) pause(); $('day-banner').hidden = true; tick(); if (day && !day.done) $('play').textContent = 'Verder'; };
    $('pilot').addEventListener('change', () => {
      if (!day) return;
      if (!$('pilot').checked) for (let f = 0; f < NF; f++) { day.fb[f] = { to: -1, share: 0, why: '' }; $(`fbto-${f}`).value = '-1'; }
      renderDay();
    });
    for (const r of document.querySelectorAll('input[name=speed]')) r.addEventListener('change', () => { speed = +r.value; if (timer) play(); });
    $('replay').onclick = startDay;
    $('newday').onclick = () => { state.seed = newSeed(); $('seed').value = state.seed; state.extra = S.emptyPlan(); state.slots = 0; day = null; myResult = null; enterD3(); };
    $('replan').onclick = () => show('plan');
    $('to-learn').onclick = () => show('learn');
    $('learn-back').onclick = () => show('plan');
    for (const r of document.querySelectorAll('input[name=evfb]')) r.addEventListener('change', () => { evalOpt.fb = r.value === '1'; renderMC(); });
    for (const r of document.querySelectorAll('input[name=evslots]')) r.addEventListener('change', () => { evalOpt.slots = +r.value; renderMC(); });
    let rt; self.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => { if (state.phase === 'eval') renderMC(); else render(); }, 150); });
    $('t-cap').textContent = P.capPerLane;
    $('t-lane').textContent = eur(2 * P.laneHour);
    $('t-d3').textContent = eur(2 * P.laneHour * P.d3Factor);
    $('t-fill').textContent = nl(P.slotFill * 100);
    $('pilot-rules').innerHTML = [
      `Gepland schema. Vooraf vergelijkt het systeem per kwartier de forecast met de capaciteit van elk vertrekfilter. Komt de forecast boven ${pct(P.fbFill, 0)} van de capaciteit, dan gaat het overschot naar het vertrekfilter met de meeste ruimte, tot hooguit ${pct(P.fbMax, 0)} van de instroom.`,
      `Reactieve regel. Loopt de wachttijd bij het drukste vertrekfilter boven ${P.fbOn} minuten op en is die bij het rustigste minder dan de helft, dan gaat 15% van de instroom daarheen, en 30% zodra de norm van ${P.norm} minuten overschreden is.`,
      'Interventielog. Elke omleiding wordt per kwartier vastgelegd: van welk vertrekfilter, naar welk, en hoeveel passagiers. Met dat log is de natuurlijke vraag achteraf te reconstrueren.',
      'Time slots werken op dezelfde manier, drie dagen eerder: het systeem rekent de opties door en wijst slots toe waar het plan ruimte heeft.',
    ].map(x => `<li>${x}</li>`).join('');
    $('rules').innerHTML = [
      `De luchthaven, het vluchtschema (${S.SCHEDULE.length} vertrekkende vluchten) en alle bedragen zijn verzonnen en niet gekalibreerd op een echte luchthaven.`,
      `${pct(P.odShare, 0)} van de passagiers begint hier de reis en gaat door een vertrekfilter. De rest stapt over.`,
      `Een security lane verwerkt ${P.capPerLane} passagiers per kwartier. Acht weken vooruit kost een lane ${eur(P.laneHour)} per uur, op D-3 ${nl(P.d3Factor, 1)} keer zoveel en ad hoc ${nl(P.adhocFactor, 1)} keer zoveel.`,
      `Ad hoc gaan er ${P.adhocSize} security lanes tegelijk open, na ${P.adhocLead * 15} minuten en voor ${P.adhocLen / 4} uur. Dat kan ${P.adhocMax} keer per dag.`,
      `De wachttijdnorm is ${P.norm} minuten. Elke passagier kost ${eur(P.waitEuro)} per minuut daarboven en nog eens ${eur(P.severeEuro)} per minuut boven ${P.severe} minuten, tot een wachttijd van ${P.waitCap} minuten.`,
      `Flow balancing: hooguit ${pct(P.fbMax, 0)} van de instroom laat zich omleiden, tegen ${eur(P.rerouteEuro)} per passagier voor het extra lopen. Omleiden werkt in het model direct en iedereen volgt de aanwijzing op. Dat is gunstiger dan de praktijk.`,
      `Time slots kosten ${nl(P.slotEuro, 2)} euro per passagier met een slot. Die passagiers komen op hun geplande tijd en worden verschoven naar een kwartier waar het plan ruimte heeft: tot anderhalf uur eerder of een kwartier later.`,
      `Onzekerheid in de bezetting: de hele dag (spreiding ${pct(P.lfDaySd, 0)}), per dagdeel van twee uur (${pct(P.lfBlockSd, 0)}, met samenhang tussen opeenvolgende dagdelen), per vertrekfilter (${pct(P.lfFilterSd, 0)}) en per vlucht (${pct(P.lfFlightSd, 0)}).`,
      `Onzekerheid in het aankomstmoment: de hele dag (spreiding ${nl(P.shiftDaySd * 15)} minuten), per dagdeel (${nl(P.shiftBlockSd * 15, 1)} minuten) en per vertrekfilter (${nl(P.shiftFilterSd * 15, 1)} minuten), plus toeval per kwartier.`,
      `Verstoringen: slecht weer op ${pct(P.pWeather, 0)} van de dagen, een gatewissel op ${pct(P.pGate, 0)} en een storing aan security lanes op ${pct(P.pOutage, 0)}.`,
      'Robuust plan (CVaR): lokale zoektocht over 200 getrokken dagen naar het plan met de laagste waarde van de helft van de gemiddelde kosten plus de helft van de gemiddelde kosten op de duurste 10% dagen. De evaluatie gebruikt 200 andere dagen.',
      'De wachtrij is een vloeistofmodel per kwartier: wat niet verwerkt wordt, schuift door. Check-in, grenscontrole, lounges en aankomende vluchten zitten nog niet in dit prototype.',
      'De evaluatie over 200 dagen gebruikt het plan van acht weken vooruit, zonder de lanes die je op D-3 voor één specifieke dag hebt bijgepland.',
    ].map(x => `<li>${x}</li>`).join('');
  }

  function start(data) {
    fc0 = S.forecast(400, 1000); fc0.lo = fc0.q(.1); fc0.hi = fc0.q(.9);
    planPoint = S.planFor(fc0.mean); planP85 = S.planFor(fc0.q(.85));
    state.plan = clone(planPoint);
    const ok = p => Array.isArray(p) && p.length === NF && p.every((r, f) => Array.isArray(r) && r.length === NB && r.every(v => Number.isInteger(v) && v >= 0 && v <= FILTERS[f].max));
    const v2 = data && data.v === 2 && ok(data.plan);
    if (v2) {
      state.plan = data.plan; method = 'own';
      if (ok(data.extra)) state.extra = data.extra;
      if ([0, .1, .2, .3].includes(data.slots)) state.slots = data.slots;
      if (Number.isInteger(data.seed)) state.seed = data.seed;
    }
    $('seed').value = state.seed;
    wire();
    const ph = v2 && data.phase;
    if (ph === 'd3') enterD3();
    else if (ph === 'day' || ph === 'eval') { enterD3(); startDay(); }
    else if (ph === 'learn') show('learn');
    else show('plan');
  }

  const hot = self.claude && self.claude.hot;
  if (hot && hot.snapshot) hot.snapshot(() => ({ v: 2, phase: state.phase, plan: state.plan, extra: state.extra, slots: state.slots, seed: state.seed }));
  if (hot && hot.ready) hot.ready(start); else start((hot && hot.data) || {});
})();
