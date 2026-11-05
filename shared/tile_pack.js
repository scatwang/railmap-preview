// 地理分块（viz/tiles.py，设计见 docs/前端服务/18-地理分块打包.md）的解码与拼接：纯函数，不碰页面状态（node 里可直接测）
//   精细几何片段（档 1 坐标 + 里程节点，档 2 逐点精确里程）按里程替换粗糙几何的对应部分 → 仍是 {km, lon, lat} 一条完整折线
//   运行曲线切片按 (t, s) 次序替换粗糙曲线里同一段的点（两者都是原曲线上的点，拼完与原曲线逐点相同）
'use strict';
// 折线累计长度（度，经度乘首点纬度余弦）；与 tiles.py cumlen 相同
function cumLen(lon, lat) {
  const n = lon.length, L = new Float64Array(n);
  if (!n) return L;
  const c = Math.cos(lat[0] * Math.PI / 180);
  for (let j = 1; j < n; j++) L[j] = L[j - 1] + Math.hypot((lon[j] - lon[j - 1]) * c, lat[j] - lat[j - 1]);
  return L;
}
// 节点 kj（升序点序号，含首末）处取 kv，其余点按 L 在相邻节点间线性内插（长度为 0 按序号）；与 tiles.py interp_knots 相同
function interpKnots(L, kj, kv, out) {
  if (kj.length === 1) { out.fill(kv[0]); return out; }
  for (let q = 0; q + 1 < kj.length; q++) {
    const a = kj[q], b = kj[q + 1], va = kv[q], vb = kv[q + 1], dl = L[b] - L[a];
    for (let j = a; j <= b; j++) out[j] = dl > 0 ? va + (vb - va) * (L[j] - L[a]) / dl : va + (vb - va) * (j - a) / (b - a);
  }
  return out;
}
function unruns(r, from = 0) {          // [起点差, 带方向点数, ...] → 下标数组（同 pack._unruns）
  const idx = [];
  for (let a = from, prev = 0; a < r.length; a += 2) {
    const s = prev + r[a], L = r[a + 1], d = L < 0 ? -1 : 1;
    for (let t = 0; t < Math.abs(L); t++) idx.push(s + d * t);
    prev = idx[idx.length - 1];
  }
  return idx;
}
// 档 1 几何块 → [{g, i0, lon, lat, km}]（Float32Array；km 为节点内插，与精确值差 ≤ 20 m，片的头两点、末两点精确）
function decodeG1(tile) {
  const f = tile.pts, n = f.length / 2, X = new Float64Array(n), Y = new Float64Array(n);
  for (let i = 0, x = 0, y = 0; i < n; i++) { x += f[2 * i]; y += f[2 * i + 1]; X[i] = x / 1e5; Y[i] = y / 1e5; }
  return tile.p.map((rec, q) => {
    const li = unruns(rec, 2), m = li.length;
    const lo64 = new Float64Array(m), la64 = new Float64Array(m);
    for (let j = 0; j < m; j++) { lo64[j] = X[li[j]]; la64[j] = Y[li[j]]; }
    const kn = tile.k[q], kj = [], kv = [];
    for (let a = 0, j = 0, k = 0; a < kn.length; a += 2) { j += kn[a]; k += kn[a + 1]; kj.push(j); kv.push(k / 1e4); }
    const km = interpKnots(cumLen(lo64, la64), kj, kv, new Float64Array(m));
    return { g: rec[0], i0: rec[1], lon: Float32Array.from(lo64), lat: Float32Array.from(la64), km: Float32Array.from(km) };
  });
}
// 档 2 几何块 → [{g, i0, km}]（逐点精确里程）
function decodeG2(tile) {
  return tile.e.map(rec => {
    const km = new Float32Array(rec.length - 2);
    for (let j = 2, k = 0; j < rec.length; j++) { k += rec[j]; km[j - 2] = k / 1e4; }
    return { g: rec[0], i0: rec[1], km };
  });
}
// 档 1 曲线块 → [{p, a: Uint16Array [t, s, t, s, ...]}]
function decodeProfTile(tile) {
  return tile.p.map(rec => {
    const n = (rec.length - 2) / 2, a = new Uint16Array(2 * n);
    let t = rec[2], s = rec[3]; a[0] = t; a[1] = s;
    for (let j = 1; j < n; j++) { t += rec[2 + 2 * j]; s += rec[3 + 2 * j]; a[2 * j] = t; a[2 * j + 1] = s; }
    return { p: rec[0], a };
  });
}
// 曲线拼接：去掉 a 里 (t, s) 落在切片首末点之间（含端点）的点，插入切片；与 tiles.py splice_prof 相同
function spliceProf(a, sl) {
  const ft = sl[0], fs = sl[1], lt = sl[sl.length - 2], ls = sl[sl.length - 1];
  const lt_ = (t, s, T, S) => t < T || (t === T && s < S);
  const n = a.length / 2, out = [];
  let j = 0;
  for (; j < n && lt_(a[2 * j], a[2 * j + 1], ft, fs); j++) out.push(a[2 * j], a[2 * j + 1]);
  for (let q = 0; q < sl.length; q++) out.push(sl[q]);
  for (; j < n && !lt_(lt, ls, a[2 * j], a[2 * j + 1]); j++);
  for (; j < n; j++) out.push(a[2 * j], a[2 * j + 1]);
  return Uint16Array.from(out);
}
// 粗糙曲线 base + 若干切片 → 拼好的曲线
function mergeProf(base, slices) {
  let a = base;
  for (const s of [...slices].sort((x, y) => x[0] - y[0] || x[1] - y[1])) a = spliceProf(a, s);
  return a;
}
// 精细几何拼接：base 粗糙几何 {km, lon, lat}，segs 档 1 片 [{i0, lon, lat, km}]，exs 档 2 片 [{i0, km}]
// → 档 1 片按点序号合并成若干连续段（档 2 覆盖处换成精确里程），每段替换 base 里里程落在段首末之间的点
function mergeGeom(base, segs, exs) {
  const ranges = [];
  for (const s of [...segs].sort((a, b) => a.i0 - b.i0)) {
    let r = ranges[ranges.length - 1];
    if (!r || s.i0 > r.i1 + 1) { r = { i0: s.i0, i1: s.i0 - 1, lon: [], lat: [], km: [] }; ranges.push(r); }
    for (let j = 0; j < s.lon.length; j++) {
      const i = s.i0 + j;
      if (i <= r.i1) continue;
      r.lon.push(s.lon[j]); r.lat.push(s.lat[j]); r.km.push(s.km[j]); r.i1 = i;
    }
  }
  for (const e of exs || []) for (const r of ranges) {
    const a = Math.max(r.i0, e.i0), b = Math.min(r.i1, e.i0 + e.km.length - 1);
    for (let i = a; i <= b; i++) r.km[i - r.i0] = e.km[i - e.i0];
  }
  const K = base.km, km = [], lon = [], lat = [];
  let last = -Infinity, bi = 0;
  const push = (k, x, y) => { if (k < last) return; km.push(k); lon.push(x); lat.push(y); last = k; };
  for (const r of ranges) {
    const k0 = r.km[0], k1 = r.km[r.km.length - 1];
    for (; bi < K.length && K[bi] < k0 - 1e-6; bi++) push(K[bi], base.lon[bi], base.lat[bi]);
    for (let j = 0; j < r.km.length; j++) push(r.km[j], r.lon[j], r.lat[j]);
    for (; bi < K.length && K[bi] <= k1 + 1e-6; bi++);
  }
  for (; bi < K.length; bi++) push(K[bi], base.lon[bi], base.lat[bi]);
  return { km: Float32Array.from(km), lon: Float32Array.from(lon), lat: Float32Array.from(lat), ele: null };
}
if (typeof module !== 'undefined') module.exports = { cumLen, interpKnots, unruns, decodeG1, decodeG2, decodeProfTile, spliceProf, mergeProf, mergeGeom };
