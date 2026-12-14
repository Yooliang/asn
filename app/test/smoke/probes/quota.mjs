// 冒煙探測「額度畫面檢查」（probe.quota）。test/smoke/probes/ 底下的檔案由 smoke-registry.mjs 自動收集（#1540）
import { SLEEP_JS, openSettingRowJs } from '../smoke-probe-js.mjs'

// #2698：額度畫面改成「左欄圓環（長週期）＋圓環下方的 5 小時橫條」。fiveShare＝橫條占那一格寬度的比例（規格 80%、置中，標題與重置時間那幾行仍滿寬）
export const quotaProbeSource = ({ quota, open = '', want, absent = {}, fiveShare = 0 }) => `(async () => {
  const sel = ${JSON.stringify(quota)}, open = ${JSON.stringify(open)}, want = ${JSON.stringify(want)}, absent = ${JSON.stringify(absent)};
  ${SLEEP_JS}
  ${openSettingRowJs('btn')}
  let why = '';
  for (let i = 0; i < 60; i++) {
    const box = document.querySelector(sel);
    why = box ? '' : '找不到「我的帳號」區';
    if (box) for (const [v, parts] of Object.entries(want)) {
      const el = box.querySelector('[data-vendor="' + v + '"]');
      const text = el ? el.textContent.replace(/\\s+/g, ' ') : '';
      let at = 0;
      for (const p of parts) { const k = text.indexOf(p, at); if (k < 0) { why = (el ? v + ' 少了「' + p + '」：' + text : '沒有 ' + v + ' 這一組'); break } at = k + p.length }
      if (!why) for (const p of absent[v] ?? []) if (text.includes(p)) { why = v + ' 不該出現「' + p + '」：' + text; break }
      if (why) break;
    }
    if (!why && ${JSON.stringify(fiveShare)}) {
      const rect = e => e.getBoundingClientRect();
      const cells = [...box.querySelectorAll('.asn-acct-five')].filter(e => e.offsetParent !== null);
      if (!cells.length) why = '沒有 5 小時橫條';
      for (const c of cells) {
        const t = rect(c.querySelector('.asn-acct-five-track')), cell = rect(c), top = rect(c.querySelector('.asn-acct-five-top'));
        const share = t.width / cell.width, off = Math.abs((t.left - cell.left) - (cell.right - t.right));
        if (Math.abs(share - ${JSON.stringify(fiveShare)}) > 0.02) { why = '5 小時橫條不是格寬的 ' + ${JSON.stringify(fiveShare)} + '：' + share.toFixed(3); break }
        if (off > 1.5) { why = '5 小時橫條沒有置中：左右差 ' + off.toFixed(1) + 'px'; break }
        if (Math.abs(top.width - cell.width) > 1) { why = '「5 小時」那一行不是滿寬：' + Math.round(top.width) + '／' + Math.round(cell.width); break }
      }
    }
    if (!why) return { ok: true, why: '' };
    await sleep(100);
  }
  return { ok: false, why };
})()`

export default {
  key: 'quota',
  kind: '額度畫面檢查',
  source: probe => quotaProbeSource(probe),
}
