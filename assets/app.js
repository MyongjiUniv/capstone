/* 팔당호 수질의 시공간 추정·예측 대시보드 — 26-2 캡스톤디자인 학생 결과 기준
 * - data/*.json(scripts/build_data.py가 만든 자료)을 읽어 그린다.
 * - 지도는 최종 모형(수온 CatBoost F3, EC CatBoost F4의 대칭 나무)을 브라우저에서 직접 계산한다.
 * - 화면 구성은 내린천2 SS 대시보드를 본떴다: 위쪽 KPI 카드와 날짜, 탭(상세 소개·종합·예측 지도·추이·원인·공간 비교·상관·모델 성능·자료 상태·유역·자주 묻는 질문).
 * - 선택 상태(탭, 날짜, 측정망 지점, 항목)는 주소의 #tab=…&date=…&site=…&target=… 에 남아 링크로 공유할 수 있다.
 * - 유역도 자료(data/basin.json)와 현장 계측 셀 자료(data/survey_cells.json, 공개본에는 없음)는 없어도 나머지는 동작한다.
 */
(() => {
  'use strict';

  // 판 번호: index.html의 app.js?v=… 값을 자료 주소에도 붙여, 새로 올린 뒤 브라우저가 옛 자료를 쓰지 않게 한다.
  const VER = (() => { try { return new URL(document.currentScript.src).searchParams.get('v') || ''; } catch (e) { return ''; } })();
  const dataUrl = (f) => `data/${f}.json${VER ? `?v=${VER}` : ''}`;

  const FILES = ['model_temp', 'model_ec', 'model_info', 'lake_geometry', 'daily', 'station_daily', 'station_scores', 'dev_scores', 'loso_scores', 'importance', 'features', 'shap', 'survey_rel', 'drivers', 'data_status'];
  const TABS = ['intro', 'overview', 'map', 'trend', 'cause', 'spatial', 'corr', 'models', 'status', 'basin', 'faq'];
  const DEFAULT = { tab: 'overview', date: '2026-03-30', site: '팔당댐4', target: 'Temp' };
  const BASE6 = ['x', 'y', 'doy_sin', 'doy_cos', 'hour_sin', 'hour_cos'];
  const RIVERS = [['bukhan', '북한강(가평)', 'var(--c1)'], ['namhan', '남한강(양평)', 'var(--c2)'], ['gyeongan', '경안천', 'var(--c3)']];
  const TGT = {
    Temp: { key: 'temp', name: '수온', unit: '°C', dec: 2, sd: 1, model: 'model_temp', sel: 'F3',
      ramp: d3.piecewise(d3.interpolateRgb, ['#1a9850', '#66bd63', '#a6d96a', '#d9ef8b', '#ffffbf', '#fee08b', '#fdae61', '#f46d43', '#d73027', '#a50026']) },   // 낮음 초록 → 높음 빨강
    EC: { key: 'ec', name: 'EC', unit: 'μS/cm', dec: 1, sd: 0, model: 'model_ec', sel: 'F4',
      ramp: d3.piecewise(d3.interpolateRgb, ['#1a9850', '#66bd63', '#a6d96a', '#d9ef8b', '#ffffbf', '#fee08b', '#fdae61', '#f46d43', '#d73027', '#a50026']) },
  };
  const SEASONS = [['봄', [3, 4, 5], 'var(--c3)'], ['여름', [6, 7, 8], 'var(--c2)'], ['가을', [9, 10, 11], 'var(--c5)'], ['겨울', [12, 1, 2], 'var(--c1)']];
  const SEASON_DAYS = [['봄', '2024-04-17'], ['여름', '2025-07-11'], ['가을', '2023-10-27'], ['겨울', '2023-12-07']];
  const PERIODS = [['학습 · 1~11차', '2024-11-01'], ['개발검증 · 12~14차', '2025-04-18'], ['15~18차', '9999-12-31']];
  const DEV_FROM = '2024-11-02', DEV_TO = '2025-04-18';
  const D = {};                       // 자료
  const S = { ...DEFAULT, period: 90, corr: { v: 'up_temp_bukhan', L: 1 }, corrSite: 'all' };   // 선택 상태
  let playTimer = 0;

  const num = (v) => (v === null || v === undefined || v === '' ? NaN : Number(v));
  const has = (v) => v !== null && v !== undefined && v !== '';
  const dateLabel = (d) => d.replaceAll('-', '.');
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const T = () => TGT[S.target];
  const seasonOf = (date) => SEASONS.find(([, ms]) => ms.includes(Number(date.slice(5, 7))));
  const half = (v, d) => { const k = 10 ** d; return Math.round(v * k + Math.sign(v) * 1e-7) / k; };   // 반올림(…5는 올림, 포스터 값과 같게)
  const fx = (v, d) => (Number.isFinite(v) ? d3.format(`.${d}f`)(half(v, d)) : '—');

  // ---------------------------------------------------------------- 상태와 주소
  const readHash = () => {
    const p = new URLSearchParams(location.hash.slice(1));
    if (p.get('date')) S.date = p.get('date');
    if (p.get('site')) S.site = p.get('site');
    if (p.get('target') in TGT) S.target = p.get('target');
    if (TABS.includes(p.get('tab'))) S.tab = p.get('tab');
    else if (p.get('date') || p.get('site')) S.tab = 'map';
  };
  const writeHash = () => {
    const p = new URLSearchParams({ tab: S.tab, date: S.date, site: S.site, target: S.target });
    history.replaceState(null, '', '#' + p.toString());
  };
  const setState = (patch) => {
    const tabChanged = patch.tab && patch.tab !== S.tab;
    if (patch.tab && patch.tab !== 'map') stopPlay();
    Object.assign(S, patch);
    if (D.days) S.date = clampDate(S.date);
    writeHash();
    showTab(tabChanged);
    render();
  };
  const clampDate = (d) => {
    const a = D.days[0].date, b = D.days[D.days.length - 1].date;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d || '')) return DEFAULT.date;
    return d < a ? a : d > b ? b : d;
  };
  const shift = (d, n) => { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };

  // ---------------------------------------------------------------- 탭
  const showTab = (scroll) => {
    $$('.pw-tabs [data-tab]').forEach((b) => {
      const on = b.dataset.tab === S.tab;
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
    });
    $$('.pw-panel').forEach((p) => { p.hidden = p.dataset.panel !== S.tab; });
    // 휴대폰에서는 탭 줄이 옆으로 밀리므로 고른 탭이 보이게 가운데로 옮긴다.
    const tabsEl = document.querySelector('.pw-tabs'), cur = tabsEl && tabsEl.querySelector('[aria-selected="true"]');
    if (cur && tabsEl.scrollWidth > tabsEl.clientWidth) tabsEl.scrollLeft = (cur.offsetLeft - tabsEl.offsetLeft) - (tabsEl.clientWidth - cur.offsetWidth) / 2;
    if (scroll) {
      // 탭 줄은 위에 붙어 있으므로, 아래로 내려가 있을 때 탭을 바꾸면 새 화면의 처음(머리글 바로 아래)으로 올린다.
      const head = document.querySelector('.pw-head');
      const y0 = head ? head.getBoundingClientRect().bottom + window.scrollY : 0;
      if (window.scrollY > y0) window.scrollTo({ top: y0 });
    }
  };

  // ---------------------------------------------------------------- 숫자 채우기
  const fmt = (v, f) => {
    if (f === 'text') return String(v);
    const n = num(v);
    if (!Number.isFinite(n)) return '—';
    if (f === ',') return d3.format(',')(n);
    if (f === '0') return d3.format('d')(n);
    if (f && f[0] === 's') return d3.format('+.' + f.slice(1) + 'f')(half(n, Number(f.slice(1))));
    return d3.format('.' + (f || '2') + 'f')(half(n, Number(f || 2)));
  };
  const pick = (rows, where, row) => {
    if (!rows) return undefined;
    if (has(row)) return rows[Number(row)];
    if (!where) return undefined;
    const conds = where.split('&').map((p) => p.split('=').map(decodeURIComponent));
    return rows.find((r) => conds.every(([k, v]) => String(r[k]) === v));
  };
  const fillValues = () => {
    $$('[data-src]').forEach((e) => {
      let where = e.dataset.where;
      if (e.dataset.tmpl) where = e.dataset.tmpl.replace(/\{(\w+)\}/g, (_, k) => encodeURIComponent(S[k] ?? ''));
      const r = pick(D[e.dataset.src], where, e.dataset.row);
      const v = r ? r[e.dataset.field] : null;
      e.textContent = has(v) ? fmt(v, e.dataset.fmt) : '—';
    });
    $$('.pw-tname').forEach((e) => { e.textContent = S.target === 'Temp' ? '수온' : '전기전도도(EC)'; });
  };

  // ---------------------------------------------------------------- 모형(CatBoost 대칭 나무)
  const f32 = (v) => { const n = num(v); return Number.isFinite(n) ? Math.fround(n) : -Infinity; };   // 결측 = 가장 낮은 값
  const buildModel = (m) => {
    const T_ = m.trees.length, depth = m.trees[0][0].length, L = 1 << depth;
    const F = new Int16Array(T_ * depth), B = new Float32Array(T_ * depth), V = new Float64Array(T_ * L);
    m.trees.forEach(([f, b, v], k) => {
      for (let i = 0; i < depth; i++) { F[k * depth + i] = f[i]; B[k * depth + i] = b[i]; }
      for (let i = 0; i < L; i++) V[k * L + i] = v[i];
    });
    const scale = num(m.scale), bias = num(m.bias);
    const predict = (x) => {
      let s = 0;
      for (let k = 0; k < T_; k++) {
        let idx = 0;
        for (let i = 0; i < depth; i++) if (x[F[k * depth + i]] > B[k * depth + i]) idx |= 1 << i;
        s += V[k * L + idx];
      }
      return bias + scale * s;
    };
    return { predict, features: m.features, cache: new Map() };
  };
  const dayPhase = (date) => {
    const [y, m, d] = date.split('-').map(Number);
    const doy = (Date.UTC(y, m - 1, d) - Date.UTC(y, 0, 1)) / 864e5 + 1;
    const L = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 366 : 365;
    const ph = 2 * Math.PI * (doy - 1) / L;
    return [Math.sin(ph), Math.cos(ph)];
  };
  const dayRow = (date) => D.days[D.dayIdx.get(date ?? S.date)] || null;
  // 날짜 하나의 예측장: 격자마다 hour_from~hour_to시 매시 예측의 평균
  const field = (target, date) => {
    const M = D.models[target], day = dayRow(date);
    if (!day) return null;
    if (M.cache.has(day.date)) return M.cache.get(day.date);
    const info = D.minfo[target], fs = M.features, n = fs.length, x = new Float64Array(n);
    const [ds, dc] = dayPhase(day.date);
    const jx = fs.indexOf('x'), jy = fs.indexOf('y'), jhs = fs.indexOf('hour_sin'), jhc = fs.indexOf('hour_cos');
    fs.forEach((f, j) => { if (!BASE6.includes(f)) x[j] = f32(day[f]); });
    x[fs.indexOf('doy_sin')] = f32(ds); x[fs.indexOf('doy_cos')] = f32(dc);
    const cells = D.geo.cells, out = new Float64Array(cells.length), h0 = num(info.hour_from), h1 = num(info.hour_to), nh = h1 - h0 + 1;
    for (let h = h0; h <= h1; h++) {
      const ph = 2 * Math.PI * h / 24;
      x[jhs] = f32(Math.sin(ph)); x[jhc] = f32(Math.cos(ph));
      for (let i = 0; i < cells.length; i++) { x[jx] = f32(cells[i].x); x[jy] = f32(cells[i].y); out[i] += M.predict(x) / nh; }
    }
    M.cache.set(day.date, out);
    return out;
  };
  const surveyCells = (date) => (D.survey_cells || []).filter((r) => r.date === date);
  const niceDomain = (vals, step) => {
    const lo = Math.floor(d3.min(vals) / step) * step, hi = Math.ceil(d3.max(vals) / step) * step;
    return [lo, hi === lo ? lo + step : hi];
  };
  const stepOf = () => (S.target === 'Temp' ? 0.5 : 10);

  // ---------------------------------------------------------------- 공통: 말풍선, 축
  const tipOf = (box) => {
    let t = box.querySelector('.pw-tip');
    if (!t) { t = document.createElement('div'); t.className = 'pw-tip'; t.hidden = true; box.appendChild(t); }
    return t;
  };
  const showTip = (box, tip, lines, mx, my) => {
    tip.replaceChildren(...lines.map((s, i) => { const d = document.createElement('div'); if (i === 0) d.className = 'pw-tip-h'; d.textContent = s; return d; }));
    tip.hidden = false;
    const bw = box.clientWidth, tw = tip.offsetWidth, th = tip.offsetHeight;
    let left = mx + 12, top = my - th - 8;
    if (left + tw > bw) left = mx - tw - 12;
    if (left < 0) left = 0;
    if (top < 0) top = my + 14;
    tip.style.left = left + 'px'; tip.style.top = top + 'px';
  };
  const axisClean = (g) => g.attr('font-size', null).attr('font-family', null);
  const svgIn = (box, W, H, label) => d3.select(box).selectAll('svg').data([0]).join('svg').attr('viewBox', `0 0 ${W} ${H}`)
    .attr('width', '100%').attr('height', H).style('display', 'block').attr('role', 'img').attr('aria-label', label);

  // ---------------------------------------------------------------- 지도
  const drawMap = (box, cells, colorOf, label, stroke, maxH) => {
    const geo = D.geo, [x0, x1, y0, y1] = geo.ext, aspect = (y1 - y0) / (x1 - x0), t = T();
    let w = box.clientWidth || 300, h = w * aspect;
    if (h > (maxH || 560)) { h = maxH || 560; w = h / aspect; }
    const k = w / (x1 - x0), px = (x) => (x - x0) * k, py = (y) => (y1 - y) * k;
    const svg = d3.select(box).selectAll('svg').data([0]).join('svg')
      .attr('viewBox', `0 0 ${w} ${h}`).attr('width', '100%').attr('height', h)
      .style('max-width', w + 'px').style('display', 'block').style('margin-inline', 'auto')
      .attr('role', 'img').attr('aria-label', label);
    const line = d3.line().x((p) => px(p.x)).y((p) => py(p.y));
    svg.selectAll('path.pw-lakebg').data([geo.outline]).join('path').attr('class', 'pw-lakebg')
      .attr('d', (d) => line(d) + 'Z').style('fill', 'var(--bg)').style('stroke', 'none');
    const s = Math.max(1, 100 * k);
    svg.selectAll('rect.pw-cell').data(cells).join('rect').attr('class', 'pw-cell')
      .attr('x', (c) => px(c.x) - s / 2).attr('y', (c) => py(c.y) - s / 2).attr('width', s + 0.4).attr('height', s + 0.4)
      .style('fill', (c) => colorOf(c.v)).style('stroke', stroke ? 'var(--fg)' : 'none').style('stroke-width', stroke ? 0.3 : 0);
    svg.selectAll('path.pw-lake').data([geo.outline]).join('path').attr('class', 'pw-lake')
      .attr('d', (d) => line(d) + 'Z').style('fill', 'none').style('stroke', 'var(--muted)').style('stroke-width', 1).raise();
    svg.selectAll('path.pw-lakebg').lower();
    const tip = tipOf(box);
    svg.on('pointermove', (ev) => {
      const [mx, my] = d3.pointer(ev, box), [sx, sy] = d3.pointer(ev, svg.node());
      const vb = w / svg.node().getBoundingClientRect().width;
      const ux = sx * vb / k + x0, uy = y1 - sy * vb / k;
      let best = null, bd = Infinity;
      for (const c of cells) { const d = Math.abs(c.x - ux) + Math.abs(c.y - uy); if (d < bd) { bd = d; best = c; } }
      if (!best || bd > 160) { tip.hidden = true; return; }
      showTip(box, tip, [label, `${fx(best.v, t.dec)} ${t.unit}` + (best.n ? ` · 기록 ${best.n}개` : '')], mx, my);
    }).on('pointerleave', () => { tip.hidden = true; });
    svg.node().__proj = { px, py, k };
    return svg;
  };
  const drawLegend = (box, dom, t, nt) => {
    const w = Math.min(box.clientWidth || 300, 520), h = 40, m = { l: 12, r: 44 };
    const svg = d3.select(box).selectAll('svg').data([0]).join('svg').attr('viewBox', `0 0 ${w} ${h}`).attr('width', '100%').attr('height', h)
      .style('max-width', w + 'px').style('display', 'block').attr('role', 'img').attr('aria-label', `색 범위 ${dom[0]}~${dom[1]} ${t.unit}`);
    const gid = 'pw-ramp-' + box.id;
    const grad = svg.selectAll('defs').data([0]).join('defs').selectAll('linearGradient').data([0]).join('linearGradient').attr('id', gid);
    grad.selectAll('stop').data(d3.range(11)).join('stop').attr('offset', (i) => i / 10).style('stop-color', (i) => t.ramp(i / 10));
    svg.selectAll('rect.pw-bar').data([0]).join('rect').attr('class', 'pw-bar').attr('x', m.l).attr('y', 4)
      .attr('width', w - m.l - m.r).attr('height', 10).attr('rx', 2).style('fill', `url(#${gid})`);
    const x = d3.scaleLinear().domain(dom).range([m.l, w - m.r]);
    svg.selectAll('g.pw-axis').data([0]).join('g').attr('class', 'pw-axis').attr('transform', 'translate(0,16)')
      .call(d3.axisBottom(x).ticks(nt || Math.max(2, Math.floor((w - 40) / 70))).tickFormat((v) => d3.format(`.${nt && t.key === 'temp' ? 1 : t.sd}f`)(v)).tickSizeOuter(0)).call(axisClean);
    svg.selectAll('text.pw-unit').data([0]).join('text').attr('class', 'pw-unit').attr('x', w - 2).attr('y', 13).attr('text-anchor', 'end').text(t.unit);
  };
  const dayKind = (day) => (has(day.survey) ? 'survey' : day.lake_obs ? 'lake' : 'none');
  const renderDayStats = (day, f) => {
    const t = T(), box = document.getElementById('pw-day-stats'), k = t.key;
    const items = [
      ['호 평균 예측', `${fx(d3.mean(f), t.sd)} ${t.unit}`],
      ['격자 최저 ~ 최고', `${fx(d3.min(f), t.sd)} ~ ${fx(d3.max(f), t.sd)} ${t.unit}`],
      ...RIVERS.map(([r, name]) => [`${name} 전일 ${t.name}`, `${fx(num(day[`up_${k}_${r}_d1`]), t.sd)} ${t.unit}`]),
      ['세 하천 전일 총유량', `${fx(num(day.q_total_d1), 0)} m³/s`],
      ['양평 전일 기온 · 강수량', `${fx(num(day.air_yangpyeong_d1), 1)} °C · ${fx(num(day.rain_yangpyeong_d1), 1)} mm`],
    ];
    box.replaceChildren(...items.map(([a, b]) => { const d = el('div', 'pw-stat'); d.appendChild(el('span', '', a)); d.appendChild(el('b', '', b)); return d; }));
  };
  const renderMaps = () => {
    const t = T(), k = t.key, day = dayRow(), f = field(S.target, S.date);
    if (!f || !day) return;
    document.getElementById('pw-map-h').textContent = `날짜별 예측 ${t.name === 'EC' ? '전기전도도(EC)' : '수온'} 지도 · ${dateLabel(S.date)}`;
    const cells = surveyCells(S.date).filter((c) => has(c[`${k}_obs`]));
    const obs = cells.map((c) => ({ x: num(c.x), y: num(c.y), v: num(c[`${k}_obs`]), n: num(c[`${k}_n`]) }));
    const lo = cells.map((c) => ({ x: num(c.x), y: num(c.y), v: num(c[`${k}_loso`]) }));
    const dom = niceDomain(Array.from(f).concat(obs.map((c) => c.v), lo.map((c) => c.v)), stepOf());
    const scale = d3.scaleLinear().domain(dom).range([0, 1]).clamp(true), colorOf = (v) => t.ramp(scale(v));
    drawMap(document.getElementById('pw-map-pred'), D.geo.cells.map((c, i) => ({ x: c.x, y: c.y, v: f[i] })), colorOf, '예측 · 09~17시 평균', false);
    if (obs.length) {
      drawMap(document.getElementById('pw-map-obs'), obs, colorOf, '관측 · 수표면 셀 평균', true);
      drawMap(document.getElementById('pw-map-loso'), lo, colorOf, '조사일 제외 예측 · 셀 평균', true);
    }
    drawLegend(document.getElementById('pw-legend'), dom, t);
    renderDayStats(day, f);
  };

  // ---------------------------------------------------------------- 측정망 지점
  const renderStation = () => {
    const t = T(), k = t.key, box = document.getElementById('pw-station-chart');
    const rows = D.station.filter((r) => r.site === S.site).map((r) => {
      const day = dayRow(r.date);
      return { t: new Date(r.date + 'T00:00:00Z'), date: r.date, p: num(r[`${k}_pred`]), o: num(r[`${k}_obs`]), po: num(r[`${k}_pred_at_obs`]),
        miss: day ? num(day[`${k}_missing`]) : 0 };
    });
    if (!rows.length) { d3.select(box).selectAll('svg').remove(); return; }
    const W = box.clientWidth || 600, H = 288, m = { t: 22, r: 14, b: 26, l: 46 };
    const svg = svgIn(box, W, H, `${S.site} ${t.name} 예측과 관측 시계열`);
    const x = d3.scaleUtc(d3.extent(rows, (r) => r.t), [m.l, W - m.r]);
    const vals = rows.flatMap((r) => [r.miss > 0 ? NaN : r.p, r.o]).filter(Number.isFinite);
    const y = d3.scaleLinear(d3.extent(vals), [H - m.b, m.t]).nice();
    const b0 = new Date(DEV_FROM + 'T00:00:00Z'), b1 = new Date(DEV_TO + 'T00:00:00Z');
    svg.selectAll('rect.pw-band').data([0]).join('rect').attr('class', 'pw-band')
      .attr('x', x(b0)).attr('y', m.t).attr('width', Math.max(0, x(b1) - x(b0))).attr('height', H - m.t - m.b).style('fill', 'var(--band)');
    svg.selectAll('text.pw-bandlab').data([['개발검증 기간', x(b0) + 4]]).join('text').attr('class', 'pw-bandlab')
      .attr('x', (d) => d[1]).attr('y', 14).text((d) => d[0]);
    svg.selectAll('g.pw-gridline').data([0]).join('g').attr('class', 'pw-gridline').attr('transform', `translate(${m.l},0)`)
      .call(d3.axisLeft(y).ticks(5).tickSize(-(W - m.l - m.r)).tickFormat('')).call(axisClean);
    svg.selectAll('g.pw-ax-x').data([0]).join('g').attr('class', 'pw-axis pw-ax-x').attr('transform', `translate(0,${H - m.b})`)
      .call(d3.axisBottom(x).ticks(Math.max(2, Math.floor((W - m.l - m.r) / 80))).tickFormat(d3.utcFormat('%y.%m')).tickSizeOuter(0)).call(axisClean);
    svg.selectAll('g.pw-ax-y').data([0]).join('g').attr('class', 'pw-axis pw-ax-y').attr('transform', `translate(${m.l},0)`)
      .call(d3.axisLeft(y).ticks(5).tickSizeOuter(0)).call(axisClean);
    svg.selectAll('text.pw-ylab').data([0]).join('text').attr('class', 'pw-ylab').attr('x', m.l - 4).attr('y', m.t - 8).attr('text-anchor', 'end').text(t.unit);
    const ln = d3.line().defined((r) => Number.isFinite(r.p) && !(r.miss > 0)).x((r) => x(r.t)).y((r) => y(r.p));
    svg.selectAll('path.pw-pred').data([rows]).join('path').attr('class', 'pw-pred').attr('d', ln)
      .style('fill', 'none').style('stroke', 'var(--accent)').style('stroke-width', 1.5).style('stroke-linejoin', 'round').style('stroke-linecap', 'round');
    svg.selectAll('circle.pw-obs').data(rows.filter((r) => Number.isFinite(r.o))).join('circle').attr('class', 'pw-obs')
      .attr('cx', (r) => x(r.t)).attr('cy', (r) => y(r.o)).attr('r', 2.6).style('fill', 'var(--fg)').style('stroke', 'var(--panel)').style('stroke-width', 0.8);
    const cur = rows.find((r) => r.date === S.date);
    svg.selectAll('line.pw-cur').data(cur ? [cur] : []).join('line').attr('class', 'pw-cur')
      .attr('x1', (r) => x(r.t)).attr('x2', (r) => x(r.t)).attr('y1', m.t).attr('y2', H - m.b)
      .style('stroke', 'var(--warn)').style('stroke-width', 1).style('stroke-dasharray', '3 3');
    const tip = tipOf(box);
    const near = (ev) => {
      const [sx] = d3.pointer(ev, svg.node()), vb = W / svg.node().getBoundingClientRect().width;
      return rows[d3.bisector((r) => r.t).center(rows, x.invert(sx * vb))];
    };
    svg.style('cursor', 'pointer').on('pointermove', (ev) => {
      const r = near(ev); if (!r) return;
      const [mx, my] = d3.pointer(ev, box);
      const lines = [`${dateLabel(r.date)}`, `예측(09~17시 평균) ${Number.isFinite(r.p) && !(r.miss > 0) ? fx(r.p, t.dec) + ' ' + t.unit : '입력 결측'}`];
      if (Number.isFinite(r.o)) lines.push(`관측(층 평균) ${fx(r.o, t.dec)} ${t.unit}`, `관측 시각 예측 ${fx(r.po, t.dec)} ${t.unit}`);
      showTip(box, tip, lines, mx, my);
    }).on('pointerleave', () => { tip.hidden = true; })
      .on('click', (ev) => { const r = near(ev); if (r) setState({ date: r.date }); });
    const e = D.station_scores.find((r) => r.target === S.target && r.site === S.site) || {};
    const st = [
      ['개발검증 기간 RMSE · 학습에 안 쓴 모형', `${fx(num(e.dev_rmse), t.dec)} ${t.unit}`],
      ['개발검증 기간 평균 편향', `${Number.isFinite(num(e.dev_bias)) ? d3.format(`+.${t.dec}f`)(num(e.dev_bias)) : '—'} ${t.unit}`],
      ['개발검증 기간 관측일', `${fx(num(e.dev_days), 0)}일`],
      ['전체 기간 RMSE · 최종 모형 적합값', `${fx(num(e.fit_rmse), t.dec)} ${t.unit} · ${fx(num(e.fit_days), 0)}일`],
    ];
    document.getElementById('pw-station-stats').replaceChildren(...st.map(([a, b]) => { const d = el('div', 'pw-stat'); d.appendChild(el('span', '', a)); d.appendChild(el('b', '', b)); return d; }));
  };

  // ---------------------------------------------------------------- 조사일별 오차(조사일 제외 검증)
  const seasonKey = (box) => {
    box.replaceChildren(...SEASONS.map(([s, , c]) => { const sp = el('span'); const i = el('i', 'pw-sw'); i.style.background = c; sp.appendChild(i); sp.appendChild(document.createTextNode(s)); return sp; }));
  };
  const renderSurveys = () => {
    const t = T(), box = document.getElementById('pw-survey-chart');
    seasonKey(document.getElementById('pw-survey-key'));
    document.getElementById('pw-survey-h').textContent = `조사일별 ${t.name} 오차: 그 조사일을 빼고 학습한 CatBoost ${t.sel}`;
    const rows = D.loso_scores.filter((r) => r.target === S.target).map((r) => ({ s: String(r.survey), date: r.date, v: num(r.rmse), r }));
    const W = box.clientWidth || 600, H = 288, m = { t: 22, r: 10, b: 26, l: 40 };
    const svg = svgIn(box, W, H, '조사일별 균형 RMSE');
    const x = d3.scaleBand(rows.map((r) => r.s), [m.l, W - m.r]).paddingInner(0.25).paddingOuter(0.1);
    const y = d3.scaleLinear([0, d3.max(rows, (r) => r.v)], [H - m.b, m.t]).nice();
    const mean = d3.mean(rows, (r) => r.v);
    svg.selectAll('g.pw-gridline').data([0]).join('g').attr('class', 'pw-gridline').attr('transform', `translate(${m.l},0)`)
      .call(d3.axisLeft(y).ticks(5).tickSize(-(W - m.l - m.r)).tickFormat('')).call(axisClean);
    const every = x.bandwidth() < 18 ? 2 : 1;
    svg.selectAll('g.pw-ax-x').data([0]).join('g').attr('class', 'pw-axis pw-ax-x').attr('transform', `translate(0,${H - m.b})`)
      .call(d3.axisBottom(x).tickValues(x.domain().filter((_, i) => i % every === 0)).tickFormat((s) => s + '차').tickSizeOuter(0)).call(axisClean);
    svg.selectAll('g.pw-ax-y').data([0]).join('g').attr('class', 'pw-axis pw-ax-y').attr('transform', `translate(${m.l},0)`)
      .call(d3.axisLeft(y).ticks(5).tickSizeOuter(0)).call(axisClean);
    svg.selectAll('text.pw-ylab').data([0]).join('text').attr('class', 'pw-ylab').attr('x', m.l - 4).attr('y', m.t - 8).attr('text-anchor', 'end').text(t.unit);
    const isSurvey = rows.some((r) => r.date === S.date);
    svg.selectAll('rect.pw-sbar').data(rows).join('rect').attr('class', 'pw-sbar')
      .attr('x', (d) => x(d.s)).attr('width', x.bandwidth()).attr('y', (d) => y(d.v)).attr('height', (d) => y(0) - y(d.v)).attr('rx', 1.5)
      .style('fill', (d) => seasonOf(d.date)[2]).style('opacity', (d) => (isSurvey && d.date !== S.date ? 0.4 : 1)).style('cursor', 'pointer');
    svg.selectAll('line.pw-mean').data([mean]).join('line').attr('class', 'pw-mean').attr('x1', m.l).attr('x2', W - m.r).attr('y1', (v) => y(v)).attr('y2', (v) => y(v))
      .style('stroke', 'var(--fg)').style('stroke-width', 1).style('stroke-dasharray', '4 3');
    svg.selectAll('text.pw-meanlab').data([mean]).join('text').attr('class', 'pw-bandlab pw-meanlab').attr('x', m.l + 4).attr('y', m.t + 2)
      .attr('text-anchor', 'start').text((v) => `점선: 18회 평균 ${fx(v, t.sd + 1)} ${t.unit}`);
    const tip = tipOf(box);
    svg.selectAll('rect.pw-sbar').on('pointermove', (ev, d) => {
      const [mx, my] = d3.pointer(ev, box), r = d.r;
      showTip(box, tip, [`${d.s}차 · ${dateLabel(d.date)} · ${seasonOf(d.date)[0]}`, `RMSE ${fx(num(r.rmse), t.dec)} ${t.unit} · MAE ${fx(num(r.mae), t.dec)}`,
        `편향 ${d3.format(`+.${t.dec}f`)(num(r.bias))} ${t.unit}`, `100 m 셀 ${r.cells}개 · 관측 평균 ${fx(num(r.obs_mean), t.sd)} ${t.unit}`], mx, my);
    }).on('pointerleave', () => { tip.hidden = true; }).on('click', (ev, d) => setState({ tab: 'spatial', date: d.date }));
  };

  // ---------------------------------------------------------------- 소개: 세 하천 계절 값
  const renderRivers = () => {
    const t = T(), k = t.key, box = document.getElementById('pw-rivers');
    const keyOf = (r) => `up_${k}_${r}_d1`;
    const st = SEASONS.map(([s, ms]) => {
      const rows = D.days.filter((r) => ms.includes(Number(r.date.slice(5, 7))));
      const full = rows.filter((r) => RIVERS.every(([rr]) => Number.isFinite(num(r[keyOf(rr)]))));
      return { s, means: RIVERS.map(([rr]) => d3.mean(rows, (r) => num(r[keyOf(rr)]))),
        spread: d3.mean(full, (r) => d3.max(RIVERS, ([rr]) => num(r[keyOf(rr)])) - d3.min(RIVERS, ([rr]) => num(r[keyOf(rr)]))) };
    });
    const W = box.clientWidth || 360, H = 230, m = { t: 26, r: 8, b: 24, l: 36 };
    const svg = svgIn(box, W, H, `상류 세 하천의 계절별 평균 전일 ${t.name}`);
    const x = d3.scaleBand(st.map((d) => d.s), [m.l, W - m.r]).paddingInner(0.28).paddingOuter(0.08);
    const xi = d3.scaleBand(RIVERS.map((r) => r[0]), [0, x.bandwidth()]).padding(0.1);
    const y = d3.scaleLinear([0, d3.max(st, (d) => d3.max(d.means))], [H - m.b, m.t]).nice();
    svg.selectAll('g.pw-gridline').data([0]).join('g').attr('class', 'pw-gridline').attr('transform', `translate(${m.l},0)`)
      .call(d3.axisLeft(y).ticks(4).tickSize(-(W - m.l - m.r)).tickFormat('')).call(axisClean);
    svg.selectAll('g.pw-ax-x').data([0]).join('g').attr('class', 'pw-axis pw-ax-x').attr('transform', `translate(0,${H - m.b})`)
      .call(d3.axisBottom(x).tickSizeOuter(0)).call(axisClean);
    svg.selectAll('g.pw-ax-y').data([0]).join('g').attr('class', 'pw-axis pw-ax-y').attr('transform', `translate(${m.l},0)`)
      .call(d3.axisLeft(y).ticks(4).tickSizeOuter(0)).call(axisClean);
    svg.selectAll('text.pw-ylab').data([0]).join('text').attr('class', 'pw-ylab').attr('x', m.l - 4).attr('y', m.t - 10).attr('text-anchor', 'end').text(t.unit);
    const bars = st.flatMap((d) => RIVERS.map(([rr, name, c], i) => ({ s: d.s, k: rr, name, c, v: d.means[i] })));
    svg.selectAll('rect.pw-rbar').data(bars).join('rect').attr('class', 'pw-rbar')
      .attr('x', (d) => x(d.s) + xi(d.k)).attr('width', xi.bandwidth()).attr('y', (d) => y(d.v)).attr('height', (d) => y(0) - y(d.v)).attr('rx', 1.5)
      .style('fill', (d) => d.c);
    const key = svg.selectAll('g.pw-rkey').data(RIVERS).join('g').attr('class', 'pw-rkey');
    let kx = m.l;
    key.each(function ([, name, c]) {
      const g = d3.select(this).attr('transform', `translate(${kx},6)`);
      g.selectAll('rect').data([0]).join('rect').attr('width', 9).attr('height', 9).attr('rx', 2).style('fill', c);
      const tx = g.selectAll('text').data([0]).join('text').attr('x', 13).attr('y', 8.5).text(name);
      kx += 13 + tx.node().getComputedTextLength() + 14;
    });
    const tip = tipOf(box);
    svg.selectAll('rect.pw-rbar').on('pointermove', (ev, d) => {
      const [mx, my] = d3.pointer(ev, box);
      showTip(box, tip, [`${d.s} · ${d.name}`, `평균 전일 ${t.name} ${fx(d.v, t.sd)} ${t.unit}`], mx, my);
    }).on('pointerleave', () => { tip.hidden = true; });
    const su = st.find((d) => d.s === '여름'), wi = st.find((d) => d.s === '겨울');
    const lo = RIVERS[d3.minIndex(su.means)][1], hi = RIVERS[d3.maxIndex(su.means)][1];
    document.getElementById('pw-rivers-note').textContent = S.target === 'Temp'
      ? `여름에는 ${lo}이 가장 차고 ${hi}이 가장 따뜻하다. 같은 날 세 하천의 수온 차이(최고 − 최저)는 여름 평균 ${fx(su.spread, 1)} °C, 겨울 평균 ${fx(wi.spread, 1)} °C다. 성질이 다른 세 물이 좁은 호 안에서 만나, 같은 날에도 어느 물이 어디까지 들어왔는지에 따라 수질이 달라진다.`
      : `EC는 ${lo}이 가장 낮고 ${hi}이 가장 높다(여름 평균). 같은 날 세 하천의 EC 차이(최고 − 최저)는 여름 평균 ${fx(su.spread, 0)} μS/cm, 겨울 평균 ${fx(wi.spread, 0)} μS/cm다. 하천마다 값이 달라 EC는 세 물이 어디서 얼마나 섞였는지 보여주는 추적자 역할을 한다.`;
  };

  // ---------------------------------------------------------------- 소개: 조사 차수와 기간
  const periodOf = (date) => PERIODS.findIndex(([, end]) => date <= end);
  const renderTimeline = () => {
    const box = document.getElementById('pw-timeline'), k = T().key;
    const days = D.days.map((r) => ({ t: new Date(r.date + 'T00:00:00Z'), date: r.date, p: periodOf(r.date), miss: num(r[`${k}_missing`]), survey: r.survey, lake: r.lake_obs }));
    const W = box.clientWidth || 700, narrow = W < 560, H = narrow ? 186 : 170, m = { t: 26, r: 12, b: 24, l: narrow ? 8 : 74 };
    const svg = svgIn(box, W, H, '조사 차수와 기간 나누기');
    const t0 = days[0].t, t1 = new Date(days[days.length - 1].t.getTime() + 864e5);
    const x = d3.scaleUtc([t0, t1], [m.l, W - m.r]);
    const ext = PERIODS.map(([lab], i) => {
      const ds = days.filter((d) => d.p === i);
      return { i, lab, a: ds[0].t, b: new Date(ds[ds.length - 1].t.getTime() + 864e5) };
    });
    const yS = 40, yO = narrow ? 114 : 104, yM = narrow ? 134 : 124;
    svg.selectAll('rect.pw-tband').data(ext).join('rect').attr('class', 'pw-tband')
      .attr('x', (d) => x(d.a)).attr('width', (d) => Math.max(0, x(d.b) - x(d.a))).attr('y', m.t).attr('height', H - m.t - m.b)
      .style('fill', (d) => (d.i === 2 ? 'var(--test-band)' : d.i === 1 ? 'var(--band-2)' : 'var(--band)'));
    svg.selectAll('text.pw-tbandlab').data(ext).join('text').attr('class', 'pw-tbandlab')
      .attr('x', (d) => x(d.a) + 4).attr('y', m.t - 8).text((d) => d.lab);
    svg.selectAll('text.pw-trow').data(narrow ? [] : [['현장 조사', yS + 4], ['측정망 관측', yO + 4], ['입력 결측', yM + 4]]).join('text').attr('class', 'pw-trow')
      .attr('x', m.l - 8).attr('y', (d) => d[1]).attr('text-anchor', 'end').text((d) => d[0]);
    svg.selectAll('line.pw-tobs').data(days.filter((d) => d.lake)).join('line').attr('class', 'pw-tobs')
      .attr('x1', (d) => x(d.t) + 1).attr('x2', (d) => x(d.t) + 1).attr('y1', yO - 6).attr('y2', yO + 6)
      .style('stroke', 'var(--fg)').style('stroke-width', 1).style('opacity', 0.55);
    svg.selectAll('line.pw-tmiss').data(days.filter((d) => d.miss > 0)).join('line').attr('class', 'pw-tmiss')
      .attr('x1', (d) => x(d.t)).attr('x2', (d) => x(d.t)).attr('y1', yM - 6).attr('y2', yM + 6)
      .style('stroke', 'var(--warn)').style('stroke-width', 1.2);
    const sv = days.filter((d) => has(d.survey));
    const g = svg.selectAll('g.pw-tsv').data(sv).join((en) => { const gg = en.append('g').attr('class', 'pw-tsv'); gg.append('circle'); gg.append('text'); return gg; })
      .attr('transform', (d, i) => `translate(${x(d.t)},${yS + (narrow ? (i % 3) * 19 : (i % 2 ? 26 : 0))})`).style('cursor', 'pointer');
    g.select('circle').attr('r', narrow ? 7.5 : 9).style('fill', (d) => (d.p === 2 ? 'var(--ok)' : d.p === 1 ? 'var(--accent-ink)' : 'var(--accent)'))
      .style('stroke', 'var(--panel)').style('stroke-width', 1.5);
    g.select('text').attr('class', 'pw-tsvlab').attr('text-anchor', 'middle').attr('dy', '0.35em').text((d) => d.survey);
    svg.selectAll('line.pw-tsvstem').data(narrow ? [] : sv.filter((d, i) => i % 2)).join('line').attr('class', 'pw-tsvstem')
      .attr('x1', (d) => x(d.t)).attr('x2', (d) => x(d.t)).attr('y1', yS + 8).attr('y2', yS + 17).style('stroke', 'var(--line)');
    svg.selectAll('g.pw-ax-x').data([0]).join('g').attr('class', 'pw-axis pw-ax-x').attr('transform', `translate(0,${H - m.b})`)
      .call(d3.axisBottom(x).ticks(d3.utcMonth.every(narrow ? 6 : 3)).tickFormat(d3.utcFormat('%y.%m')).tickSizeOuter(0)).call(axisClean);
    const tip = tipOf(box);
    g.on('pointermove', (ev, d) => {
      const [mx, my] = d3.pointer(ev, box);
      showTip(box, tip, [`${d.survey}차 조사 · ${dateLabel(d.date)}`, PERIODS[d.p][0], '누르면 예측 지도로'], mx, my);
    }).on('pointerleave', () => { tip.hidden = true; }).on('click', (ev, d) => setState({ tab: 'map', date: d.date }));
  };

  // ---------------------------------------------------------------- 소개: 계절별 예측
  const renderSeasons = () => {
    const t = T(), box = document.getElementById('pw-seasons');
    document.getElementById('pw-season-h').textContent = `계절별 예측 ${t.name === 'EC' ? '전기전도도(EC)' : '수온'} · CatBoost ${t.sel}`;
    if (box.dataset.target !== S.target) { box.replaceChildren(); box.dataset.target = S.target; }
    if (!box.children.length) {
      SEASON_DAYS.forEach(([s, d], i) => {
        const f = el('figure', 'pw-mapfig pw-season');
        const cap = el('figcaption'); cap.appendChild(el('b', '', s)); cap.appendChild(document.createTextNode(` · ${dateLabel(d)}`));
        const mp = el('div', 'pw-map pw-map-sm'); mp.dataset.date = d;
        const lg = el('div', 'pw-legend pw-legend-sm'); lg.id = `pw-season-lg-${i}`;
        const note = el('p', 'pw-note pw-season-note');
        f.append(cap, mp, lg, note); box.appendChild(f);
      });
    }
    const small = t.key === 'temp' ? 0.2 : 5;
    Array.from(box.children).forEach((fig, i) => {
      const d = SEASON_DAYS[i][1], f = field(S.target, d), mp = fig.querySelector('.pw-map');
      const dom = niceDomain(Array.from(f), small);
      const scale = d3.scaleLinear().domain(dom).range([0, 1]).clamp(true), colorOf = (v) => t.ramp(scale(v));
      const svg = drawMap(mp, D.geo.cells.map((c, j) => ({ x: c.x, y: c.y, v: f[j] })), colorOf, `${SEASON_DAYS[i][0]} 예측`, false, 300);
      svg.style('cursor', 'pointer').on('click', () => setState({ tab: 'map', date: d }));
      drawLegend(fig.querySelector('.pw-legend'), dom, t, 3);
      const lr = D.loso_scores.find((r) => r.target === S.target && r.date === d);
      fig.querySelector('.pw-season-note').textContent = `${dayRow(d).survey}차 · 호 평균 ${fx(d3.mean(f), t.sd)} ${t.unit} · 조사일 제외 RMSE ${lr ? fx(num(lr.rmse), t.dec) : '—'}`;
    });
  };

  // ---------------------------------------------------------------- 모델 성능: 개발검증 막대
  const FCAT = [['F0', 'F0 GAM'], ['F1', 'F1 +상류'], ['F2', 'F2 +유량'], ['F3', 'F3 +기상'], ['F4', 'F4 +창']];
  const renderDevChart = () => {
    const t = T(), box = document.getElementById('pw-dev-chart');
    const rows = D.dev_scores.filter((r) => r.target === S.target);
    const gam = rows.find((r) => r.model === 'GAM'), sel = rows.find((r) => r.selected);
    document.getElementById('pw-dev-h').textContent = `${t.name === 'EC' ? 'EC' : '수온'} 균형 RMSE: CatBoost ${sel.features}가 ${fx(num(sel.rmse), t.dec + 1)} ${t.unit}로 가장 낮았다`;
    document.getElementById('pw-dev-rows').textContent = d3.format(',')(sel.rows);
    const W = box.clientWidth || 600, H = 300, m = { t: 26, r: 8, b: 30, l: 44 };
    const svg = svgIn(box, W, H, `${t.name} 개발검증 균형 RMSE 비교`);
    const x = d3.scaleBand(FCAT.map((c) => c[0]), [m.l, W - m.r]).paddingInner(0.22).paddingOuter(0.06);
    const xi = d3.scaleBand(['RF', 'CatBoost'], [0, x.bandwidth()]).padding(0.08);
    const y = d3.scaleLinear([0, d3.max(rows, (r) => num(r.rmse)) * 1.1], [H - m.b, m.t]).nice();
    svg.selectAll('g.pw-gridline').data([0]).join('g').attr('class', 'pw-gridline').attr('transform', `translate(${m.l},0)`)
      .call(d3.axisLeft(y).ticks(5).tickSize(-(W - m.l - m.r)).tickFormat('')).call(axisClean);
    svg.selectAll('g.pw-ax-x').data([0]).join('g').attr('class', 'pw-axis pw-ax-x').attr('transform', `translate(0,${H - m.b})`)
      .call(d3.axisBottom(x).tickFormat((c) => FCAT.find((q) => q[0] === c)[1]).tickSizeOuter(0)).call(axisClean);
    svg.selectAll('g.pw-ax-y').data([0]).join('g').attr('class', 'pw-axis pw-ax-y').attr('transform', `translate(${m.l},0)`)
      .call(d3.axisLeft(y).ticks(5).tickSizeOuter(0)).call(axisClean);
    svg.selectAll('text.pw-ylab').data([0]).join('text').attr('class', 'pw-ylab').attr('x', m.l - 4).attr('y', m.t - 10).attr('text-anchor', 'end').text(t.unit);
    const bars = rows.map((r) => {
      const isG = r.model === 'GAM';
      const bx = isG ? x('F0') + x.bandwidth() * 0.18 : x(r.features) + xi(r.model);
      const bw = isG ? x.bandwidth() * 0.64 : xi.bandwidth();
      return { r, bx, bw, v: num(r.rmse) };
    });
    const fill = (d) => (d.r.model === 'GAM' ? 'var(--muted-bar)' : d.r.model === 'RF' ? 'var(--panel)' : d.r.selected ? 'var(--accent)' : 'color-mix(in srgb, var(--accent) 38%, var(--panel))');
    svg.selectAll('rect.pw-dbar').data(bars).join('rect').attr('class', 'pw-dbar')
      .attr('x', (d) => d.bx).attr('width', (d) => d.bw).attr('y', (d) => y(d.v)).attr('height', (d) => y(0) - y(d.v)).attr('rx', 1.5)
      .style('fill', fill).style('stroke', (d) => (d.r.model === 'RF' ? 'var(--muted)' : 'none')).style('stroke-width', 1.3);
    svg.selectAll('text.pw-dval').data(bars).join('text').attr('class', 'pw-dval').attr('x', (d) => d.bx + d.bw / 2).attr('y', (d) => y(d.v) - 4)
      .attr('text-anchor', 'middle').style('font-weight', (d) => (d.r.selected ? 700 : 400))
      .style('fill', (d) => (d.r.selected ? 'var(--accent-ink)' : 'var(--fg)')).text((d) => fx(d.v, S.target === 'Temp' ? 3 : 2));
    svg.selectAll('line.pw-gamref').data([num(gam.rmse)]).join('line').attr('class', 'pw-gamref').attr('x1', m.l).attr('x2', W - m.r)
      .attr('y1', (v) => y(v)).attr('y2', (v) => y(v)).style('stroke', 'var(--fg)').style('stroke-width', 1).style('stroke-dasharray', '4 3').style('opacity', 0.6);
    const tip = tipOf(box);
    svg.selectAll('rect.pw-dbar').on('pointermove', (ev, d) => {
      const [mx, my] = d3.pointer(ev, box), r = d.r;
      showTip(box, tip, [`${r.model === 'RF' ? '랜덤포레스트' : r.model} ${r.features} · 입력 ${r.inputs}개${r.selected ? ' · 선정' : ''}`,
        `RMSE ${fx(num(r.rmse), t.dec + 1)} · MAE ${fx(num(r.mae), t.dec)} ${t.unit}`, `R² ${fx(num(r.r2), 3)} · 편향 ${d3.format(`+.${t.dec}f`)(num(r.bias))} ${t.unit}`,
        `GAM 대비 ${d3.format(`+.${t.dec + 1}f`)(num(r.rmse) - num(gam.rmse))} ${t.unit}`], mx, my);
    }).on('pointerleave', () => { tip.hidden = true; });
  };

  // ---------------------------------------------------------------- 모델 성능: 상세 표
  const DEV_COLS = [['rmse', 'min', 1, 'pw-gsep'], ['mae', 'min', 0], ['r2', 'max', -1], ['bias', null, 0], ['rmse_lake', 'min', 0, 'pw-gsep'],
    ['rmse_surface', 'min', 0], ['rmse_s12', 'min', 0, 'pw-gsep'], ['rmse_s13', 'min', 0], ['rmse_s14', 'min', 0]];
  const renderDevTable = () => {
    const t = T(), rows = D.dev_scores.filter((r) => r.target === S.target), gam = rows.find((r) => r.model === 'GAM');
    const tbody = document.querySelector('#pw-dev-table tbody');
    tbody.replaceChildren();
    const best = Object.fromEntries(DEV_COLS.filter((c) => c[1]).map(([k, how]) => [k, (how === 'min' ? d3.min : d3.max)(rows, (r) => num(r[k]))]));
    const groups = [['GAM', 'GAM 기준모형'], ['RF', '랜덤포레스트'], ['CatBoost', 'CatBoost']];
    for (const [mdl, name] of groups) {
      for (const r of rows.filter((q) => q.model === mdl)) {
        const tr = el('tr', r.selected ? 'pw-final' : '');
        const th = el('th', 'pw-l pw-stick'); th.scope = 'row';
        th.appendChild(el('b', '', `${name} ${r.features}`));
        th.appendChild(el('span', 'pw-sub', `입력 ${r.inputs}개${r.selected ? ' · 선정' : ''}`));
        tr.appendChild(th);
        for (const [k, how, extra, cls] of DEV_COLS) {
          const v = num(r[k]), d = k === 'r2' ? 3 : (k === 'rmse' ? t.dec + 1 : t.dec);
          const txt = k === 'bias' ? d3.format(`+.${d}f`)(v) : fx(v, d);
          tr.appendChild(el('td', [cls, how && v === best[k] ? 'pw-best' : ''].filter(Boolean).join(' '), txt));
        }
        const dd = num(r.rmse) - num(gam.rmse);
        tr.appendChild(el('td', 'pw-gsep ' + (r.model === 'GAM' ? 'pw-muted' : dd < 0 ? 'pw-good' : 'pw-badc'), r.model === 'GAM' ? '기준' : d3.format(`+.${t.dec + 1}f`)(dd)));
        tbody.appendChild(tr);
      }
    }
  };

  // ---------------------------------------------------------------- 중요도
  const hbars = (box, rows, label, hi) => {
    const W = box.clientWidth || 400, rowH = 24, H = rows.length * rowH + 8;
    const svg = svgIn(box, W, H, label);
    const labs = svg.selectAll('text.pw-ilab').data(rows).join('text').attr('class', 'pw-ilab').attr('y', (d, i) => i * rowH + 16).text((d) => d.k);
    const lw = d3.max(labs.nodes(), (n) => n.getComputedTextLength()) || 120;
    labs.attr('x', lw + 4).attr('text-anchor', 'end');
    const x = d3.scaleLinear([0, d3.max(rows, (d) => d.v)], [lw + 12, W - 44]);
    svg.selectAll('rect.pw-ibar').data(rows).join('rect').attr('class', 'pw-ibar').attr('x', x(0)).attr('y', (d, i) => i * rowH + 5)
      .attr('width', (d) => Math.max(1, x(d.v) - x(0))).attr('height', 14).attr('rx', 2)
      .style('fill', (d, i) => (i < hi ? 'var(--accent)' : 'var(--muted-bar)'));
    svg.selectAll('text.pw-ival').data(rows).join('text').attr('class', 'pw-ival').attr('x', (d) => x(d.v) + 4).attr('y', (d, i) => i * rowH + 16)
      .text((d) => d3.format('.1f')(d.v));
  };
  const renderImportance = () => {
    const t = T(), rows = D.importance.filter((r) => r.target === S.target);
    document.getElementById('pw-imp-h').textContent = `입력별 중요도 · ${t.name === 'EC' ? 'EC' : '수온'} CatBoost ${t.sel}`;
    const g = d3.rollups(rows, (v) => d3.sum(v, (r) => num(r.share)), (r) => r.group).map(([k, v]) => ({ k, v })).sort((a, b) => b.v - a.v);
    hbars(document.getElementById('pw-importance-g'), g, '정보원별 중요도', 2);
    const top = rows.map((r) => ({ k: r.label, v: num(r.share) })).sort((a, b) => b.v - a.v).slice(0, 10);
    hbars(document.getElementById('pw-importance'), top, '입력별 중요도 상위 10개', 3);
    const mi = D.minfo[S.target];
    const defs = [
      ['알고리즘', `CatBoost 회귀 · ${mi.feature_set}(입력 ${mi.inputs}개) · 깊이 ${mi.depth} · l2 ${mi.l2} · 나무 ${d3.format(',')(mi.trees)}그루 · 학습률 ${mi.learning_rate}`],
      ['학습 자료', `${d3.format(',')(mi.train_rows)}행 · 수표면 1~18차 ${d3.format(',')(mi.surface_rows)}행 + 측정망 ${d3.format(',')(mi.lake_rows)}행(${mi.lake_dates}일)`],
      ['기간', `${dateLabel(mi.train_from)} ~ ${dateLabel(mi.train_to)}`],
      ['지도 계산', `09~17시 매시 예측 평균 · 100 m 격자 ${d3.format(',')(D.geo.cells.length)}칸 · 브라우저에서 나무를 직접 계산`],
      ['자료 생성일', mi.built_at],
    ];
    document.getElementById('pw-model-defs').replaceChildren(...defs.flatMap(([a, b]) => [el('dt', '', a), el('dd', '', b)]));
  };

  // ---------------------------------------------------------------- 유역·자료: 유역도
  // 지점 종류: 기호와 색. kind 값은 scripts/build_basin.py의 SITE_KINDS와 같다.
  const KINDS = {
    lake_wq: { name: '팔당호 수질측정망', sym: d3.symbolCircle, c: 'var(--k-lake)' },
    auto_wq: { name: '한강 수질자동측정망 · 모형 입력(F1~)', sym: d3.symbolTriangle, c: 'var(--k-auto)' },
    flow: { name: '방류량·유량 · 모형 입력(F2~)', sym: d3.symbolSquare, c: 'var(--k-flow)' },
    weather: { name: '기상 관측소 · 모형 입력(F3~)', sym: d3.symbolDiamond, c: 'var(--k-met)' },
    dam: { name: '댐', sym: d3.symbolWye, c: 'var(--muted)' },
  };
  const BASIN_FILL = { 북한강: 'var(--c1)', 남한강: 'var(--c2)', 경안천: 'var(--c3)', 팔당호: 'var(--c4)' };
  const scaleBar = (svg, proj, W, H, cls) => {
    // 지도 아래쪽 가운데 위도에서 1픽셀이 몇 km인지 재서 반올림한 길이의 축척 막대를 그린다.
    const [lon0, lat0] = proj.invert([W * 0.5, H - 20]), [lon1] = proj.invert([W * 0.5 + 100, H - 20]);
    const kmPer100 = d3.geoDistance([lon0, lat0], [lon1, lat0]) * 6371;
    const nice = [1, 2, 5, 10, 20, 25, 50, 100].find((v) => v / kmPer100 * 100 >= 50) || 100;
    const len = nice / kmPer100 * 100, x0 = W - len - 16, y0 = H - 16;
    const g = svg.selectAll(`g.${cls}`).data([0]).join('g').attr('class', cls);
    g.selectAll('path').data([0]).join('path').attr('d', `M${x0},${y0 - 5}V${y0}H${x0 + len}V${y0 - 5}`)
      .style('fill', 'none').style('stroke', 'var(--fg)').style('stroke-width', 1.4);
    g.selectAll('text').data([0]).join('text').attr('x', x0 + len / 2).attr('y', y0 - 8).attr('text-anchor', 'middle').text(`${nice} km`);
  };
  const northArrow = (svg, x, y, cls) => {
    const g = svg.selectAll(`g.${cls}`).data([0]).join('g').attr('class', cls).attr('transform', `translate(${x},${y})`);
    g.selectAll('path').data([0]).join('path').attr('d', 'M0,-14L6,6L0,1L-6,6Z').style('fill', 'var(--fg)');
    g.selectAll('text').data([0]).join('text').attr('y', 20).attr('text-anchor', 'middle').text('N');
  };
  const symPath = (kind, size) => d3.symbol().type((KINDS[kind] || KINDS.dam).sym).size(size || 64)();
  const legendSym = (kind, hollow) => {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', '-8 -8 16 16'); s.setAttribute('class', 'pw-lsym');
    const p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('d', symPath(kind, 56));
    const c = (KINDS[kind] || KINDS.dam).c;
    if (hollow) { p.style.fill = 'var(--panel)'; p.style.stroke = c; p.style.strokeWidth = '1.8'; } else p.style.fill = c;
    s.appendChild(p); return s;
  };
  const fillLegend = (box, items) => {
    box.replaceChildren();
    for (const [sw, label] of items) { const r = el('div', 'pw-lkey'); r.appendChild(sw); r.appendChild(el('span', '', label)); box.appendChild(r); }
  };
  const fillFacts = (box, facts) => {
    box.replaceChildren();
    for (const f of facts || []) { box.appendChild(el('dt', '', f.k)); box.appendChild(el('dd', '', f.v)); }
  };
  const bboxFeature = ([w, s, e, n]) => ({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [[[w, s], [w, n], [e, n], [e, s], [w, s]]] } });
  const drawBox = (svg, proj, bb, cls, label) => {
    const d = bb ? [proj([bb[0], bb[3]]), proj([bb[2], bb[1]])] : null;
    svg.selectAll(`rect.${cls}`).data(d ? [d] : []).join('rect').attr('class', cls)
      .attr('x', (q) => q[0][0]).attr('y', (q) => q[0][1]).attr('width', (q) => Math.max(4, q[1][0] - q[0][0])).attr('height', (q) => Math.max(4, q[1][1] - q[0][1]))
      .style('fill', 'none').style('stroke', 'var(--bad)').style('stroke-width', 1.4);
    svg.selectAll(`text.${cls}-lab`).data(d && label ? [d] : []).join('text').attr('class', `${cls}-lab pw-boxlab`)
      .attr('x', (q) => q[1][0] + 4).attr('y', (q) => q[0][1] + 10).text(label);
  };

  // 유역 전체(세 하천 유역 경계). basin.json에 basins가 있을 때만 보인다.
  const renderWatershed = () => {
    const B = D.basin, card = document.getElementById('watershed');
    card.hidden = !(B && B.basins && B.basins.features.length);
    if (card.hidden) return;
    const box = document.getElementById('pw-ws-map');
    const W = box.clientWidth || 600, H = Math.round(Math.min(Math.max(W * 0.95, 360), 680));
    const svg = svgIn(box, W, H, '팔당호 유역도');
    const proj = d3.geoTransverseMercator().rotate([-127.5, -38]).fitExtent([[12, 12], [W - 12, H - 12]], B.basins);
    const path = d3.geoPath(proj);
    svg.selectAll('path.pw-basin').data(B.basins.features).join('path').attr('class', 'pw-basin').attr('d', path)
      .style('fill', (f) => BASIN_FILL[f.properties.group] || 'var(--band)').style('fill-opacity', 0.22)
      .style('stroke', 'var(--panel)').style('stroke-width', 0.6);
    svg.selectAll('path.pw-boundary').data(B.basin_outline ? [B.basin_outline] : []).join('path').attr('class', 'pw-boundary').attr('d', path)
      .style('fill', 'none').style('stroke', 'var(--fg)').style('stroke-width', 1.4);
    svg.selectAll('path.pw-river').data(B.ws_rivers ? B.ws_rivers.features : []).join('path').attr('class', 'pw-river').attr('d', path)
      .style('fill', 'none').style('stroke', 'var(--water)').style('stroke-width', (f) => (f.properties.main ? 1.6 : 0.7)).style('stroke-linejoin', 'round');
    svg.selectAll('text.pw-blab').data(B.basins.features.filter((f) => f.properties.label)).join('text').attr('class', 'pw-blab')
      .attr('transform', (f) => `translate(${proj(f.properties.label_at || d3.geoCentroid(f))})`).attr('text-anchor', 'middle').text((f) => f.properties.label);
    drawBox(svg, proj, B.region, 'pw-regbox', '');
    northArrow(svg, W - 22, 28, 'pw-wsnorth');
    scaleBar(svg, proj, W, H, 'pw-wsscale');
    const items = B.basins.features.filter((f) => f.properties.legend).map((f) => { const sw = el('i', 'pw-lsw'); sw.style.background = BASIN_FILL[f.properties.group]; return [sw, f.properties.legend]; });
    items.push([el('i', 'pw-lline'), '하천'], [el('i', 'pw-lbox'), '아래 지도 범위']);
    fillLegend(document.getElementById('pw-ws-legend'), items);
    fillFacts(document.getElementById('pw-ws-facts'), B.ws_facts);
  };

  // 유입 하천과 자료 지점(지역 지도)
  // 지도 가장자리에서 잘리는 글자는 반대쪽으로 붙인다.
  const fitLabels = (texts, W, posX) => {
    texts.each(function (d) {
      const t = d3.select(this), len = this.getComputedTextLength(), x0 = posX(d), dx = Math.abs(Number(t.attr('x')) || 8);
      const anchor = t.attr('text-anchor') || 'start';
      if (anchor !== 'end' && x0 + dx + len > W - 3) t.attr('x', -dx).attr('text-anchor', 'end');
      else if (anchor === 'end' && x0 - dx - len < 3) t.attr('x', dx).attr('text-anchor', 'start');
      else if (anchor === 'middle' && x0 - len / 2 < 3) t.attr('x', 3 - x0 + len / 2);
    });
  };
  const renderBasin = () => {
    const box = document.getElementById('pw-basin-map'), B = D.basin;
    const ok = !!(B && B.region);
    document.getElementById('pw-basin-none').hidden = ok;
    box.closest('.pw-basinwrap').hidden = !ok;
    if (!ok) return;
    const [w, s, e, n] = B.region;
    const W = box.clientWidth || 600;
    const proj0 = d3.geoTransverseMercator().rotate([-(w + e) / 2, -(s + n) / 2]);
    const fc = bboxFeature(B.region);
    const b0 = d3.geoPath(proj0).bounds(fc), aspect = (b0[1][1] - b0[0][1]) / (b0[1][0] - b0[0][0]);
    const H = Math.round(Math.min(W * aspect, 760));
    const proj = proj0.fitExtent([[0, 0], [W, H]], fc), path = d3.geoPath(proj);
    const svg = svgIn(box, W, H, '팔당호 유입 하천과 자료 지점');
    svg.selectAll('rect.pw-mapbg').data([0]).join('rect').attr('class', 'pw-mapbg').attr('width', W).attr('height', H).style('fill', 'var(--bg)');
    svg.selectAll('path.pw-river').data(B.rivers ? B.rivers.features : []).join('path').attr('class', 'pw-river').attr('d', path)
      .style('fill', 'none').style('stroke', 'var(--water)').style('stroke-width', (f) => f.properties.w || 1).style('stroke-linejoin', 'round').style('stroke-linecap', 'round');
    svg.selectAll('path.pw-water').data(B.water ? B.water.features : []).join('path').attr('class', 'pw-water').attr('d', path)
      .style('fill', 'var(--water)').style('fill-rule', 'evenodd').style('stroke', 'var(--water)').style('stroke-width', 0.5);
    svg.selectAll('text.pw-rlab').data(B.labels || []).join('text').attr('class', 'pw-rlab')
      .attr('transform', (d) => `translate(${proj([d.lon, d.lat])}) rotate(${d.rotate || 0})`).attr('text-anchor', 'middle').text((d) => d.text);
    drawBox(svg, proj, B.lake_box, 'pw-lakebox', '조사 수역');
    const sites = (B.sites || []).filter((x) => KINDS[x.kind] && x.on_map !== false);
    const gs = svg.selectAll('g.pw-site').data(sites, (x) => x.id).join((en) => { const g = en.append('g').attr('class', 'pw-site'); g.append('path'); g.append('text'); return g; })
      .attr('transform', (x) => `translate(${proj([x.lon, x.lat])})`);
    gs.select('path').attr('d', (x) => symPath(x.kind, x.kind === 'lake_wq' ? 30 : 70))
      .style('fill', (x) => (x.precision === '근사' ? 'var(--panel)' : KINDS[x.kind].c))
      .style('stroke', (x) => (x.precision === '근사' ? KINDS[x.kind].c : 'var(--panel)')).style('stroke-width', (x) => (x.precision === '근사' ? 1.8 : 1.2));
    gs.select('text').attr('class', 'pw-sitelab').attr('x', (x) => x.dx ?? 8).attr('y', (x) => x.dy ?? 4)
      .attr('text-anchor', (x) => ((x.dx ?? 8) < 0 ? 'end' : 'start')).text((x) => (x.kind === 'lake_wq' ? '' : x.short || x.name));
    northArrow(svg, 22, 30, 'pw-north');
    scaleBar(svg, proj, W, H, 'pw-scalebar');
    fitLabels(gs.select('text'), W, (x) => proj([x.lon, x.lat])[0]);
    const tip = tipOf(box);
    gs.on('pointermove', (ev, x) => {
      const [mx, my] = d3.pointer(ev, box);
      showTip(box, tip, [KINDS[x.kind].name, x.name, x.data || '', x.use || '', x.addr || '', `위치: ${x.precision}`].filter(Boolean), mx, my);
    }).on('pointerleave', () => { tip.hidden = true; });
    const kinds = Object.keys(KINDS).filter((k) => sites.some((x) => x.kind === k));
    const items = kinds.map((k) => [legendSym(k, false), `${KINDS[k].name} (${sites.filter((x) => x.kind === k).length})`]);
    if (sites.some((x) => x.precision === '근사')) items.push([legendSym('auto_wq', true), '속이 빈 기호: 근사 위치']);
    items.push([el('i', 'pw-lline'), '하천 · 호소 수면'], [el('i', 'pw-lbox'), '조사 수역(아래 지도)']);
    fillLegend(document.getElementById('pw-basin-legend'), items);
    fillFacts(document.getElementById('pw-basin-facts'), B.facts);
  };

  // ---------------------------------------------------------------- 유역·자료: 조사 수역과 호 안 측정망
  const renderLake = () => {
    const box = document.getElementById('pw-lake-map'), geo = D.geo;
    const pts = geo.outline.concat(geo.stations);
    const x0 = d3.min(pts, (p) => p.x) - 1700, x1 = d3.max(pts, (p) => p.x) + 500, y0 = d3.min(pts, (p) => p.y) - 500, y1 = d3.max(pts, (p) => p.y) + 700;
    const xEast = d3.max(geo.stations, (p) => p.x);
    const W = box.clientWidth || 500, k = W / (x1 - x0), H = Math.round((y1 - y0) * k);
    const px = (x) => (x - x0) * k, py = (y) => (y1 - y) * k;
    const svg = svgIn(box, W, H, '조사 수역과 팔당호 수질측정망');
    const water = D.basin && D.basin.lake_utm ? D.basin.lake_utm : [];
    const line = d3.line().x((p) => px(p[0])).y((p) => py(p[1]));
    svg.selectAll('path.pw-lwater').data(water).join('path').attr('class', 'pw-lwater').attr('d', (r) => line(r) + 'Z')
      .style('fill', 'var(--water)').style('fill-opacity', 0.35).style('stroke', 'var(--water)').style('stroke-width', 0.6).style('fill-rule', 'evenodd');
    const s = Math.max(1, 100 * k);
    svg.selectAll('rect.pw-lcell').data(geo.cells).join('rect').attr('class', 'pw-lcell')
      .attr('x', (c) => px(c.x) - s / 2).attr('y', (c) => py(c.y) - s / 2).attr('width', s + 0.3).attr('height', s + 0.3)
      .style('fill', 'var(--accent)').style('opacity', 0.22);
    const ol = d3.line().x((p) => px(p.x)).y((p) => py(p.y));
    svg.selectAll('path.pw-lout').data([geo.outline]).join('path').attr('class', 'pw-lout').attr('d', (d) => ol(d) + 'Z')
      .style('fill', 'none').style('stroke', 'var(--accent-ink)').style('stroke-width', 1.4);
    const labs = (D.basin && D.basin.lake_labels) || [];
    svg.selectAll('text.pw-llab').data(labs).join('text').attr('class', 'pw-llab').attr('x', (d) => px(d.x)).attr('y', (d) => py(d.y))
      .attr('text-anchor', (d) => d.anchor || 'middle').text((d) => d.text)
      .each(function (d) {          // 왼쪽·오른쪽 끝에서 잘리지 않게
        const len = this.getComputedTextLength(), a = d.anchor || 'middle', x = px(d.x);
        const left = a === 'end' ? x - len : a === 'middle' ? x - len / 2 : x;
        if (left < 3) d3.select(this).attr('text-anchor', 'start').attr('x', 3);
        else if (left + len > W - 3) d3.select(this).attr('text-anchor', 'end').attr('x', W - 3);
      });
    const gs = svg.selectAll('g.pw-lst').data(geo.stations, (d) => d.id).join((en) => { const g = en.append('g').attr('class', 'pw-lst'); g.append('circle'); g.append('text'); return g; })
      .attr('transform', (d) => `translate(${px(d.x)},${py(d.y)})`).style('cursor', 'pointer');
    gs.select('circle').attr('r', 5.5).style('fill', (d) => (d.id === S.site ? 'var(--warn)' : 'var(--k-lake)')).style('stroke', 'var(--panel)').style('stroke-width', 1.5);
    gs.select('text').attr('class', 'pw-lstlab').attr('x', (d) => (d.x === xEast ? -8 : 8)).attr('y', -7)
      .attr('text-anchor', (d) => (d.x === xEast ? 'end' : 'start')).text((d) => d.id);
    northArrow(svg, W - 18, 24, 'pw-lnorth');
    const kmPx = 1000 * k, nice = [0.5, 1, 2, 5].find((v) => v * kmPx >= 50) || 5, len = nice * kmPx;
    const sb = svg.selectAll('g.pw-lscale').data([0]).join('g').attr('class', 'pw-lscale');
    sb.selectAll('path').data([0]).join('path').attr('d', `M${W - len - 14},${H - 16}v5h${len}v-5`).style('fill', 'none').style('stroke', 'var(--fg)').style('stroke-width', 1.4);
    sb.selectAll('text').data([0]).join('text').attr('x', W - len / 2 - 14).attr('y', H - 20).attr('text-anchor', 'middle').text(`${nice} km`);
    const tip = tipOf(box);
    gs.on('pointermove', (ev, d) => {
      const [mx, my] = d3.pointer(ev, box);
      const t = T(), e = D.station_scores.find((r) => r.target === S.target && r.site === d.id);
      showTip(box, tip, [d.id, `${t.name} 관측 ${D.station.filter((r) => r.site === d.id && has(r[`${t.key}_obs`])).length}일`, e ? `개발검증 기간 RMSE ${fx(num(e.dev_rmse), t.dec)} ${t.unit}` : '', '누르면 시계열로'].filter(Boolean), mx, my);
    }).on('pointerleave', () => { tip.hidden = true; }).on('click', (ev, d) => setState({ tab: 'trend', site: d.id }));
  };

  // ---------------------------------------------------------------- 유역·자료: 지점 표
  const renderSiteTable = () => {
    const tbody = document.querySelector('#pw-site-table tbody');
    const sites = (D.basin && D.basin.sites) || [];
    document.getElementById('sites').hidden = !sites.length;
    tbody.replaceChildren();
    const order = Object.keys(KINDS);
    for (const s of sites.slice().sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))) {
      const tr = el('tr');
      const k = el('td', 'pw-l');
      k.appendChild(legendSym(s.kind, s.precision === '근사')); k.appendChild(document.createTextNode(' ' + ((KINDS[s.kind] || {}).name || s.kind).split(' · ')[0]));
      tr.appendChild(k);
      tr.appendChild(el('td', 'pw-l', s.name + (s.code ? ` (${s.code})` : '')));
      tr.appendChild(el('td', 'pw-l', s.river || '—'));
      tr.appendChild(el('td', 'pw-l', s.data || '—'));
      tr.appendChild(el('td', 'pw-l pw-wrap', s.use || '—'));
      tr.appendChild(el('td', '', Number.isFinite(s.lat) ? `${d3.format('.4f')(s.lat)}, ${d3.format('.4f')(s.lon)}` : '—'));
      tr.appendChild(el('td', 'pw-l' + (s.precision === '근사' ? ' pw-warnc' : ''), s.precision || '—'));
      tbody.appendChild(tr);
    }
  };

  // ---------------------------------------------------------------- 공통 시계열 그래프
  // o: { H, from, to(날짜 문자열), unit, unit2, series:[{type:'band'|'line'|'dots'|'bars', data, color, width, dash, axis, r, opacity}], tip(date) → 줄 배열, label }
  const tsChart = (box, o) => {
    const W = box.clientWidth || 600, H = o.H || 220, m = { t: 22, r: o.series.some((s) => s.axis === 'y2') ? 44 : 12, b: 26, l: 46 };
    const svg = svgIn(box, W, H, o.label || '시계열');
    const t0 = new Date(o.from + 'T00:00:00Z'), t1 = new Date(shift(o.to, 1) + 'T00:00:00Z');
    const x = d3.scaleUtc([t0, t1], [m.l, W - m.r]);
    const inR = (p) => p.t >= t0 && p.t < t1;
    const vals = (axis) => o.series.filter((s) => (s.axis || 'y') === axis).flatMap((s) => s.data.filter(inR).flatMap((p) => (s.type === 'band' ? [p.lo, p.hi] : [p.v]))).filter(Number.isFinite);
    const v1 = vals('y'), v2 = vals('y2');
    const ext1 = v1.length ? d3.extent(v1) : [0, 1];
    if (o.yZero) ext1[0] = Math.min(0, ext1[0]);
    const y = d3.scaleLinear(ext1[0] === ext1[1] ? [ext1[0] - 1, ext1[1] + 1] : ext1, [H - m.b, m.t]).nice();
    const y2 = d3.scaleLinear([0, Math.max(1, d3.max(v2) || 1)], [H - m.b, m.t]).nice();
    svg.selectAll('*').remove();
    svg.append('g').attr('class', 'pw-gridline').attr('transform', `translate(${m.l},0)`)
      .call(d3.axisLeft(y).ticks(4).tickSize(-(W - m.l - m.r)).tickFormat('')).call(axisClean);
    const days = (t1 - t0) / 864e5;
    svg.append('g').attr('class', 'pw-axis').attr('transform', `translate(0,${H - m.b})`)
      .call(d3.axisBottom(x).ticks(Math.max(2, Math.floor((W - m.l - m.r) / 80))).tickFormat(d3.utcFormat(days > 400 ? '%y.%m' : '%m.%d')).tickSizeOuter(0)).call(axisClean);
    svg.append('g').attr('class', 'pw-axis').attr('transform', `translate(${m.l},0)`).call(d3.axisLeft(y).ticks(4).tickSizeOuter(0)).call(axisClean);
    svg.append('text').attr('class', 'pw-ylab').attr('x', m.l - 4).attr('y', m.t - 8).attr('text-anchor', 'end').text(o.unit || '');
    if (v2.length || o.series.some((s) => s.axis === 'y2')) {
      svg.append('g').attr('class', 'pw-axis').attr('transform', `translate(${W - m.r},0)`).call(d3.axisRight(y2).ticks(3).tickSizeOuter(0)).call(axisClean);
      svg.append('text').attr('class', 'pw-ylab').attr('x', W - m.r + 4).attr('y', m.t - 8).text(o.unit2 || '');
    }
    const bw = Math.max(1, (x(new Date(t0.getTime() + 864e5)) - x(t0)) * 0.8);
    for (const s of o.series) {
      const yy = s.axis === 'y2' ? y2 : y, data = s.data.filter(inR);
      if (s.type === 'band') {
        const ar = d3.area().defined((p) => Number.isFinite(p.lo) && Number.isFinite(p.hi)).x((p) => x(p.t)).y0((p) => yy(p.lo)).y1((p) => yy(p.hi));
        svg.append('path').attr('d', ar(data)).style('fill', s.color || 'var(--accent)').style('opacity', s.opacity ?? 0.16);
      } else if (s.type === 'line') {
        const ln = d3.line().defined((p) => Number.isFinite(p.v)).x((p) => x(p.t)).y((p) => yy(p.v));
        svg.append('path').attr('d', ln(data)).style('fill', 'none').style('stroke', s.color || 'var(--accent)').style('stroke-width', s.width || 1.5)
          .style('stroke-dasharray', s.dash || null).style('stroke-linejoin', 'round').style('opacity', s.opacity ?? 1);
      } else if (s.type === 'dots') {
        svg.append('g').selectAll('circle').data(data.filter((p) => Number.isFinite(p.v))).join('circle')
          .attr('cx', (p) => x(p.t)).attr('cy', (p) => yy(p.v)).attr('r', s.r || 2.6)
          .style('fill', s.color || 'var(--fg)').style('stroke', 'var(--panel)').style('stroke-width', 0.8);
      } else if (s.type === 'bars') {
        svg.append('g').selectAll('rect').data(data.filter((p) => Number.isFinite(p.v) && p.v > 0)).join('rect')
          .attr('x', (p) => x(p.t) - bw / 2 + bw * 0.5).attr('width', bw).attr('y', (p) => yy(p.v)).attr('height', (p) => yy(0) - yy(p.v))
          .style('fill', s.color || 'var(--c1)').style('opacity', s.opacity ?? 0.55);
      }
    }
    const cur = new Date(S.date + 'T00:00:00Z');
    if (cur >= t0 && cur < t1) {
      svg.append('line').attr('x1', x(cur)).attr('x2', x(cur)).attr('y1', m.t).attr('y2', H - m.b)
        .style('stroke', 'var(--warn)').style('stroke-width', 1).style('stroke-dasharray', '3 3');
    }
    const tip = tipOf(box);
    const at = (ev) => {
      const [sx] = d3.pointer(ev, svg.node()), vb = W / svg.node().getBoundingClientRect().width;
      const t = d3.utcDay.floor(x.invert(sx * vb + bw * 0));
      const d = t.toISOString().slice(0, 10);
      return d < o.from ? o.from : d > o.to ? o.to : d;
    };
    svg.style('cursor', 'pointer').on('pointermove', (ev) => {
      const d = at(ev), [mx, my] = d3.pointer(ev, box);
      showTip(box, tip, [dateLabel(d), ...(o.tip ? o.tip(d) : [])], mx, my);
    }).on('pointerleave', () => { tip.hidden = true; }).on('click', (ev) => setState({ date: at(ev) }));
  };
  const asT = (d) => new Date(d + 'T00:00:00Z');
  const lakeObs = (k, site) => {
    const by = new Map();
    for (const r of D.station) {
      if (site && site !== 'all' && r.site !== site) continue;
      const v = num(r[`${k}_obs`]);
      if (!Number.isFinite(v)) continue;
      if (!by.has(r.date)) by.set(r.date, []);
      by.get(r.date).push(v);
    }
    return new Map(Array.from(by, ([d, v]) => [d, d3.mean(v)]));
  };

  // ---------------------------------------------------------------- 상단 KPI(SBUx 느낌: 큰 숫자 + 작은 그림)
  const vizSvg = (w, h) => { const box = el('div', 'sb-kpi-viz'); const svg = d3.select(box).append('svg').attr('width', w).attr('height', h).attr('viewBox', `0 0 ${w} ${h}`); return [box, svg]; };
  const pillViz = (pct) => {
    const [box, svg] = vizSvg(96, 34), w = 96, h = 30, p = Math.max(0, Math.min(1, pct));
    svg.append('rect').attr('x', 0).attr('y', 2).attr('width', w).attr('height', h).attr('rx', h / 2).style('fill', 'var(--sb-track)');
    svg.append('rect').attr('x', 0).attr('y', 2).attr('width', Math.max(h, w * p)).attr('height', h).attr('rx', h / 2).style('fill', 'var(--accent)');
    svg.append('text').attr('x', Math.max(h, w * p) / 2).attr('y', 21).attr('text-anchor', 'middle').style('fill', '#fff').style('font-size', '12px').style('font-weight', 700).text(`${Math.round(p * 100)}%`);
    return box;
  };
  const barsViz = (items) => {
    const n = items.length, bw = 13, gap = 13, w = n * bw + (n - 1) * gap + 6, h = 66, top = 4, bot = 50;
    const [box, svg] = vizSvg(w, h);
    const vals = items.map((q) => q.v).filter(Number.isFinite), lo = Math.min(0, d3.min(vals) ?? 0), hi = d3.max(vals) ?? 1;
    const y = d3.scaleLinear([lo, hi || 1], [bot, top + 4]);
    items.forEach((q, j) => {
      const x = 3 + j * (bw + gap);
      svg.append('rect').attr('x', x).attr('y', top).attr('width', bw).attr('height', bot - top).attr('rx', bw / 2).style('fill', 'var(--sb-track)');
      if (Number.isFinite(q.v)) svg.append('rect').attr('x', x).attr('y', y(q.v)).attr('width', bw).attr('height', bot - y(q.v)).attr('rx', bw / 2)
        .style('fill', q.on ? 'var(--accent)' : 'color-mix(in srgb, var(--accent) 45%, var(--panel))');
      svg.append('text').attr('x', x + bw / 2).attr('y', h - 3).attr('text-anchor', 'middle').style('font-size', '9.5px').style('fill', 'var(--muted)').text(q.lab);
    });
    return box;
  };
  const donutViz = (parts, thin) => {
    const [box, svg] = vizSvg(66, 66), r = 30, g = svg.append('g').attr('transform', 'translate(33,33)');
    const arc = d3.arc().innerRadius(thin ? r - 6 : r - 12).outerRadius(r).cornerRadius(thin ? 3 : 0);
    g.append('path').attr('d', arc({ startAngle: 0, endAngle: 2 * Math.PI })).style('fill', 'var(--sb-track)');
    const tot = d3.sum(parts, (p) => p.v) || 1;
    let a = 0;
    for (const p of parts) {
      const b = a + (p.v / (p.of || tot)) * 2 * Math.PI;
      g.append('path').attr('d', arc({ startAngle: a, endAngle: b })).style('fill', p.color);
      a = b;
    }
    return box;
  };
  const KPI = (label, value, sub, viz, cls) => {
    const d = el('div', 'sb-kpi' + (cls ? ' ' + cls : ''));
    const tx = el('div', 'sb-kpi-text');
    tx.appendChild(el('span', 'sb-kpi-label', label));
    const v = el('span', 'sb-kpi-value'); v.innerHTML = value; tx.appendChild(v);
    tx.appendChild(el('span', 'sb-kpi-sub', sub));
    d.appendChild(tx);
    if (viz) d.appendChild(viz);
    return d;
  };
  const delta = (k, i, dec) => {
    if (i <= 0) return '';
    const a = num(D.days[i][`${k}_mean`]), b = num(D.days[i - 1][`${k}_mean`]);
    return Number.isFinite(a) && Number.isFinite(b) ? ` · 전날보다 ${d3.format(`+.${dec}f`)(half(a - b, dec))}` : '';
  };
  const sameDay = (k, date) => {
    const md = date.slice(5);
    return d3.range(2023, 2027).map((y) => { const r = dayRow(`${y}-${md}`); return { lab: String(y).slice(2) + '년', v: r ? num(r[`${k}_mean`]) : NaN, on: y === Number(date.slice(0, 4)) }; })
      .filter((q) => Number.isFinite(q.v) || q.on);
  };
  const renderKpis = () => {
    const day = dayRow(), i = D.dayIdx.get(S.date), t = T();
    if (!day) return;
    const kp = (tk) => {
      const tt = TGT[tk], kk = tt.key, miss = num(day[`${kk}_missing`]) > 0;
      const v = num(day[`${kk}_mean`]), all = D.days.map((r) => num(r[`${kk}_mean`])).filter(Number.isFinite);
      const pct = all.filter((q) => q <= v).length / all.length;
      const viz = tk === 'Temp' ? pillViz(pct) : barsViz(sameDay(kk, S.date));
      return KPI(`${tk === 'Temp' ? '수온' : '전기전도도'} 호 평균`, `${fx(v, tt.sd)}<small>${tt.unit}</small>`,
        tk === 'Temp' ? `격자 ${fx(num(day[`${kk}_min`]), tt.sd)}~${fx(num(day[`${kk}_max`]), tt.sd)}${delta(kk, i, tt.sd)} · 기록 백분위` : `격자 ${fx(num(day[`${kk}_min`]), tt.sd)}~${fx(num(day[`${kk}_max`]), tt.sd)}${delta(kk, i, tt.sd)} · 같은 날 연도별`,
        viz, (tk === S.target ? 'sb-kpi-on' : '') + (miss ? ' sb-kpi-warn' : ''));
    };
    const q = RIVERS.map(([r, , c]) => ({ v: num(day[`q_${r}_d1`]), color: c }));
    const qt = num(day.q_total_d1);
    const share = q.map((p) => (Number.isFinite(p.v) && qt ? Math.round(p.v / qt * 100) : NaN));
    const fs = D.models[S.target].features.filter((f) => !BASE6.includes(f)), nmiss = fs.filter((f) => !Number.isFinite(num(day[f]))).length;
    const sel = D.dev_scores.find((r) => r.target === S.target && r.selected), gam = D.dev_scores.find((r) => r.target === S.target && r.model === 'GAM');
    const gain = (num(gam.rmse) - num(sel.rmse)) / num(gam.rmse) * 100;
    const hi = el('div', 'sb-kpi sb-kpi-hi');
    hi.appendChild(el('span', 'sb-kpi-label', `선정 모형 · CatBoost ${sel.features}`));
    hi.appendChild(el('span', 'sb-kpi-up', `GAM 기준모형보다 오차 ${fx(gain, 0)}% 낮음`));
    const hv = el('span', 'sb-kpi-value'); hv.innerHTML = `${fx(num(sel.rmse), t.dec + 1)}<small>${t.unit}</small>`; hi.appendChild(hv);
    hi.appendChild(el('span', 'sb-kpi-sub', `${t.name === 'EC' ? 'EC' : '수온'} 개발검증 균형 RMSE`));
    document.getElementById('pw-kpis').replaceChildren(
      kp('Temp'), kp('EC'),
      KPI('세 하천 총유량', `${fx(qt, 0)}<small>m³/s</small>`, `전일 · 북한강 ${fx(share[0], 0)}% · 남한강 ${fx(share[1], 0)}% · 경안천 ${fx(share[2], 0)}%`,
        donutViz(q.filter((p) => Number.isFinite(p.v)))),
      KPI(`모형 입력 · ${t.name === 'EC' ? 'EC' : '수온'}`, `${fs.length - nmiss}<small>/ ${fs.length}개</small>`, nmiss ? `결측 ${nmiss}개 · 예측 참고만` : '결측 없음 · 위치·시각 제외',
        donutViz([{ v: fs.length - nmiss, of: fs.length, color: nmiss ? 'var(--warn)' : 'var(--accent)' }], true), nmiss ? 'sb-kpi-warn' : ''),
      hi);
  };

  // ---------------------------------------------------------------- 종합
  const DIRS = [['북쪽', '북한강 쪽'], ['동쪽', '남한강 쪽'], ['남쪽', '경안천 쪽'], ['서쪽', '팔당댐 쪽']];
  const whereOf = (cells) => {
    const cx = d3.mean(D.geo.cells, (c) => c.x), cy = d3.mean(D.geo.cells, (c) => c.y);
    const ang = Math.atan2(d3.mean(cells, (c) => c.y) - cy, d3.mean(cells, (c) => c.x) - cx) * 180 / Math.PI;
    const k = ang >= 45 && ang < 135 ? 0 : ang >= -45 && ang < 45 ? 1 : ang >= -135 && ang < -45 ? 2 : 3;
    const o = new String(`${DIRS[k][0]}(${DIRS[k][1]})`); o.dir = DIRS[k][0]; o.name = DIRS[k][1];
    return o;
  };
  const stRow = (site, date) => D.stIdx.get(`${site}|${date}`);
  const lastObs = (site, k, date) => {
    for (let j = 0; j < 120; j++) {
      const d = shift(date, -j), r = stRow(site, d);
      if (r && Number.isFinite(num(r[`${k}_obs`]))) return { d, v: num(r[`${k}_obs`]) };
    }
    return null;
  };
  const ICONS = {
    day: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="17" rx="2"/><path d="M3 9h18M8 2v4M16 2v4"/></svg>',
    cause: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 17l5-5 5 5M7 11l5-5 5 5"/></svg>',
    analog: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/></svg>',
  };
  const renderSB = () => {
    const t = T(), k = t.key, i = D.dayIdx.get(S.date), day = dayRow(), f = field(S.target, S.date), ex = extremes(f);
    const tn = t.name === 'EC' ? 'EC' : '수온';
    document.getElementById('sb-stats-h').textContent = `구역별 ${tn} 현황`;
    document.getElementById('sb-top-h').textContent = `지점별 ${tn} 순위`;
    // 지점별 예측·변화
    const sts = D.geo.stations.map((s) => {
      const r = stRow(s.id, S.date), rp = stRow(s.id, shift(S.date, -1)), lo = lastObs(s.id, k, S.date);
      const p = r ? num(r[`${k}_pred`]) : NaN, pp = rp ? num(rp[`${k}_pred`]) : NaN;
      const e = D.station_scores.find((q) => q.target === S.target && q.site === s.id) || {};
      return { id: s.id, x: s.x, y: s.y, p, d: p - pp, obs: lo, dev: num(e.dev_rmse) };
    });
    const mover = sts.filter((s) => Number.isFinite(s.d)).sort((a, b) => Math.abs(b.d) - Math.abs(a.d))[0];
    const stat = (label, value, sub) => { const d = el('div', 'sb-stat'); d.appendChild(el('span', 'sb-stat-label', label)); d.appendChild(el('span', 'sb-stat-value', value)); d.appendChild(el('span', 'sb-stat-sub', sub)); return d; };
    document.getElementById('sb-stats').replaceChildren(
      stat('가장 높은 구역', ex.hi.name, `${ex.hi.dir} · 격자 최고 ${fx(d3.max(f), t.sd)} ${t.unit}`),
      stat('가장 낮은 구역', ex.lo.name, `${ex.lo.dir} · 격자 최저 ${fx(d3.min(f), t.sd)} ${t.unit}`),
      stat('전날 대비 변화 1위', mover ? mover.id : '—', mover ? `${d3.format(`+.${t.dec}f`)(half(mover.d, t.dec))} ${t.unit}` : '전날 예측 없음'),
      stat('호 평균 예측', `${fx(d3.mean(f), t.sd)} ${t.unit}`, `100 m 격자 ${D.geo.cells.length}칸 · 09~17시`));
    // 순위 막대
    const ups = RIVERS.map(([r, name]) => ({ name: name.replace(/\(.+\)/, ''), tag: '상류·전일', v: num(day[`up_${k}_${r}_d1`]), up: true }));
    const top = [...sts.map((s) => ({ name: s.id, tag: '', v: s.p })), ...ups].filter((q) => Number.isFinite(q.v)).sort((a, b) => b.v - a.v);
    const mx = d3.max(top, (q) => q.v) || 1;
    document.getElementById('sb-top').replaceChildren(...top.map((q) => {
      const row = el('div', 'sb-toprow');
      const nm = el('span', 'sb-topname'); nm.textContent = q.name + ' '; if (q.tag) nm.appendChild(el('em', '', q.tag)); row.appendChild(nm);
      const tr = el('div', 'sb-toptrack'); const b = el('div', 'sb-topbar' + (q.up ? ' sb-up' : '')); b.style.width = `${Math.max(3, q.v / mx * 100)}%`; tr.appendChild(b); row.appendChild(tr);
      row.appendChild(el('span', 'sb-topval', fx(q.v, t.sd)));
      return row;
    }));
    // 가운데 지도(파란 단계색 + 지점 상자)
    const dom = niceDomain(Array.from(f), S.target === 'Temp' ? 0.2 : 5), sc = d3.scaleLinear(dom, [0, 1]).clamp(true);
    const box = document.getElementById('sb-map');
    const svg = drawMap(box, D.geo.cells.map((c, j) => ({ x: c.x, y: c.y, v: f[j] })), (v) => t.ramp(sc(v)), `${tn} 예측`, false, 640);
        const pr = svg.node().__proj;
    svg.selectAll('defs.sb-defs').data([0]).join('defs').attr('class', 'sb-defs').html('<filter id="sbsh" x="-20%" y="-20%" width="140%" height="160%"><feDropShadow dx="0" dy="1.5" stdDeviation="2" flood-color="#28406e" flood-opacity="0.22"/></filter>');
    const [, , VW, VH] = svg.attr('viewBox').split(' ').map(Number), [ex0, ex1, ey0, ey1] = D.geo.ext;
    sts.forEach((s) => {
      s.X = pr.px(s.x); s.Y = pr.py(s.y);
      s.off = s.x > ex1 ? `→ 동쪽 ${fx((s.x - ex1) / 1000, 1)} km` : s.x < ex0 ? `← 서쪽 ${fx((ex0 - s.x) / 1000, 1)} km` : '';
      s.X = Math.max(4, Math.min(VW - 4, s.X)); s.Y = Math.max(20, Math.min(VH - 20, s.Y));
    });
    const lab = svg.selectAll('g.sb-lab').data(sts).join((en) => { const g = en.append('g').attr('class', 'sb-lab'); g.append('circle'); g.append('rect'); g.append('text').attr('class', 'a'); g.append('text').attr('class', 'b'); return g; })
      .attr('transform', (s) => `translate(${s.X},${s.Y})`).style('cursor', 'pointer').on('click', (ev, s) => setState({ tab: 'trend', site: s.id }));
    lab.select('circle').attr('r', (s) => (s.off ? 0 : 3.5)).style('fill', 'var(--fg)').style('stroke', '#fff').style('stroke-width', 1.2);
    lab.select('text.a').style('font-size', '11px').style('font-weight', 700).style('fill', '#222b3a').text((s) => (s.off ? `${s.id} ${s.off}` : s.id));
    lab.select('text.b').style('font-size', '10.5px').style('fill', '#3d4658')
      .text((s) => `${fx(s.p, t.sd)} / ${s.obs ? fx(s.obs.v, t.sd) + (s.obs.d === S.date ? '' : ` (${s.obs.d.slice(5).replace('-', '.')})`) : '—'}`);
    lab.each(function (s) {
      const g = d3.select(this), wa = g.select('text.a').node().getComputedTextLength(), wb = g.select('text.b').node().getComputedTextLength();
      const w = Math.max(wa, wb) + 16, h = 34;
      let dx = s.off ? -w : s.X < VW * 0.55 ? 8 : -8 - w;
      dx = Math.max(2 - s.X, Math.min(VW - 2 - s.X - w, dx));
      const dy = -h / 2;
      g.select('rect').attr('x', dx).attr('y', dy).attr('width', w).attr('height', h).attr('rx', 4).style('fill', '#fff').style('stroke', '#d9dfea').attr('filter', 'url(#sbsh)');
      g.select('text.a').attr('x', dx + w / 2).attr('y', dy + 14).attr('text-anchor', 'middle');
      g.select('text.b').attr('x', dx + w / 2).attr('y', dy + 27).attr('text-anchor', 'middle');
    });
    lab.raise();
    drawLegend(document.getElementById('sb-map-lg'), dom, t, 4);
    // 아이콘 카드
    const kind = dayKind(day), g1 = shapGroups(S.target, i).sort((a, b) => Math.abs(b.v) - Math.abs(a.v))[0];
    const keys = [...RIVERS.map(([r]) => `up_${k}_${r}_d1`), 'q_total_d1', 'air_yangpyeong_d1', 'air_gwangju_d1'];
    const stt = keys.map((c) => { const v = D.days.map((r) => num(r[c])).filter(Number.isFinite); return [d3.mean(v), d3.deviation(v) || 1]; });
    const z = (r) => keys.map((c, j) => (num(r[c]) - stt[j][0]) / stt[j][1]), cur = z(day);
    const an = D.days.filter((r) => has(r.survey) && r.date !== S.date).map((r) => ({ r, d: Math.sqrt(d3.sum(z(r), (v, j) => (v - cur[j]) ** 2)) })).filter((q) => Number.isFinite(q.d)).sort((a, b) => a.d - b.d)[0];
    const icard = (icon, label, value, go) => {
      const d = el('div', 'sb-icard'); const ic = el('span', 'sb-icon'); ic.innerHTML = ICONS[icon]; d.appendChild(ic);
      const tx = el('div', 'sb-icard-text'); tx.appendChild(el('span', '', label)); tx.appendChild(el('b', '', value)); d.appendChild(tx);
      if (go) { d.style.cursor = 'pointer'; d.addEventListener('click', go); }
      return d;
    };
    document.getElementById('sb-icards').replaceChildren(
      icard('day', '이 날 자료', kind === 'survey' ? `${day.survey}차 조사일` : kind === 'lake' ? '측정망 관측' : '관측 없음'),
      icard('cause', '가장 큰 원인(SHAP)', g1 ? g1.g.replace('(전일)', '') : '—', () => setState({ tab: 'cause' })),
      icard('analog', '가장 비슷한 조사일', an ? `${an.r.survey}차 (${an.r.date.slice(5).replace('-', '.')})` : '—', an ? () => setState({ tab: 'spatial', date: an.r.date }) : null));
    // 표
    const rows = [...sts].sort((a, b) => (Number.isFinite(b.p) ? b.p : -1e9) - (Number.isFinite(a.p) ? a.p : -1e9));
    document.querySelector('#sb-table tbody').replaceChildren(...rows.map((s, j) => {
      const tr = el('tr', s.id === S.site ? 'sb-sel' : '');
      tr.appendChild(el('td', 'sb-c', String(j + 1)));
      const dd = el('td', 'sb-c ' + (s.d > 0 ? 'sb-upc' : s.d < 0 ? 'sb-dnc' : ''), Number.isFinite(s.d) ? `${d3.format(`.${t.dec}f`)(Math.abs(half(s.d, t.dec)))} ${s.d > 0 ? '▲' : s.d < 0 ? '▼' : '−'}` : '—'); tr.appendChild(dd);
      tr.appendChild(el('td', 'sb-c', s.id));
      tr.appendChild(el('td', '', `${fx(s.p, t.dec)}`));
      tr.appendChild(el('td', '', s.obs ? fx(s.obs.v, t.dec) : '—'));
      tr.appendChild(el('td', 'sb-c', s.obs ? dateLabel(s.obs.d).slice(2) : '—'));
      tr.appendChild(el('td', '', `${fx(s.dev, t.dec)}`));
      tr.addEventListener('click', () => setState({ tab: 'trend', site: s.id }));
      return tr;
    }));
    // Wing 차트: 정보원별 |SHAP| 비중(수온 ↔ EC)
    const share = (tk) => { const g = shapGroups(tk, i), tot = d3.sum(g, (q) => Math.abs(q.v)) || 1; return new Map(g.map((q) => [q.g, Math.abs(q.v) / tot * 100])); };
    const A = share('Temp'), B = share('EC'), mxw = Math.max(d3.max(A.values()), d3.max(B.values())) || 1;
    const head = el('div', 'sb-wingrow sb-winghead');
    head.append(el('span', 'sb-wv', ''), el('span', '', '수온 · 기여 비중(%)'), el('span', 'sb-winglab', '정보원'), el('span', '', 'EC · 기여 비중(%)'), el('span', '', ''));
    head.children[1].style.textAlign = 'right';
    document.getElementById('sb-wing').replaceChildren(head, ...GROUPS.map((gname) => {
      const a = A.get(gname) ?? 0, b = B.get(gname) ?? 0;
      const row = el('div', 'sb-wingrow');
      row.appendChild(el('span', 'sb-wv', A.has(gname) ? fx(a, 1) : '—'));
      const lt = el('div', 'sb-wingtrack sb-l'); const lb = el('div', 'sb-wingbar'); lb.style.width = `${a / mxw * 100}%`; lt.appendChild(lb); row.appendChild(lt);
      row.appendChild(el('span', 'sb-winglab', gname.replace('(전일)', '')));
      const rt = el('div', 'sb-wingtrack sb-r'); const rb = el('div', 'sb-wingbar'); rb.style.width = `${b / mxw * 100}%`; rt.appendChild(rb); row.appendChild(rt);
      row.appendChild(el('span', 'sb-wv', B.has(gname) ? fx(b, 1) : '—'));
      return row;
    }));
  };
  const extremes = (f) => {
    const idx = d3.range(f.length).sort((a, b) => f[a] - f[b]), n = Math.max(1, Math.round(f.length * 0.1));
    return { lo: whereOf(idx.slice(0, n).map((i) => D.geo.cells[i])), hi: whereOf(idx.slice(-n).map((i) => D.geo.cells[i])) };
  };
  const shapGroups = (tk, i) => {
    const sh = D.shap[tk];
    if (!sh) return [];
    const row = sh.values[i];
    return d3.rollups(sh.features.map((f, j) => ({ g: GROUP_OF(f), v: row[j] })), (v) => d3.sum(v, (q) => q.v), (q) => q.g)
      .map(([g, v]) => ({ g, v }));
  };
  const renderOverview = () => {
    renderSB();
    const day = dayRow(), i = D.dayIdx.get(S.date);
    document.getElementById('pw-sum-h').textContent = `${dateLabel(S.date)} · ${dayKind(day) === 'survey' ? day.survey + '차 현장 조사일' : dayKind(day) === 'lake' ? '측정망 관측일' : '관측 없는 날'}`;
    const items = [];
    const obsOf = (k) => lakeObs(k).get(S.date);
    for (const tk of ['Temp', 'EC']) {
      const tt = TGT[tk], k = tt.key, f = field(tk, S.date), ex = extremes(f);
      const up = RIVERS.map(([r, name]) => ({ name, v: num(day[`up_${k}_${r}_d1`]) })).filter((q) => Number.isFinite(q.v));
      const hiR = up.length ? up.reduce((a, b) => (b.v > a.v ? b : a)) : null;
      items.push(`<b>${tk === 'Temp' ? '수온' : 'EC'}</b> 호 평균 ${fx(d3.mean(f), tt.sd)} ${tt.unit}(격자 ${fx(d3.min(f), tt.sd)}~${fx(d3.max(f), tt.sd)})${delta(k, i, tt.sd)}. 높은 곳은 ${ex.hi}, 낮은 곳은 ${ex.lo}.`);
      if (hiR) items.push(`상류 전일 ${tk === 'Temp' ? '수온' : 'EC'}: ${up.map((q) => `${q.name} ${fx(q.v, tt.sd)}`).join(', ')} ${tt.unit} · 가장 ${tk === 'Temp' ? '따뜻한' : '높은'} 물은 ${hiR.name}.`);
      const g = shapGroups(tk, i).sort((a, b) => Math.abs(b.v) - Math.abs(a.v))[0];
      if (g) items.push(`예측을 가장 크게 움직인 정보원(SHAP): ${g.g} ${d3.format(`+.${tt.sd + (tk === 'Temp' ? 1 : 0)}f`)(g.v)} ${tt.unit}.`);
      const ob = obsOf(k);
      if (Number.isFinite(ob)) items.push(`측정망 관측(지점·수층 평균) ${fx(ob, tt.sd)} ${tt.unit} — 이 날은 최종 모형 학습에 쓴 관측이다.`);
    }
    const kind = dayKind(day);
    if (kind === 'none') items.push('이 날은 현장 계측도 측정망 관측도 없다. 지도는 상류 수질·유량·기상 자료만으로 추정한 값이다.');
    if (kind === 'survey') {
      const a = D.loso_scores.find((r) => r.target === 'Temp' && r.date === S.date), b = D.loso_scores.find((r) => r.target === 'EC' && r.date === S.date);
      items.push(`${day.survey}차 현장 조사일 — 이 날을 빼고 학습하면 수온 RMSE ${fx(num(a.rmse), 2)} °C, EC ${fx(num(b.rmse), 1)} μS/cm, 공간 순위상관 ${fx(num(a.spearman), 2)} · ${fx(num(b.spearman), 2)}. <a href="#" data-goto="spatial">공간 비교</a>`);
    }
    const mt = num(day.temp_missing), me = num(day.ec_missing);
    items.push(mt || me ? `<span class="pw-warn">모형 입력 결측: 수온 ${mt}개, EC ${me}개 — 이 날 지도는 참고만 한다.</span>` : '모형 입력은 모두 있다.');
    document.getElementById('pw-sum').innerHTML = items.map((s) => `<li>${s}</li>`).join('');
    for (const tk of ['Temp', 'EC']) {
      const tt = TGT[tk], f = field(tk, S.date), dom = niceDomain(Array.from(f), tk === 'Temp' ? 0.2 : 5);
      const sc = d3.scaleLinear().domain(dom).range([0, 1]).clamp(true);
      const box = document.getElementById(tk === 'Temp' ? 'pw-ov-temp' : 'pw-ov-ec');
      const svg = drawMap(box, D.geo.cells.map((c, j) => ({ x: c.x, y: c.y, v: f[j] })), (v) => tt.ramp(sc(v)), `${tk === 'Temp' ? '수온' : 'EC'} 예측`, false, 320);
      svg.style('cursor', 'pointer').on('click', () => setState({ tab: 'map', target: tk }));
      drawLegend(document.getElementById(tk === 'Temp' ? 'pw-ov-temp-lg' : 'pw-ov-ec-lg'), dom, tt, 3);
    }
    renderLakeSeries(document.getElementById('pw-out-chart'), 90, false, 230);
    document.getElementById('pw-out-h').textContent = `최근 90일 호 평균 ${T().name === 'EC' ? '전기전도도(EC)' : '수온'}`;
    const st = D.data_status;
    const lastLake = d3.max(st.lake, (r) => r.last);
    const ovs = [
      ['입력 자료 마지막 날', dateLabel(d3.min(st.sources, (r) => r.last))],
      ['측정망 마지막 관측', dateLabel(lastLake)],
      ['현장 조사', `18회 · 마지막 ${dateLabel(SURVEY_LAST())}`],
      ['입력 결측일 · 수온 / EC', `${st.gaps.Temp.days}일 / ${st.gaps.EC.days}일`],
    ];
    document.getElementById('pw-ov-status').replaceChildren(...ovs.map(([a, b]) => { const d = el('div', 'pw-stat'); d.appendChild(el('span', '', a)); d.appendChild(el('b', '', b)); return d; }));
  };
  const SURVEY_LAST = () => D.days.filter((r) => has(r.survey)).slice(-1)[0].date;

  // ---------------------------------------------------------------- 추이
  const windowOf = (days) => {
    const first = D.days[0].date;
    if (!days) return [first, S.date];
    const a = shift(S.date, -(days - 1));
    return [a < first ? first : a, S.date];
  };
  const renderLakeSeries = (box, days, lastYear, H) => {
    const t = T(), k = t.key, [from, to] = windowOf(days);
    const rows = D.days.map((r) => ({ t: asT(r.date), date: r.date, v: num(r[`${k}_missing`]) > 0 ? NaN : num(r[`${k}_mean`]),
      lo: num(r[`${k}_min`]), hi: num(r[`${k}_max`]), miss: num(r[`${k}_missing`]) }));
    const obs = lakeObs(k);
    const series = [
      { type: 'band', data: rows.filter((p) => !(p.miss > 0)), color: 'var(--accent)', opacity: 0.15 },
      { type: 'line', data: rows, color: 'var(--accent)' },
      { type: 'dots', data: Array.from(obs, ([d, v]) => ({ t: asT(d), v })), color: 'var(--fg)' },
    ];
    if (lastYear) {
      series.unshift({ type: 'line', data: rows.map((p) => ({ t: d3.utcYear.offset(p.t, 1), v: p.v })), color: 'var(--muted)', dash: '4 3', width: 1.3 });
    }
    tsChart(box, { H: H || 250, from, to, unit: t.unit, series, label: `호 평균 ${t.name} 추이`,
      tip: (d) => {
        const r = D.days[D.dayIdx.get(d)], o = obs.get(d), ly = D.days[D.dayIdx.get(shift(d, -365))];
        const lines = [`예측 ${num(r[`${k}_missing`]) > 0 ? '입력 결측' : fx(num(r[`${k}_mean`]), t.sd + 1) + ' ' + t.unit} (격자 ${fx(num(r[`${k}_min`]), t.sd)}~${fx(num(r[`${k}_max`]), t.sd)})`];
        if (Number.isFinite(o)) lines.push(`측정망 관측 ${fx(o, t.sd + 1)} ${t.unit}`);
        if (lastYear && ly) lines.push(`작년 같은 날 예측 ${fx(num(ly[`${k}_mean`]), t.sd + 1)} ${t.unit}`);
        if (has(r.survey)) lines.push(`${r.survey}차 현장 조사일`);
        return lines;
      } });
  };
  const DRV = () => D.drivers_idx;
  const drv = (d, c) => { const i = DRV().get(d); return i === undefined ? NaN : num(D.drivers[c][i]); };
  const renderTrend = () => {
    const t = T(), k = t.key, days = S.period, [from, to] = windowOf(days);
    const ly = document.getElementById('pw-lastyear').checked;
    $$('#pw-period button').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.days) === days)));
    document.querySelector('.pw-ly-key').hidden = !ly;
    document.getElementById('pw-tr-h').textContent = `호 평균 ${t.name === 'EC' ? 'EC' : '수온'} · 상류 · 유량 · 기상 · ${dateLabel(from)} ~ ${dateLabel(to)}`;
    document.getElementById('pw-tr1-h').textContent = `호 평균 ${t.name === 'EC' ? 'EC' : '수온'} 예측과 측정망 관측`;
    document.getElementById('pw-tr2-h').textContent = `상류 세 하천 ${t.name === 'EC' ? 'EC' : '수온'} · 수질자동측정망 일평균`;
    renderLakeSeries(document.getElementById('pw-tr-lake'), days, ly, 260);
    const dd = D.drivers.date.map((d) => ({ d, t: asT(d) }));
    const ser = (c, color, extra) => ({ type: 'line', data: dd.map((p) => ({ t: p.t, v: drv(p.d, c) })), color, ...(extra || {}) });
    tsChart(document.getElementById('pw-tr-up'), { H: 190, from, to, unit: t.unit, label: '상류 세 하천',
      series: RIVERS.map(([r, , c]) => ser(`up_${k}_${r}`, c)),
      tip: (d) => RIVERS.map(([r, name]) => `${name} ${fx(drv(d, `up_${k}_${r}`), t.sd + 1)} ${t.unit}`) });
    tsChart(document.getElementById('pw-tr-q'), { H: 190, from, to, unit: 'm³/s', label: '방류량·유량', yZero: true,
      series: [ser('q_total', 'var(--fg)', { width: 1.2, dash: '4 3' }), ...RIVERS.map(([r, , c]) => ser(`q_${r}`, c))],
      tip: (d) => [`총유량 ${fx(drv(d, 'q_total'), 0)}`, `청평댐 ${fx(drv(d, 'q_bukhan'), 0)} · 이포보 ${fx(drv(d, 'q_namhan'), 0)} · 경안천 ${fx(drv(d, 'q_gyeongan'), 1)} m³/s`] });
    tsChart(document.getElementById('pw-tr-met'), { H: 190, from, to, unit: '°C', unit2: 'mm', label: '기온·강수량',
      series: [{ type: 'bars', data: dd.map((p) => ({ t: p.t, v: drv(p.d, 'rain_yangpyeong') })), axis: 'y2', color: 'var(--c1)' }, ser('air_yangpyeong', 'var(--c2)')],
      tip: (d) => [`양평 기온 ${fx(drv(d, 'air_yangpyeong'), 1)} °C`, `양평 강수량 ${fx(drv(d, 'rain_yangpyeong'), 1)} mm`, `경기광주 ${fx(drv(d, 'air_gwangju'), 1)} °C · ${fx(drv(d, 'rain_gwangju'), 1)} mm`] });
    renderStation();
  };

  // ---------------------------------------------------------------- 원인(SHAP)
  const GROUPS = ['계절', '시각', '위치', '상류 수질(전일)', '유량(전일)', '기상(전일)', '3·7일 창'];
  const GCOL = { '계절': 'var(--c4)', '시각': 'var(--muted)', '위치': 'var(--c5)', '상류 수질(전일)': 'var(--c1)', '유량(전일)': 'var(--c3)', '기상(전일)': 'var(--c2)', '3·7일 창': 'var(--k-auto)' };
  const GROUP_OF = (f) => (D.features[f] ? D.features[f].group : f);
  const renderCause = () => {
    const t = T(), tk = S.target, sh = D.shap[tk], i = D.dayIdx.get(S.date), dec = tk === 'Temp' ? 2 : 1;
    const g = shapGroups(tk, i), gm = new Map(g.map((q) => [q.g, q.v]));
    const total = sh.base + d3.sum(g, (q) => q.v);
    document.getElementById('pw-cause-h').textContent = `${dateLabel(S.date)} 호 평균 ${t.name === 'EC' ? 'EC' : '수온'} ${fx(total, t.sd + 1)} ${t.unit}: 기준값 ${fx(sh.base, t.sd + 1)}에서 무엇이 올리고 내렸나`;
    document.getElementById('pw-shap-cells').textContent = sh.cells;
    // 폭포 그래프
    const box = document.getElementById('pw-wf'), groups = GROUPS.filter((q) => gm.has(q));
    let cum = sh.base;
    const rows = [{ k: '기준값', a: 0, b: sh.base, base: true }];
    for (const q of groups) { const v = gm.get(q); rows.push({ k: q, a: cum, b: cum + v, v }); cum += v; }
    rows.push({ k: '그날 예측(표본 평균)', a: 0, b: cum, base: true });
    const W = box.clientWidth || 600, rowH = 30, H = rows.length * rowH + 30, lw = 150;
    const svg = svgIn(box, W, H, '정보원별 기여 폭포 그래프');
    svg.selectAll('*').remove();
    const lo = d3.min(rows, (r) => Math.min(r.a, r.b)), hi = d3.max(rows, (r) => Math.max(r.a, r.b));
    const pad = (hi - lo) * 0.08 || 1;
    const dom = tk === 'Temp' ? [Math.min(0, lo - pad), hi + pad] : [Math.max(0, lo - pad * 3), hi + pad];
    const x = d3.scaleLinear(dom, [lw + 8, W - 60]).nice();
    svg.append('g').attr('class', 'pw-gridline').attr('transform', `translate(0,${H - 24})`)
      .call(d3.axisBottom(x).ticks(5).tickSize(-(H - 30)).tickFormat('')).call(axisClean);
    svg.append('g').attr('class', 'pw-axis').attr('transform', `translate(0,${H - 24})`).call(d3.axisBottom(x).ticks(5).tickSizeOuter(0)).call(axisClean);
    svg.append('text').attr('class', 'pw-ylab').attr('x', W - 4).attr('y', H - 4).attr('text-anchor', 'end').text(t.unit);
    const gr = svg.append('g').selectAll('g').data(rows).join('g').attr('transform', (d, j) => `translate(0,${j * rowH + 4})`);
    gr.append('text').attr('class', 'pw-ilab').attr('x', lw).attr('y', 17).attr('text-anchor', 'end').style('font-weight', (d) => (d.base ? 700 : 400)).text((d) => d.k);
    gr.append('rect').attr('x', (d) => x(Math.min(d.a, d.b))).attr('width', (d) => Math.max(1.5, Math.abs(x(d.b) - x(d.a)))).attr('y', 5).attr('height', 18).attr('rx', 2)
      .style('fill', (d) => (d.base ? 'var(--muted-bar)' : d.v >= 0 ? 'var(--bad)' : 'var(--c1)'));
    gr.append('text').attr('class', 'pw-ival').attr('x', (d) => x(Math.max(d.a, d.b)) + 4).attr('y', 18)
      .text((d) => (d.base ? fx(d.b, t.sd + 1) : d3.format(`+.${dec}f`)(half(d.v, dec))));
    gr.filter((d, j) => j > 0 && j < rows.length - 1).append('line').attr('x1', (d) => x(d.b)).attr('x2', (d) => x(d.b)).attr('y1', 23).attr('y2', rowH + 5)
      .style('stroke', 'var(--muted)').style('stroke-dasharray', '2 2');
    // 입력별 상위 10
    const fv = sh.features.map((f, j) => ({ f, v: sh.values[i][j] })).sort((a, b) => Math.abs(b.v) - Math.abs(a.v)).slice(0, 10);
    const tb = document.getElementById('pw-shap-top'), W2 = tb.clientWidth || 500, H2 = fv.length * 24 + 8;
    const s2 = svgIn(tb, W2, H2, '입력별 기여 상위 10개');
    s2.selectAll('*').remove();
    const labs = s2.selectAll('text.pw-ilab').data(fv).join('text').attr('class', 'pw-ilab').attr('y', (d, j) => j * 24 + 16)
      .text((d) => `${D.features[d.f] ? D.features[d.f].label : d.f} = ${fmtFeat(d.f, S.date)}`);
    const lw2 = d3.max(labs.nodes(), (n) => n.getComputedTextLength()) || 150;
    labs.attr('x', lw2 + 4).attr('text-anchor', 'end');
    const mx = d3.max(fv, (d) => Math.abs(d.v)) || 1;
    const x2 = d3.scaleLinear([-mx, mx], [lw2 + 14, W2 - 50]);
    s2.append('line').attr('x1', x2(0)).attr('x2', x2(0)).attr('y1', 0).attr('y2', H2).style('stroke', 'var(--line)');
    s2.selectAll('rect.pw-ibar').data(fv).join('rect').attr('class', 'pw-ibar').attr('x', (d) => x2(Math.min(0, d.v))).attr('y', (d, j) => j * 24 + 5)
      .attr('width', (d) => Math.max(1, Math.abs(x2(d.v) - x2(0)))).attr('height', 14).attr('rx', 2).style('fill', (d) => (d.v >= 0 ? 'var(--bad)' : 'var(--c1)'));
    s2.selectAll('text.pw-ival').data(fv).join('text').attr('class', 'pw-ival').attr('x', (d) => (d.v >= 0 ? x2(d.v) + 4 : x2(d.v) - 4))
      .attr('text-anchor', (d) => (d.v >= 0 ? 'start' : 'end')).attr('y', (d, j) => j * 24 + 16).text((d) => d3.format(`+.${dec}f`)(half(d.v, dec)));
    // 최근 1년 정보원별 기여
    const [from, to] = windowOf(365);
    const keyBox = document.getElementById('pw-ct-key');
    const present = GROUPS.filter((q) => sh.features.some((f) => GROUP_OF(f) === q));
    keyBox.replaceChildren(...present.map((q) => { const sp = el('span'); const ii = el('i', 'pw-sw'); ii.style.background = GCOL[q]; sp.appendChild(ii); sp.appendChild(document.createTextNode(q)); return sp; }));
    const gseries = D.days.map((r, j) => ({ t: asT(r.date), m: new Map(shapGroups(tk, j).map((q) => [q.g, q.v])) }));
    tsChart(document.getElementById('pw-ct-chart'), { H: 260, from, to, unit: t.unit, label: '정보원별 기여 추이',
      series: present.map((q) => ({ type: 'line', data: gseries.map((p) => ({ t: p.t, v: p.m.get(q) })), color: GCOL[q], width: 1.4 })),
      tip: (d) => { const m = new Map(shapGroups(tk, D.dayIdx.get(d)).map((q) => [q.g, q.v])); return present.map((q) => `${q} ${d3.format(`+.${dec}f`)(half(m.get(q), dec))}`); } });
    renderAnalog();
  };
  const fmtFeat = (f, d) => {
    if (f === 'x' || f === 'y') return '격자마다';
    if (f.startsWith('doy') || f.startsWith('hour')) return '날짜·시각';
    const v = num(dayRow(d)[f]);
    if (!Number.isFinite(v)) return '결측';
    if (f.includes('ratio')) return fx(v * 100, 0) + '%';
    if (f.startsWith('q_')) return fx(v, 0);
    return fx(v, Math.abs(v) >= 100 ? 0 : 1);
  };
  const renderAnalog = () => {
    const t = T(), k = t.key;
    const keys = [...RIVERS.map(([r]) => `up_${k}_${r}_d1`), 'q_total_d1', 'air_yangpyeong_d1', 'air_gwangju_d1'];
    const stats = keys.map((c) => { const v = D.days.map((r) => num(r[c])).filter(Number.isFinite); return [d3.mean(v), d3.deviation(v) || 1]; });
    const z = (r) => keys.map((c, j) => (num(r[c]) - stats[j][0]) / stats[j][1]);
    const cur = z(dayRow());
    const rows = D.days.filter((r) => has(r.survey)).map((r) => {
      const zz = z(r), ok = zz.every(Number.isFinite) && cur.every(Number.isFinite);
      return { r, dist: ok ? Math.sqrt(d3.sum(zz, (v, j) => (v - cur[j]) ** 2)) : NaN };
    }).filter((q) => Number.isFinite(q.dist)).sort((a, b) => a.dist - b.dist).slice(0, 5);
    const tb = document.querySelector('#pw-analog tbody');
    tb.replaceChildren(...rows.map(({ r, dist }) => {
      const ls = D.loso_scores.find((q) => q.target === S.target && q.date === r.date);
      const tr = el('tr', r.date === S.date ? 'pw-final' : '');
      const th = el('th', 'pw-l'); th.scope = 'row'; th.appendChild(el('b', '', `${r.survey}차`)); th.appendChild(el('span', 'pw-sub', `${dateLabel(r.date)} · ${seasonOf(r.date)[0]}${r.date === S.date ? ' · 선택한 날' : ''}`)); tr.appendChild(th);
      tr.appendChild(el('td', '', fx(dist, 2)));
      tr.appendChild(el('td', 'pw-l', RIVERS.map(([rr]) => fx(num(r[`up_${k}_${rr}_d1`]), t.sd)).join(' · ') + ' ' + t.unit));
      tr.appendChild(el('td', '', `${fx(num(r.q_total_d1), 0)} m³/s`));
      tr.appendChild(el('td', '', `${fx(num(ls.rmse), t.dec)} ${t.unit}`));
      tr.appendChild(el('td', '', fx(num(ls.spearman), 2)));
      const td = el('td'); const b = el('button', 'pw-btn pw-btn-sm', '공간 비교'); b.type = 'button';
      b.addEventListener('click', () => setState({ tab: 'spatial', date: r.date })); td.appendChild(b); tr.appendChild(td);
      return tr;
    }));
  };

  // ---------------------------------------------------------------- 공간 비교(상대 순위)
  const pctRank = (arr) => {
    const idx = d3.range(arr.length).sort((a, b) => arr[a] - arr[b]), out = new Float64Array(arr.length);
    let j = 0;
    while (j < idx.length) {
      let k2 = j; while (k2 + 1 < idx.length && arr[idx[k2 + 1]] === arr[idx[j]]) k2++;
      const rk = (j + k2) / 2;
      for (let q = j; q <= k2; q++) out[idx[q]] = arr.length > 1 ? rk / (arr.length - 1) * 100 : 50;
      j = k2 + 1;
    }
    return out;
  };
  const surveyFor = (date) => {
    const sv = D.days.filter((r) => has(r.survey));
    const exact = sv.find((r) => r.date === date);
    if (exact) return [exact, false];
    const t0 = asT(date);
    return [sv.reduce((a, b) => (Math.abs(asT(b.date) - t0) < Math.abs(asT(a.date) - t0) ? b : a)), true];
  };
  const renderSpatial = () => {
    const t = T(), k = t.key, [sv, near] = surveyFor(S.date), n = sv.survey;
    const sel = document.getElementById('pw-sp-survey');
    sel.value = sv.date;
    document.getElementById('pw-sp-near').hidden = !near;
    document.getElementById('pw-sp-h').textContent = `${n}차 · ${dateLabel(sv.date)} · ${seasonOf(sv.date)[0]} — ${t.name === 'EC' ? 'EC' : '수온'}가 높고 낮은 곳`;
    const cells = D.survey_rel.filter((r) => r.s === n && has(r[`${k}_o`]));
    const ls = D.loso_scores.find((q) => q.target === S.target && q.survey === n);
    const st = [
      ['공간 순위상관 ρ', fx(num(ls.spearman), 2)],
      ['높은 곳 일치 · 상위 25%', `${fx(num(ls.top25) * 100, 0)}%`],
      ['낮은 곳 일치 · 하위 25%', `${fx(num(ls.low25) * 100, 0)}%`],
      ['조사일 제외 RMSE', `${fx(num(ls.rmse), t.dec)} ${t.unit}`],
      ['비교한 100 m 셀', `${cells.length}칸`],
    ];
    document.getElementById('pw-sp-stats').replaceChildren(...st.map(([a, b]) => { const d = el('div', 'pw-stat'); d.appendChild(el('span', '', a)); d.appendChild(el('b', '', b)); return d; }));
    const sc = d3.scaleLinear([0, 100], [0, 1]), colorOf = (v) => t.ramp(sc(v));
    const tt = { ...t, unit: '순위', dec: 0 };
    const withT = (fn) => { const prev = TGT[S.target]; TGT[S.target] = tt; try { return fn(); } finally { TGT[S.target] = prev; } };
    withT(() => {
      drawMap(document.getElementById('pw-sp-obs'), cells.map((c) => ({ x: num(c.x), y: num(c.y), v: num(c[`${k}_o`]) })), colorOf, '실측 상대 순위', true);
      drawMap(document.getElementById('pw-sp-loso'), cells.map((c) => ({ x: num(c.x), y: num(c.y), v: num(c[`${k}_p`]) })), colorOf, '조사일 제외 예측 상대 순위', true);
      const f = field(S.target, sv.date), rk = pctRank(Array.from(f));
      drawMap(document.getElementById('pw-sp-full'), D.geo.cells.map((c, j) => ({ x: c.x, y: c.y, v: rk[j] })), colorOf, '최종 모형 상대 순위', false);
      drawLegend(document.getElementById('pw-sp-legend'), [0, 100], { ...t, unit: '순위', sd: 0 });
    });
    // 조사일별 공간 일치도
    const box = document.getElementById('pw-spa-chart');
    document.getElementById('pw-spa-h').textContent = `${t.name === 'EC' ? 'EC' : '수온'} 공간 순위상관: 18회 평균 ${fx(d3.mean(D.loso_scores.filter((q) => q.target === S.target), (q) => num(q.spearman)), 2)}`;
    const rows = D.loso_scores.filter((q) => q.target === S.target).map((q) => ({ s: String(q.survey), date: q.date, v: num(q.spearman), q }));
    const W = box.clientWidth || 600, H = 260, m = { t: 22, r: 10, b: 26, l: 40 };
    const svg = svgIn(box, W, H, '조사일별 공간 순위상관');
    svg.selectAll('*').remove();
    const x = d3.scaleBand(rows.map((r) => r.s), [m.l, W - m.r]).paddingInner(0.25).paddingOuter(0.1);
    const y = d3.scaleLinear([Math.min(0, d3.min(rows, (r) => r.v)), 1], [H - m.b, m.t]).nice();
    svg.append('g').attr('class', 'pw-gridline').attr('transform', `translate(${m.l},0)`).call(d3.axisLeft(y).ticks(5).tickSize(-(W - m.l - m.r)).tickFormat('')).call(axisClean);
    svg.append('g').attr('class', 'pw-axis').attr('transform', `translate(0,${H - m.b})`)
      .call(d3.axisBottom(x).tickValues(x.domain().filter((_, j) => j % (x.bandwidth() < 18 ? 2 : 1) === 0)).tickFormat((s) => s + '차').tickSizeOuter(0)).call(axisClean);
    svg.append('g').attr('class', 'pw-axis').attr('transform', `translate(${m.l},0)`).call(d3.axisLeft(y).ticks(5).tickSizeOuter(0)).call(axisClean);
    svg.append('text').attr('class', 'pw-ylab').attr('x', m.l - 4).attr('y', m.t - 8).attr('text-anchor', 'end').text('ρ');
    svg.append('g').selectAll('rect').data(rows).join('rect').attr('x', (d) => x(d.s)).attr('width', x.bandwidth())
      .attr('y', (d) => y(Math.max(0, d.v))).attr('height', (d) => Math.abs(y(d.v) - y(0))).attr('rx', 1.5)
      .style('fill', (d) => seasonOf(d.date)[2]).style('opacity', (d) => (d.date === sv.date ? 1 : 0.45)).style('cursor', 'pointer')
      .on('click', (ev, d) => setState({ date: d.date }));
    const tip = tipOf(box);
    svg.selectAll('rect').on('pointermove', (ev, d) => {
      const [mx, my] = d3.pointer(ev, box);
      showTip(box, tip, [`${d.s}차 · ${dateLabel(d.date)} · ${seasonOf(d.date)[0]}`, `순위상관 ρ ${fx(d.v, 2)}`, `상위 25% 일치 ${fx(num(d.q.top25) * 100, 0)}% · 하위 25% ${fx(num(d.q.low25) * 100, 0)}%`], mx, my);
    }).on('pointerleave', () => { tip.hidden = true; });
  };

  // ---------------------------------------------------------------- 상관
  const CORR_VARS = (k) => [...RIVERS.map(([r, name]) => [`up_${k}_${r}`, `${name} ${k === 'temp' ? '수온' : 'EC'}`]),
    ['q_bukhan', '청평댐 방류량'], ['q_namhan', '이포보 방류량'], ['q_gyeongan', '경안천 유량'], ['q_total', '세 하천 총유량'],
    ['q_bukhan_ratio', '북한강 유량 비율'], ['q_namhan_ratio', '남한강 유량 비율'],
    ['air_yangpyeong', '양평 기온'], ['air_gwangju', '경기광주 기온'], ['rain_yangpyeong', '양평 강수량'], ['rain_gwangju', '경기광주 강수량']];
  const lagged = (c, d, L) => {
    const v = d3.range(1, L + 1).map((j) => drv(shift(d, -j), c)).filter(Number.isFinite);
    if (v.length < (L === 1 ? 1 : Math.ceil(2 * L / 3))) return NaN;
    return c.startsWith('rain') ? d3.sum(v) : d3.mean(v);
  };
  const pearson = (xs, ys) => {
    const mx = d3.mean(xs), my = d3.mean(ys);
    let a = 0, b = 0, c = 0;
    for (let j = 0; j < xs.length; j++) { a += (xs[j] - mx) * (ys[j] - my); b += (xs[j] - mx) ** 2; c += (ys[j] - my) ** 2; }
    return a / Math.sqrt(b * c);
  };
  const renderCorr = () => {
    const t = T(), k = t.key, obs = lakeObs(k, S.corrSite);
    document.getElementById('pw-corr-h').textContent = `입력 변수와 팔당호 ${t.name === 'EC' ? 'EC' : '수온'}(측정망 관측)의 상관`;
    const div = d3.scaleLinear([-1, 0, 1], ['#2166ac', '#f7f7f7', '#b2182b']);
    const tb = document.querySelector('#pw-corr-table tbody');
    const vars = CORR_VARS(k);
    if (!vars.some(([c]) => c === S.corr.v)) S.corr.v = vars[0][0];
    tb.replaceChildren(...vars.map(([c, name]) => {
      const tr = el('tr');
      const th = el('th', 'pw-l'); th.scope = 'row'; th.textContent = name; tr.appendChild(th);
      let nmax = 0;
      for (const L of [1, 3, 7]) {
        const xs = [], ys = [];
        for (const [d, y] of obs) { const xv = lagged(c, d, L); if (Number.isFinite(xv)) { xs.push(xv); ys.push(y); } }
        const r = xs.length > 5 ? pearson(xs, ys) : NaN; nmax = Math.max(nmax, xs.length);
        const td = el('td', 'pw-rcell' + (S.corr.v === c && S.corr.L === L ? ' pw-rsel' : ''), Number.isFinite(r) ? d3.format('+.2f')(r) : '—');
        if (Number.isFinite(r)) { td.style.background = div(r); td.style.color = Math.abs(r) > 0.6 ? '#fff' : '#111'; }
        td.tabIndex = 0; td.title = `${name} · ${L === 1 ? '전일' : L + '일'} · 누르면 산점도`;
        const go = () => { S.corr = { v: c, L }; renderCorr(); };
        td.addEventListener('click', go); td.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') go(); });
        tr.appendChild(td);
      }
      tr.appendChild(el('td', 'pw-muted', `${nmax}일`));
      return tr;
    }));
    // 산점도
    const [c, L] = [S.corr.v, S.corr.L], name = vars.find((q) => q[0] === c)[1];
    const pts = [];
    for (const [d, y] of obs) { const xv = lagged(c, d, L); if (Number.isFinite(xv)) pts.push({ d, x: xv, y }); }
    const r = pts.length > 5 ? pearson(pts.map((p) => p.x), pts.map((p) => p.y)) : NaN;
    const xu = c.startsWith('up_') ? t.unit : c.includes('ratio') ? '비율' : c.startsWith('q_') ? 'm³/s' : c.startsWith('air') ? '°C' : 'mm';
    document.getElementById('pw-sc-h').textContent = `${name} (${L === 1 ? '전일' : L + '일 ' + (c.startsWith('rain') ? '합' : '평균')}) 와 측정망 ${t.name === 'EC' ? 'EC' : '수온'} · r = ${Number.isFinite(r) ? d3.format('+.2f')(r) : '—'} · ${pts.length}일`;
    seasonKey(document.getElementById('pw-sc-key'));
    const box = document.getElementById('pw-scatter'), W = box.clientWidth || 600, H = 300, m = { t: 16, r: 14, b: 34, l: 50 };
    const svg = svgIn(box, W, H, '산점도');
    svg.selectAll('*').remove();
    if (!pts.length) return;
    const x = d3.scaleLinear(d3.extent(pts, (p) => p.x), [m.l, W - m.r]).nice(), y = d3.scaleLinear(d3.extent(pts, (p) => p.y), [H - m.b, m.t]).nice();
    svg.append('g').attr('class', 'pw-gridline').attr('transform', `translate(${m.l},0)`).call(d3.axisLeft(y).ticks(5).tickSize(-(W - m.l - m.r)).tickFormat('')).call(axisClean);
    svg.append('g').attr('class', 'pw-axis').attr('transform', `translate(0,${H - m.b})`).call(d3.axisBottom(x).ticks(6).tickSizeOuter(0)).call(axisClean);
    svg.append('g').attr('class', 'pw-axis').attr('transform', `translate(${m.l},0)`).call(d3.axisLeft(y).ticks(5).tickSizeOuter(0)).call(axisClean);
    svg.append('text').attr('class', 'pw-ylab').attr('x', m.l - 4).attr('y', m.t - 4).attr('text-anchor', 'end').text(t.unit);
    svg.append('text').attr('class', 'pw-ylab').attr('x', W - m.r).attr('y', H - 4).attr('text-anchor', 'end').text(`${name} · ${xu}`);
    const mx_ = d3.mean(pts, (p) => p.x), my_ = d3.mean(pts, (p) => p.y);
    const b1 = d3.sum(pts, (p) => (p.x - mx_) * (p.y - my_)) / d3.sum(pts, (p) => (p.x - mx_) ** 2), b0 = my_ - b1 * mx_;
    const [xa, xb] = x.domain();
    svg.append('line').attr('x1', x(xa)).attr('x2', x(xb)).attr('y1', y(b0 + b1 * xa)).attr('y2', y(b0 + b1 * xb))
      .style('stroke', 'var(--muted)').style('stroke-dasharray', '4 3');
    svg.append('g').selectAll('circle').data(pts).join('circle').attr('cx', (p) => x(p.x)).attr('cy', (p) => y(p.y)).attr('r', 3.4)
      .style('fill', (p) => seasonOf(p.d)[2]).style('opacity', 0.85).style('stroke', (p) => (p.d === S.date ? 'var(--fg)' : 'none')).style('cursor', 'pointer')
      .on('click', (ev, p) => setState({ date: p.d }));
    const tip = tipOf(box);
    svg.selectAll('circle').on('pointermove', (ev, p) => {
      const [mx, my] = d3.pointer(ev, box);
      showTip(box, tip, [`${dateLabel(p.d)} · ${seasonOf(p.d)[0]}`, `${name} ${fx(p.x, 2)}`, `측정망 ${fx(p.y, t.sd + 1)} ${t.unit}`], mx, my);
    }).on('pointerleave', () => { tip.hidden = true; });
  };

  // ---------------------------------------------------------------- 자료 상태
  const renderStatus = () => {
    const st = D.data_status;
    document.getElementById('pw-st-period').textContent = `${dateLabel(st.period[0])} ~ ${dateLabel(st.period[1])}`;
    document.getElementById('pw-st-last').textContent = dateLabel(d3.min(st.sources, (r) => r.last));
    document.getElementById('pw-st-built').textContent = st.built_at;
    const tb = document.querySelector('#pw-st-src tbody');
    tb.replaceChildren(...st.sources.map((r) => {
      const tr = el('tr');
      const th = el('th', 'pw-l'); th.scope = 'row'; th.textContent = r.name; tr.appendChild(th);
      tr.appendChild(el('td', 'pw-l', r.item)); tr.appendChild(el('td', '', dateLabel(r.first))); tr.appendChild(el('td', '', dateLabel(r.last)));
      tr.appendChild(el('td', r.missing ? 'pw-badc' : '', `${r.missing}일`)); tr.appendChild(el('td', '', r.longest_gap ? `${r.longest_gap}일` : '—'));
      const ok = r.missing === 0, warn = r.missing > 30;
      const td = el('td', 'pw-l'); td.appendChild(el('span', 'pw-chip ' + (ok ? 'pw-chip-test' : warn ? 'pw-chip-warn' : ''), ok ? '정상' : warn ? '결측 많음' : '일부 결측')); tr.appendChild(td);
      return tr;
    }));
    const gl = document.getElementById('pw-st-gaps');
    gl.replaceChildren(...['Temp', 'EC'].flatMap((tk) => {
      const g = st.gaps[tk], runs = g.runs.map(([a, b]) => { const n = (asT(b) - asT(a)) / 864e5 + 1; return `${dateLabel(a)}${a === b ? '' : '~' + dateLabel(b).slice(5)}(${n}일)`; });
      const show = runs.length > 10 ? runs.slice(0, 10).join(', ') + ` 외 ${runs.length - 10}구간` : runs.join(', ') || '없음';
      return [el('dt', '', `${tk === 'Temp' ? '수온' : 'EC'} 모형 · ${g.days}일`), el('dd', '', show)];
    }));
    const lt = document.querySelector('#pw-st-lake tbody');
    lt.replaceChildren(...st.lake.map((r) => {
      const tr = el('tr'); const th = el('th', 'pw-l'); th.scope = 'row'; th.textContent = r.site; tr.appendChild(th);
      [`${r.dates}일`, d3.format(',')(r.rows), dateLabel(r.first), dateLabel(r.last)].forEach((v) => tr.appendChild(el('td', '', v)));
      return tr;
    }));
    const sv = document.querySelector('#pw-st-surv tbody');
    sv.replaceChildren(...st.surveys.map((r) => {
      const tr = el('tr', r.date === S.date ? 'pw-final' : ''); const th = el('th', 'pw-l'); th.scope = 'row'; th.textContent = `${r.survey}차`; tr.appendChild(th);
      tr.appendChild(el('td', '', dateLabel(r.date))); tr.appendChild(el('td', 'pw-l', PERIODS[periodOf(r.date)][0]));
      [r.temp_rows, r.temp_cells, r.ec_rows, r.ec_cells].forEach((v) => tr.appendChild(el('td', '', d3.format(',')(v))));
      return tr;
    }));
  };

  // ---------------------------------------------------------------- 파생 요약(소개·유역 화면의 숫자)
  const derive = () => {
    const o = D.geo.outline;
    const area = Math.abs(d3.sum(o, (p, i) => { const q = o[(i + 1) % o.length]; return p.x * q.y - q.x * p.y; })) / 2;
    D.geo_info = [{ cells: D.geo.cells.length, area_km2: area / 1e6, w_km: (d3.max(o, (p) => p.x) - d3.min(o, (p) => p.x)) / 1000,
      h_km: (d3.max(o, (p) => p.y) - d3.min(o, (p) => p.y)) / 1000, days: D.days.length,
      from: dateLabel(D.days[0].date), to: dateLabel(D.days[D.days.length - 1].date), noobs: D.days.filter((d) => dayKind(d) === 'none').length }];
    D.loso_info = Object.keys(TGT).map((k) => {
      const r = D.loso_scores.filter((q) => q.target === k), w = r.reduce((a, b) => (num(b.rmse) > num(a.rmse) ? b : a));
      return { target: k, mean: d3.mean(r, (q) => num(q.rmse)), median: d3.median(r, (q) => num(q.rmse)),
        worst: `${w.survey}차 ${fx(num(w.rmse), TGT[k].sd + 1)}`, rho: d3.mean(r, (q) => num(q.spearman)) };
    });
    D.latest = [...D.days].reverse().find((r) => !(num(r.temp_missing) > 0) && !(num(r.ec_missing) > 0)).date;
  };

  // ---------------------------------------------------------------- 컨트롤과 전체 그리기
  const PANEL = {
    intro: () => { renderRivers(); renderTimeline(); renderSeasons(); },
    overview: () => { renderOverview(); },
    map: () => { renderMaps(); },
    trend: () => { renderTrend(); },
    cause: () => { renderCause(); },
    spatial: () => { renderSpatial(); },
    corr: () => { renderCorr(); },
    models: () => { renderDevChart(); renderDevTable(); renderSurveys(); renderImportance(); },
    status: () => { renderStatus(); },
    basin: () => { renderWatershed(); renderBasin(); renderLake(); renderSiteTable(); },
    faq: () => {},
  };
  const stopPlay = () => {
    if (!playTimer) return;
    clearInterval(playTimer); playTimer = 0;
    const b = document.getElementById('pw-play'); b.setAttribute('aria-pressed', 'false'); b.textContent = '▶ 재생';
  };
  const setupControls = () => {
    const dateEl = document.getElementById('pw-date');
    dateEl.min = D.days[0].date; dateEl.max = D.days[D.days.length - 1].date;
    dateEl.addEventListener('change', () => { if (dateEl.value && dateEl.validity.valid) setState({ date: dateEl.value }); });
    dateEl.addEventListener('blur', () => { dateEl.value = S.date; });
    $$('.js-step').forEach((b) => b.addEventListener('click', () => { stopPlay(); setState({ date: shift(S.date, Number(b.dataset.step)) }); }));
    document.getElementById('pw-latest').addEventListener('click', () => { stopPlay(); setState({ date: D.latest }); });
    const surveys = D.days.filter((r) => has(r.survey));
    const opt = (r) => new Option(`${r.survey}차 · ${dateLabel(r.date)} · ${seasonOf(r.date)[0]}`, r.date);
    const sv = document.getElementById('pw-survey');
    sv.replaceChildren(new Option('조사일로 이동', ''), ...surveys.map(opt));
    sv.addEventListener('change', () => { if (sv.value) { stopPlay(); setState({ date: sv.value }); } });
    const sp = document.getElementById('pw-sp-survey');
    sp.replaceChildren(...surveys.map(opt));
    sp.addEventListener('change', () => setState({ date: sp.value }));
    const play = document.getElementById('pw-play');
    play.addEventListener('click', () => {
      if (playTimer) { stopPlay(); return; }
      play.setAttribute('aria-pressed', 'true'); play.textContent = '■ 멈춤';
      playTimer = setInterval(() => {
        const last = D.days[D.days.length - 1].date;
        if (S.date >= last) { stopPlay(); return; }
        Object.assign(S, { date: shift(S.date, 1) }); writeHash();
        document.getElementById('pw-date').value = S.date;
        updateDayChrome(); renderKpis(); renderMaps();
      }, 450);
    });
    const site = document.getElementById('pw-site');
    site.replaceChildren(...D.geo.stations.map((s) => new Option(s.id, s.id)));
    site.addEventListener('change', () => setState({ site: site.value }));
    const cs = document.getElementById('pw-corr-site');
    cs.replaceChildren(new Option('측정망 다섯 지점 평균', 'all'), ...D.geo.stations.map((s) => new Option(s.id, s.id)));
    cs.addEventListener('change', () => { S.corrSite = cs.value; renderCorr(); });
    $$('#pw-period button').forEach((b) => b.addEventListener('click', () => { S.period = Number(b.dataset.days); renderTrend(); }));
    document.getElementById('pw-lastyear').addEventListener('change', () => renderTrend());
    $$('.pw-tseg button').forEach((b) => b.addEventListener('click', () => setState({ target: b.dataset.target })));
    document.getElementById('pw-copylink').addEventListener('click', (ev) => {
      const b = ev.currentTarget;
      (navigator.clipboard ? navigator.clipboard.writeText(location.href) : Promise.reject()).then(() => { b.textContent = '복사됨'; }, () => { b.textContent = '주소창을 복사하세요'; })
        .finally(() => setTimeout(() => { b.textContent = '링크 복사'; }, 1500));
    });
    document.getElementById('pw-totop').addEventListener('click', () => window.scrollTo({ top: 0, behavior: 'smooth' }));
    document.getElementById('pw-foot-built').textContent = `자료 생성 ${D.minfo.Temp.built_at} · © OpenStreetMap contributors`;
    const tabs = $$('.pw-tabs [data-tab]');
    tabs.forEach((b, i) => {
      b.addEventListener('click', () => setState({ tab: b.dataset.tab }));
      b.addEventListener('keydown', (ev) => {
        const j = ev.key === 'ArrowRight' ? i + 1 : ev.key === 'ArrowLeft' ? i - 1 : ev.key === 'Home' ? 0 : ev.key === 'End' ? tabs.length - 1 : null;
        if (j === null) return;
        ev.preventDefault();
        const nb = tabs[(j + tabs.length) % tabs.length]; nb.focus(); setState({ tab: nb.dataset.tab });
      });
    });
    document.addEventListener('click', (ev) => {
      const a = ev.target.closest('[data-goto]');
      if (!a) return;
      ev.preventDefault();
      setState({ tab: a.dataset.goto });
      document.querySelector('.pw-bar').scrollIntoView({ block: 'start', behavior: 'smooth' });
    });
    window.addEventListener('hashchange', () => { readHash(); S.date = clampDate(S.date); showTab(false); render(); });
  };
  const updateDayChrome = () => {
    const day = dayRow(), kind = day ? dayKind(day) : null, t = T();
    const sv = document.getElementById('pw-survey');
    sv.value = kind === 'survey' ? S.date : '';
    $$('[data-day]').forEach((e) => { e.hidden = e.dataset.day !== kind; });
    if (kind === 'survey') {
      const lr = D.loso_scores.find((r) => r.target === S.target && r.date === S.date);
      document.getElementById('pw-chip-survey').textContent = day.survey;
      document.getElementById('pw-chip-loso').textContent = lr ? `${fx(num(lr.rmse), t.dec)} ${t.unit}` : '—';
    }
    const miss = day ? num(day[`${t.key}_missing`]) : 0;
    document.getElementById('pw-missing').hidden = !(miss > 0);
    document.getElementById('pw-missing-n').textContent = miss;
    const cells = D.survey_cells ? surveyCells(S.date).length : 0;
    document.getElementById('pw-map-obs').hidden = !cells;
    document.getElementById('pw-obs-none').hidden = !D.survey_cells || cells > 0;
    document.getElementById('pw-loso-fig').hidden = !cells;
  };
  const render = () => {
    const dateEl = document.getElementById('pw-date');
    if (dateEl !== document.activeElement) dateEl.value = S.date;
    document.getElementById('pw-site').value = S.site;
    $$('.pw-tseg button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.target === S.target)));
    const hasField = !!D.survey_cells;
    document.getElementById('pw-obs-fig').hidden = !hasField;
    document.getElementById('pw-maps').classList.toggle('pw-maps-single', !hasField);
    document.getElementById('pw-note-field').hidden = !hasField;
    document.getElementById('pw-foot-full').hidden = !hasField;
    document.getElementById('pw-foot-public').hidden = hasField;
    updateDayChrome();
    renderKpis();
    fillValues();
    PANEL[S.tab]();
  };
  const renderCharts = () => { renderKpis(); PANEL[S.tab](); };

  const fail = (msg) => {
    const e = document.getElementById('pw-error');
    e.textContent = msg; e.hidden = false;
  };
  const rowsOf = (cols) => {
    const keys = Object.keys(cols), n = cols[keys[0]].length, out = new Array(n);
    for (let i = 0; i < n; i++) { const o = {}; for (const k of keys) o[k] = cols[k][i]; out[i] = o; }
    return out;
  };

  const start = async () => {
    const hadDate = new URLSearchParams(location.hash.slice(1)).has('date');
    const bar = document.querySelector('.pw-bar');           // 고정되는 탭 줄 높이 → CSS --barh (KPI 띠가 그 아래에 붙음)
    const setBarH = () => document.documentElement.style.setProperty('--barh', `${bar.offsetHeight}px`);
    setBarH();
    if ('ResizeObserver' in window) new ResizeObserver(setBarH).observe(bar); else window.addEventListener('resize', setBarH);
    readHash();
    showTab(false);
    try {
      const got = await Promise.all(FILES.map((f) => fetch(dataUrl(f)).then((r) => {
        if (!r.ok) throw new Error(`data/${f}.json (${r.status})`);
        return r.json();
      })));
      FILES.forEach((f, i) => { D[f] = got[i]; });
      D.survey_cells = null;
      if (D.model_info.some((m) => m.field_cells === true)) {
        const r = await fetch(dataUrl('survey_cells')).catch(() => null);
        D.survey_cells = r && r.ok ? await r.json() : null;
      }
      const rb = await fetch(dataUrl('basin')).catch(() => null);      // 유역도 자료(없어도 됨)
      D.basin = rb && rb.ok ? await rb.json().catch(() => null) : null;
    } catch (err) {
      fail(location.protocol === 'file:'
        ? '파일을 직접 열면 브라우저가 자료(data/*.json)를 읽지 못한다. 이 폴더에서 python -m http.server 8000 을 실행한 뒤 http://localhost:8000 으로 연다.'
        : `자료를 읽지 못했다: ${err.message}`);
      return;
    }
    const pts = (k) => D.lake_geometry.filter((r) => r.kind === k).map((r) => ({ id: r.id, x: num(r.x), y: num(r.y) }));
    const outline = pts('outline'), xs = outline.map((p) => p.x), ys = outline.map((p) => p.y);
    D.geo = { cells: pts('grid'), outline, stations: pts('station'), ext: [d3.min(xs) - 150, d3.max(xs) + 150, d3.min(ys) - 150, d3.max(ys) + 150] };
    D.days = rowsOf(D.daily);
    D.dayIdx = new Map(D.days.map((d, i) => [d.date, i]));
    D.station = rowsOf(D.station_daily);
    D.stIdx = new Map(D.station.map((r) => [`${r.site}|${r.date}`, r]));
    D.drivers_idx = new Map(D.drivers.date.map((d, i) => [d, i]));
    D.minfo = Object.fromEntries(D.model_info.map((m) => [m.target, m]));
    D.models = { Temp: buildModel(D.model_temp), EC: buildModel(D.model_ec) };
    derive();
    if (!hadDate) S.date = D.latest;
    if (!D.geo.stations.some((s) => s.id === S.site)) S.site = DEFAULT.site;
    S.date = clampDate(S.date);
    setupControls();
    render();
    writeHash();
    let w = document.querySelector('.pw').clientWidth, raf = 0;
    new ResizeObserver(() => {
      const nw = document.querySelector('.pw').clientWidth;
      if (nw === w) return;
      w = nw; cancelAnimationFrame(raf); raf = requestAnimationFrame(renderCharts);
    }).observe(document.querySelector('.pw'));
  };
  start();
})();
