// 发布打包格式的几何解码与下载缓存：map.html 与 diagram.html 共用（格式见 viz/pack.py）
'use strict';
// 发布用的打包格式（viz/pack.py）：几何与线路分段放在各日共用的文件，每日文件只引用全局下标。
//   data.geo     粗糙几何（map_geo_lo.json，lod "lo"）+ 线路分段：首屏用，点少、逐点里程按折线长度比例内插
//   data.geo_hi  精细几何（map_geo.json，lod "hi"）：首屏之后再下载，到了原地替换 G 的各项
// 旧打包（v1）的 map_geo.json 自带全部字段；未打包的文件（本地 data/derived/viz）没有 data.geo，原样使用。
// 每个文件只下载、解码一次。
//   gkn（粗糙几何可选）：{几何下标: [点序号, 里程, ...]} 首末之外的里程节点，节点间按折线长度内插（与精确里程差 ≤ 20 m）；
//     地图页的精细几何块按里程拼进来，两边里程一致才不会在拼接处跳
// GEO_FLOAT：解码出的数组类型。地图页设成 Float32Array 省一半内存（经度 135° 处精度约 1 m），其余页面照旧 Float64Array
const GEO_CACHE = new Map();   // url → promise → { G, geo }
var GEO_FLOAT = Float64Array;
function decodeGeo(geo) {
  const f = geo.pts, n = f.length / 2, X = new Float64Array(n), Y = new Float64Array(n);
  for (let i = 0, x = 0, y = 0; i < n; i++) { x += f[2 * i]; y += f[2 * i + 1]; X[i] = x / 1e5; Y[i] = y / 1e5; }
  const F = GEO_FLOAT, gkn = geo.gkn || null;
  const G = geo.geoms.map((r, gi) => {
    let m = 0;
    for (let a = 1; a < r.length; a += 2) m += Math.abs(r[a]);
    const km = new Float64Array(m), lon = new F(m), lat = new F(m);
    for (let a = 0, j = 0, prev = 0; a < r.length; a += 2) {
      const s = prev + r[a], L = r[a + 1], d = L < 0 ? -1 : 1;
      for (let t = 0; t < Math.abs(L); t++, j++) { const p = s + d * t; lon[j] = X[p]; lat[j] = Y[p]; }
      prev = s + d * (Math.abs(L) - 1);
    }
    if (geo.gkm) { const dk = geo.gkm[gi]; for (let j = 0, k = 0; j < m; j++) { k += dk[j]; km[j] = k / 1e4; } }
    else if (gkn && gkn[gi] && typeof interpKnots === 'function') {   // 粗糙几何 + 里程节点（shared/tile_pack.js）
      const [k0, len] = geo.gk[gi], e = gkn[gi], kj = [0], kv = [k0 / 1e4];
      for (let a = 0; a < e.length; a += 2) { kj.push(e[a]); kv.push(e[a + 1] / 1e4); }
      kj.push(m - 1); kv.push((k0 + len) / 1e4);
      const lo64 = new Float64Array(m), la64 = new Float64Array(m);
      for (let a = 0, j = 0, prev = 0; a < r.length; a += 2) {
        const s = prev + r[a], L = r[a + 1], d = L < 0 ? -1 : 1;
        for (let t = 0; t < Math.abs(L); t++, j++) { const p = s + d * t; lo64[j] = X[p]; la64[j] = Y[p]; }
        prev = s + d * (Math.abs(L) - 1);
      }
      interpKnots(cumLen(lo64, la64), kj, kv, km);
    } else {                                     // 粗糙几何：首末里程准确，中间按折线长度比例
      const [k0, len] = geo.gk[gi], c = Math.cos(lat[0] * Math.PI / 180);
      for (let j = 1; j < m; j++) km[j] = km[j - 1] + Math.hypot((lon[j] - lon[j - 1]) * c, lat[j] - lat[j - 1]);
      const tot = m > 1 ? km[m - 1] : 0;
      for (let j = 0; j < m; j++) km[j] = (k0 + len * (tot > 0 ? km[j] / tot : m > 1 ? j / (m - 1) : 0)) / 1e4;
    }
    return { km: F === Float64Array ? km : F.from(km), lon, lat };
  });
  geo.pts = geo.geoms = geo.gkm = geo.gk = geo.gkn = null;      // 解码后不再需要，释放
  return { G, geo };
}
// 下载进度：给了 grp（分组名）的请求登记到 NET.jobs，边收边累计字节，每收一块调 NET.on()。
// total 取 NET.sizes[url]（map_dates.json 的 bytes：未压缩大小）；没有就用未压缩响应的 Content-Length；都没有为 0（不知道总量）
// netPlan：还没发出、但一定会发的请求先登记（总量一开始就算全，进度条不会因为后发的请求往回跳），真发出时接着用这条记录
const NET = { jobs: new Set(), sizes: {}, plan: new Map(), on: null };
const netPing = () => { if (NET.on) NET.on(); };
function netPlan(url, grp) {
  if (!url || NET.plan.has(url)) return;
  const job = { grp, loaded: 0, total: NET.sizes[url] || 0 };
  NET.plan.set(url, job); NET.jobs.add(job); netPing();
}
async function fetchJson(url, grp = null, opts = undefined) {
  if (!grp || typeof TextDecoder === 'undefined') {
    const r = await fetch(url, opts); if (!r.ok) throw new Error(url + ' ' + r.status); return r.json();
  }
  const job = NET.plan.get(url) || { grp, loaded: 0, total: NET.sizes[url] || 0 };
  NET.plan.delete(url); NET.jobs.add(job); netPing();
  try {
    const r = await fetch(url, opts);
    if (!r.ok) throw new Error(url + ' ' + r.status);
    if (!job.total && !r.headers.get('content-encoding')) job.total = +r.headers.get('content-length') || 0;
    if (!r.body) return await r.json();
    const rd = r.body.getReader(), parts = [];
    for (;;) {
      const { done, value } = await rd.read();
      if (done) break;
      parts.push(value); job.loaded += value.length; netPing();
    }
    const buf = new Uint8Array(job.loaded);
    let o = 0; for (const p of parts) { buf.set(p, o); o += p.length; }
    return JSON.parse(new TextDecoder().decode(buf));
  } finally {
    job.done = true; if (job.total) job.loaded = job.total;
    NET.jobs.delete(job); netPing();
  }
}
function preloadGeo(url, grp = null) {
  if (!url) return null;
  if (!GEO_CACHE.has(url)) {
    const promise = fetchJson(url, grp).then(decodeGeo);
    promise.catch(() => GEO_CACHE.delete(url));   // 失败了下次重拉；也抑制预拉取期间的未捕获告警
    GEO_CACHE.set(url, promise);
  }
  return GEO_CACHE.get(url);
}
