// map.html · 地理分块与三档精度（打包见 viz/tiles.py，设计见 docs/前端服务/18-地理分块打包.md）
// 经典脚本（非 module），与其它 map/*.js 共享全局作用域，加载顺序见 map.html
//   档 0（常驻）：粗糙几何 map_geo_lo.json + 骨架 map_skel_<日>.json（粗糙运行曲线、没有通过校准点）
//   档 1（z ≥ t1.minz，4° 块）：精细几何坐标 + 里程节点（tiles/g1）、完整运行曲线切片（每日 1_<块>.json）、精细路网（tiles/r）
//   档 2（z ≥ t2.minz，2° 块）：逐点精确里程（tiles/g2）、通过校准点（每日 2_<块>.json）
// 块到了就拼进 G[g]（shared/tile_pack.js mergeGeom，接口仍是 {km, lon, lat}）、D.profiles[p]（mergeProf）、区间途中点 leg[5]；
// 视野外的块按最近使用留 KEEP_EXTRA 个，多了就撤掉（G[g] / 曲线按剩下的块重拼，途中点摘掉）。
// 清单没有 tiles（本地未打包数据）时什么都不做，页面照旧下载整份精细几何（core.js upgradeGeo）。
'use strict';
GEO_FLOAT = Float32Array;            // 地图页几何用 Float32 存（shared/geo_pack.js）
const KEEP_EXTRA = 48;
const TILE = {
  m: null,                           // DATES.tiles
  recs: new Map(),                   // 块 id → {id, kind, key, day, st: 'loading' | 'ok' | 'err', last, ...}
  GLO: [],                           // g → 第一次拼接前的 G[g]（粗糙几何）
  GSEG: new Map(), GEX: new Map(),   // g → Map(块 id → 档 1 片 / 档 2 片)
  PLO: null, PSL: new Map(),         // 当前骨架的粗糙曲线；p → Map(块 id → 切片)
  day: null,                         // 当前骨架 {date, base, D}
  dirtyG: new Set(), dirtyP: new Set(), railsDirty: false, flushT: 0, axesT: 0, updT: 0,
  railsKey: '', railsArr: null,
};
const tilesOn = () => !!(DATES && DATES.tiles && DATES.tiles.g1);
function viewKeys(deg, have) {
  const b = map.getBounds().pad(0.15);
  const x0 = Math.floor(b.getWest() / deg), x1 = Math.floor(b.getEast() / deg);
  const y0 = Math.floor(b.getSouth() / deg), y1 = Math.floor(b.getNorth() / deg);
  const out = [];
  if ((x1 - x0 + 1) * (y1 - y0 + 1) > 400) return out;
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) { const k = `${x}_${y}`; if (have[k] !== undefined) out.push(k); }
  return out;
}
const recId = (kind, k, day) => kind[0] === 'd' ? `${kind}:${k}@${day}` : `${kind}:${k}`;
function recUrl(r) {
  const m = DATES.tiles;
  if (r.kind === 'g1' || r.kind === 'g2') return `tiles/${r.kind}/${r.key}.${m[r.kind][r.key]}.json`;
  if (r.kind === 'r') return `tiles/r/${r.key}.${m.rails[r.key]}.json`;
  return `${TILE.day.base}${r.kind[1]}_${r.key}.json`;
}
function tilesWanted() {
  const z = map.getZoom(), m = DATES.tiles, out = [];
  if (z >= m.t1.minz) for (const k of viewKeys(m.t1.deg, m.g1)) { out.push(['g1', k]); if (TILE.day) out.push(['d1', k]); }
  if (z >= m.t2.minz) for (const k of viewKeys(m.t2.deg, m.g2)) { out.push(['g2', k]); if (TILE.day) out.push(['d2', k]); }
  if (m.rails && z >= m.rails_minz) for (const k of viewKeys(m.t1.deg, m.rails)) out.push(['r', k]);
  return out;
}
function tilesUpdate() {
  TILE.updT = 0;
  if (!tilesOn() || !G || !G.length) return;
  const now = performance.now(), want = new Set(), day = TILE.day && TILE.day.date;
  for (const [kind, k] of tilesWanted()) {
    const id = recId(kind, k, day);
    want.add(id);
    let r = TILE.recs.get(id);
    if (!r) { r = { id, kind, key: k, day, st: 'loading' }; TILE.recs.set(id, r); loadRec(r); }
    r.last = now;
  }
  const extra = [...TILE.recs.values()].filter(r => !want.has(r.id) && r.st !== 'loading').sort((a, b) => a.last - b.last);
  for (let i = 0; i < extra.length - KEEP_EXTRA; i++) unloadRec(extra[i]);
  if (TILE.dirtyG.size || TILE.dirtyP.size || TILE.railsDirty) scheduleFlush();
}
const tilesKick = () => { if (!TILE.updT) TILE.updT = setTimeout(tilesUpdate, 120); };
map.on('moveend zoomend', tilesKick);
function loadRec(r) {
  fetchJson(recUrl(r)).then(j => {
    if (TILE.recs.get(r.id) !== r) return;          // 期间被撤掉或换了日期
    applyRec(r, j); r.st = 'ok'; scheduleFlush();
  }).catch(() => { if (TILE.recs.get(r.id) === r) r.st = 'err'; });
}
const mapOf = (M, k) => M.get(k) || (M.set(k, new Map()), M.get(k));
function applyRec(r, j) {
  if (r.kind === 'g1' || r.kind === 'g2') {
    const M = r.kind === 'g1' ? TILE.GSEG : TILE.GEX;
    r.gs = [];
    for (const s of (r.kind === 'g1' ? decodeG1(j) : decodeG2(j))) {
      if (s.g >= G.length) continue;
      mapOf(M, s.g).set(r.id, s); r.gs.push(s.g); TILE.dirtyG.add(s.g);
    }
  } else if (r.kind === 'd1') {
    r.ps = [];
    if (!TILE.day || r.day !== TILE.day.date) return;
    for (const { p, a } of decodeProfTile(j)) {
      if (!TILE.PLO || TILE.PLO[p] === undefined) continue;
      mapOf(TILE.PSL, p).set(r.id, a); r.ps.push(p); TILE.dirtyP.add(p);
    }
  } else if (r.kind === 'd2') {
    r.added = [];
    if (!TILE.day || r.day !== TILE.day.date || D !== TILE.day.D) return;
    const ST = D.stations || [], N = v => typeof v === 'number' ? ST[v][0] : v, w = j.w, legs = new Set();
    for (let q = 0; q + 4 < w.length; q += 5) {
      const tr = D.trains[w[q]], leg = tr && tr.l[w[q + 1]];
      if (!leg) continue;
      const ww = [w[q + 2], w[q + 3], w[q + 3], N(w[q + 4]), '通过校准', ''];
      ww.t = 1;                                     // 块里插回来的（computeLiveMetrics 不重复计数）
      (leg[5] || (leg[5] = [])).push(ww); r.added.push([leg, ww]); legs.add(leg);
    }
    for (const leg of legs) leg[5].sort((a, b) => a[0] - b[0]);
  } else if (r.kind === 'r') {
    r.lines = parseRails({ enc: 'd4', lines: j.lines }).rails;
    TILE.railsDirty = true;
  }
}
function unloadRec(r) {
  TILE.recs.delete(r.id);
  if (r.st !== 'ok') return;
  if (r.kind === 'g1' || r.kind === 'g2') {
    const M = r.kind === 'g1' ? TILE.GSEG : TILE.GEX;
    for (const g of r.gs) { const m = M.get(g); if (m) { m.delete(r.id); if (!m.size) M.delete(g); } TILE.dirtyG.add(g); }
  } else if (r.kind === 'd1') {
    if (!TILE.day || r.day !== TILE.day.date) return;
    for (const p of r.ps) { const m = TILE.PSL.get(p); if (m) { m.delete(r.id); if (!m.size) TILE.PSL.delete(p); } TILE.dirtyP.add(p); }
  } else if (r.kind === 'd2') {
    for (const [leg, ww] of r.added) {
      const ws = leg[5]; if (!ws) continue;
      const i = ws.indexOf(ww); if (i >= 0) ws.splice(i, 1);
      if (!ws.length) leg.length = 5;
    }
  } else if (r.kind === 'r') TILE.railsDirty = true;
}
function scheduleFlush() { if (!TILE.flushT) TILE.flushT = setTimeout(tilesFlush, 60); }
function tilesFlush() {
  TILE.flushT = 0;
  const geomChanged = TILE.dirtyG.size > 0;
  for (const g of TILE.dirtyG) {
    const base = TILE.GLO[g] || (TILE.GLO[g] = G[g]);
    const segs = TILE.GSEG.get(g), ex = TILE.GEX.get(g);
    G[g] = segs && segs.size ? mergeGeom(base, [...segs.values()], ex ? [...ex.values()] : []) : base;
  }
  TILE.dirtyG.clear();
  if (TILE.day && D === TILE.day.D) for (const p of TILE.dirtyP) {
    const sl = TILE.PSL.get(p);
    D.profiles[p] = sl && sl.size ? mergeProf(TILE.PLO[p], [...sl.values()]) : TILE.PLO[p];
  }
  TILE.dirtyP.clear();
  if (geomChanged) {
    hlCache.clear();
    clearTimeout(TILE.axesT);                       // 车站位置 / 轴向按几何重算（攒一攒再算）
    TILE.axesT = setTimeout(() => { if (STBY) { stationAxes(STBY); draw(); } }, 400);
  }
  if (TILE.railsDirty) { TILE.railsDirty = false; TILE.railsKey = ''; if (railLayer.c) railLayer.redraw(); }
  draw();
}
// 换了数据（预览 → 骨架、切日期）：旧日期的每日块作废（新数据的曲线、途中点都是新对象，不用撤）；骨架的粗糙曲线转 Uint16Array 记下
function tilesOnData() {
  if (!tilesOn()) return;
  for (const r of [...TILE.recs.values()]) if (r.kind[0] === 'd') TILE.recs.delete(r.id);
  TILE.PSL.clear(); TILE.dirtyP.clear();
  const e = curDate && dateEntry(curDate);
  if (D && D.skel && e && e.tiles) {
    D.profiles = (D.profiles || []).map(p => p instanceof Uint16Array ? p : Uint16Array.from(p));
    TILE.PLO = D.profiles.slice();
    TILE.day = { date: curDate, base: e.tiles, D };
  } else { TILE.day = null; TILE.PLO = null; }
  tilesKick();
}
// 精细路网：视野内的块都到了才换（否则画粗糙版），拼好的数组按块组合缓存
function railsTiled(z) {
  if (!tilesOn() || !DATES.tiles.rails || z < DATES.tiles.rails_minz) return null;
  const keys = viewKeys(DATES.tiles.t1.deg, DATES.tiles.rails), ks = keys.join(',');
  if (ks === TILE.railsKey && TILE.railsArr) return TILE.railsArr;
  const parts = [];
  for (const k of keys) { const r = TILE.recs.get('r:' + k); if (!r || r.st !== 'ok') return null; parts.push(r.lines); }
  TILE.railsKey = ks; TILE.railsArr = [].concat(...parts);
  return TILE.railsArr;
}
// 调试 / 状态：已加载的块数与拼接情况
function tilesStat() {
  const by = {};
  for (const r of TILE.recs.values()) by[r.kind + ':' + r.st] = (by[r.kind + ':' + r.st] || 0) + 1;
  return { recs: by, geomsHi: TILE.GSEG.size, geomsExact: TILE.GEX.size, profsHi: TILE.PSL.size };
}
