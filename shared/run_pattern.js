// 车次开行规律（timetable.run_pattern → run_patterns.json）：时刻表标题旁的小标签，地图页与运行图页共用。
// 数据：{dates, cut, codes: {车次号: [kind, 标签, 掩码, [说明文字...]]}, pre: {车次号: 改革日前始发时的条目}}
// 掩码按 dates 逐日：1 开、0 不开、? 未知（当天车次列表该前缀抓取失败）、- 该车次号不在此链。
// 平常的“每日”不在数据里，什么都不显示；标签只写规律本身，停开 / 加开等例外写在悬停说明里；
// 全程每日只缺几天的（标签为空串）不出标签，只在面板里写一行灰字说明（rpNote）。
let RP = null, rpPromise = null;
function loadRunPatterns(url, onload) {
  if (!rpPromise) rpPromise = fetch(url || 'run_patterns.json').then(r => r.ok ? r.json() : null).catch(() => null)
    .then(d => { RP = d; if (d && onload) onload(); return d; });
  return rpPromise;
}
// code：车次号（tr.c 的第一段）；od：始发日（改号前后的同一车次号可能是两趟不同的车）
function runPattern(code, od) {
  if (!RP || !code) return null;
  if (RP.cut && od && od < RP.cut && code in RP.pre) return RP.pre[code];   // null：改革前那趟是平常每日车
  return RP.codes[code] || null;
}
function rpTitle(e) {
  const ds = RP.dates, m = e[2], md = d => d.slice(5);
  const wd = d => '日一二三四五六'[new Date(d + 'T00:00:00Z').getUTCDay()];
  const idx = [...m].map((c, i) => [c, i]).filter(([c]) => c !== '-');
  const on = idx.filter(([c]) => c === '1').map(([, i]) => ds[i]);
  const off = idx.filter(([c]) => c === '0').map(([, i]) => ds[i]);
  const unk = idx.filter(([c]) => c === '?').length;
  const a = ds[idx[0][1]], b = ds[idx[idx.length - 1][1]];
  const lines = [`开行规律：${e[1] || '每日'}`, ...e[3], `据 ${md(a)}～${md(b)} 各日 12306 车次列表：${idx.length - unk} 天里开 ${on.length} 天${unk ? `，${unk} 天未知` : ''}`];
  if (off.length && on.length > off.length) lines.push('不开：' + off.map(d => `${md(d)}(${wd(d)})`).join(' '));
  else if (off.length) lines.push('开行：' + on.map(d => `${md(d)}(${wd(d)})`).join(' '));
  lines.push('按已抓到的日期归纳，日后可能变化');
  return lines.join('\n').replace(/"/g, '&quot;');
}
// 标题旁的标签（有规律可标时）
function rpTag(code, od) {
  const e = runPattern(code, od);
  if (!e || !e[1]) return '';
  return `<span class="tag rp rp-${e[0]}" title="${rpTitle(e)}">${e[1]}</span>`;
}
// 全程每日、只缺几天的：一行灰字（悬停看明细）
function rpNote(code, od) {
  const e = runPattern(code, od);
  if (!e || e[1] || !e[3].length) return '';
  return `<div class="note rp-note" title="${rpTitle(e)}">每日开行，${e[3].join('；')}</div>`;
}
