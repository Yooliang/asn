// 冒煙探測「手機帳號卡檢查」（probe.mcards）。test/smoke/probes/ 底下的檔案由 smoke-registry.mjs 自動收集（#1540）
import { OK_END_JS, SLEEP_JS } from '../smoke-probe-js.mjs'

export const mcardsProbeSource = ({ open }) => `(async () => {
  ${SLEEP_JS}
  const open = ${JSON.stringify(open)};
  let btn = null;
  for (let i = 0; i < 60 && !btn; i++) { btn = [...document.querySelectorAll('.m-row-btn')].find(b => b.textContent.includes(open)) || null; if (!btn) await sleep(100) }
  if (!btn) return { ok: false, why: '找不到「' + open + '」' };
  btn.click();
  let cards = [];
  for (let i = 0; i < 60 && cards.length < 2; i++) { cards = [...document.querySelectorAll('.m-dv-my .asn-acct')].filter(c => c.offsetParent !== null); if (cards.length < 2) await sleep(100) }
  if (cards.length < 2) return { ok: false, why: '帳號卡少於 2 張：' + cards.length };
  await sleep(300);
  const seg = [...document.querySelectorAll('.m-dv-seg')].find(e => e.offsetParent !== null);
  if (!seg || seg.getBoundingClientRect().height < 44) return { ok: false, why: '「設備｜帳號」切換列被壓扁或不見：高 ' + (seg ? Math.round(seg.getBoundingClientRect().height) : '無') };
  const rect = (c, sel) => { const e = c.querySelector(sel); return e ? e.getBoundingClientRect() : null };
  // #2698：左右分欄的卡片——標頭（信箱、方案）→ 橫貫整張卡的分隔線 → 左欄額度圓環（約 104 寬、圓環 68）、右欄設備列
  for (const c of cards) {
    const k = c.getBoundingClientRect(), mail = rect(c, '.asn-acct-mail'), head = rect(c, '.asn-acct-head'), quota = rect(c, '.asn-acct-quota'), ring = rect(c, '.asn-ring'), devs = rect(c, '.asn-acct-devs');
    const name = (c.closest('[data-vendor]')?.dataset.vendor ?? '') + ' ' + (c.querySelector('.asn-acct-mail')?.textContent.trim() ?? '');
    if (!mail || !head || !quota || !ring) return { ok: false, why: name + ' 不是左右分欄的卡片（少了標頭、額度區或圓環）' };
    if (quota.top < head.bottom - 1) return { ok: false, why: name + ' 額度區跑到標頭上面' };
    if (Math.abs(head.width - (k.width - 2)) > 2) return { ok: false, why: name + ' 的分隔線沒有橫貫整張卡：標頭寬 ' + Math.round(head.width) + '、卡寬 ' + Math.round(k.width) };
    if (parseFloat(getComputedStyle(c.querySelector('.asn-acct-head')).borderBottomWidth) < 1) return { ok: false, why: name + ' 標頭下方沒有分隔線' };
    if (Math.abs(quota.width - 104) > 2) return { ok: false, why: name + ' 左欄寬 ' + Math.round(quota.width) + '，手機應約 104' };
    if (Math.abs(ring.width - 68) > 1 || Math.abs(ring.height - 68) > 1) return { ok: false, why: name + ' 圓環 ' + Math.round(ring.width) + '×' + Math.round(ring.height) + '，手機應為 68' };
    if (devs && devs.left < quota.right - 1) return { ok: false, why: name + ' 設備列跑到左欄裡' };
    const planText = c.querySelector('.asn-acct-plan')?.textContent.trim() ?? '';
    if (!planText || /_/.test(planText)) return { ok: false, why: name + ' 的方案寫成「' + planText + '」' };
    if (getComputedStyle(c.querySelector('.asn-acct-quota')).fontStyle === 'italic') return { ok: false, why: name + ' 的額度是斜體' };
    if (!c.querySelector('.asn-ring').getAttribute('aria-label')) return { ok: false, why: name + ' 的圓環沒有文字替代' };
  }
  const claude = cards.find(c => c.closest('[data-vendor="claude"]'));
  if (!claude) return { ok: false, why: '沒有 Claude 帳號卡' };
  if (claude.querySelector('.asn-acct-plan')?.textContent.trim() !== 'Max') return { ok: false, why: 'claude_max 沒寫成 Max' };
  if (!claude.querySelector('.asn-ring.lv-ok, .asn-ring.lv-mid, .asn-ring.lv-low')) return { ok: false, why: 'Claude 沒有額度圓環' };
  const five = claude.querySelector('.asn-acct-five');
  if (!five) return { ok: false, why: 'Claude 兩種額度，圓環下方卻沒有 5 小時橫條' };
  if (!(five.querySelector('.asn-acct-qreset')?.textContent.trim() ?? '').endsWith('重置')) return { ok: false, why: 'Claude 5 小時橫條沒有重置時間' };
  const share = five.querySelector('.asn-acct-five-track').getBoundingClientRect().width / five.getBoundingClientRect().width;
  if (Math.abs(share - 0.8) > 0.02) return { ok: false, why: '5 小時橫條不是格寬的 80%：' + share.toFixed(3) };
  if (cards.some(c => c.textContent.includes('較舊'))) return { ok: false, why: '舊資料不該寫「較舊」標籤（#2111）' };
  if (!cards.some(c => c.querySelector('.asn-acct-quota.is-stale'))) return { ok: false, why: '舊資料那張額度區沒有淡色 class' };
  if (document.querySelector('.m-fourth .m-dv-back')) return { ok: false, why: '頁內還有第二個返回' };
  const foot = document.querySelector('.m-fourth .m-dv-foot');
  if (!foot) return { ok: false, why: '最下面沒有說明' };
  const last = [...foot.parentElement.children].filter(e => e.offsetParent !== null).at(-1);
  if (last !== foot) return { ok: false, why: '說明不在最下面' };
  if (Array.from(foot.textContent.trim()).length > 20) return { ok: false, why: '說明超過 20 字' };
  ${OK_END_JS}`

export default {
  key: 'mcards',
  kind: '手機帳號卡檢查',
  source: probe => mcardsProbeSource(probe),
}
