// 发布打包的每日文件（map_data_<日期>.json 整天、_pv.json 首屏预览）紧凑编码还原：所有读每日文件的页面共用（格式见 viz/pack.py encode_day）
//   停站表 / 途中点的站名：整数是本文件 stations 的下标，字符串是原站名（不在车站表里的会让站等）
//   停站表的到 / 发（enc 4）：每趟车内按 到、发 顺序跳过 null 逐个累加（enc 3 是绝对时刻）
//   区间记录 [几何, 里程, 曲线差, (途中点)] → [几何, 发, 到, 里程, 曲线, (途中点)]：发 / 到取停站表 s[i] 的发、s[i+1] 的到，
//     曲线下标 = 上一区间下标 + 1 + 差；长度 5/6 的是原格式（只更新上一区间下标）
//   途中点 [比例, 时刻, 站] → [比例, 时刻, 时刻, 站, "通过校准", ""]
//   运行曲线（"penc": SC）：补回首尾 [0,0] / [SC,SC]，中间点逐对累加
// 未编码的文件（本地 data/derived/viz、旧打包）原样返回。原地改写并返回同一对象。
'use strict';
function unpackDay(d) {
  if (!d || (d.enc !== 3 && d.enc !== 4)) return d;
  const dt = d.enc === 4;
  const sc = d.penc;
  if (sc) d.profiles = d.profiles.map(e => {
    const p = new Array(e.length + 4);
    p[0] = p[1] = 0;
    for (let j = 0, t = 0, x = 0; j < e.length; j += 2) { t += e[j]; x += e[j + 1]; p[j + 2] = t; p[j + 3] = x; }
    p[e.length + 2] = p[e.length + 3] = sc;
    return p;
  });
  const ST = d.stations || [], N = v => typeof v === 'number' ? ST[v][0] : v;
  const W = ws => ws.map(w => w.length === 3 ? [w[0], w[1], w[1], N(w[2]), '通过校准', ''] : (w[3] = N(w[3]), w));
  let prev = -1;
  for (const tr of d.trains) {
    const s = tr.s, L = tr.l;
    let pt = 0;
    for (const x of s) {
      x[0] = N(x[0]);
      if (dt) for (let k = 1; k < 3; k++) if (x[k] != null) x[k] = pt += x[k];
    }
    for (let i = 0; i < L.length; i++) {
      const lg = L[i];
      if (!lg) continue;
      let r;
      if (lg.length <= 4) {
        r = [lg[0], s[i][2], s[i + 1][1], lg[1], prev + 1 + lg[2]];
        if (lg.length > 3) r.push(W(lg[3]));
      } else {
        r = lg;
        if (lg.length > 5) r[5] = W(lg[5]);
      }
      prev = r[4];
      L[i] = r;
    }
  }
  delete d.enc; delete d.penc;
  return d;
}
