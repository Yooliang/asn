// 冒煙探測「手機不能切到本機檢查」（probe.mnoself）。test/smoke/probes/ 底下的檔案由 smoke-registry.mjs 自動收集（#1540）
import { DV_ROWS_JS, M_BACK_BTN_JS, OK_END_JS, SLEEP_JS, VIS_OFFSET_JS, deviceBtnJs } from '../smoke-probe-js.mjs'

export const mnoselfProbeSource = () => `(async () => {
  ${SLEEP_JS}
  ${VIS_OFFSET_JS}
  ${deviceBtnJs()}
  btn.click(); await sleep(500);
  ${DV_ROWS_JS}
  const n = rows().length;
  if (n < 3) return { ok: false, why: '設備列少於 3 列：' + n };
  let sawSelf = false;
  for (let i = 0; i < n; i++) {
    const row = rows()[i];
    const name = row?.textContent ?? '';
    [...(row?.querySelectorAll('button') ?? [])].find(b => b.textContent.trim() === '詳情')?.click(); await sleep(500);   // 列上的「詳情」（#1860：詳情裡沒有帳號分頁了）
    if (name.includes('運作中')) {   // 本機那一列只寫「運作中」
      sawSelf = true;
      if ([...document.querySelectorAll('.m-dv-sw')].some(vis)) return { ok: false, why: '「這支手機」的細部頁出現切換鈕' };
    }
    ${M_BACK_BTN_JS}
    if (back) { back.click(); await sleep(400) }
  }
  if (!sawSelf) return { ok: false, why: '設備列表沒有「這支手機」' };
  let seg = null;
  for (let i = 0; i < 60 && !seg; i++) { seg = document.querySelector('.m-dv-segbtn[data-tab="accounts"]'); if (!seg) await sleep(100) }
  if (!seg) return { ok: false, why: '找不到「帳號」分頁鈕' };
  seg.click(); await sleep(600);
  // #2698：設備列在共用帳號卡元件裡（.asn-acct-devrow），「切換」鈕就是能按的 .dv-devbtn
  const devs = [...document.querySelectorAll('.m-dv-my .asn-acct-devrow')].filter(vis);
  const names = devs.map(b => b.textContent.trim()).join('、') || '（沒有按鈕）';
  const btnOf = r => r.querySelector('.dv-devbtn');
  const canSwitch = r => { const b = btnOf(r); return !!b && b.textContent.trim() === '切換' && !b.disabled };
  if (devs.some(b => (b.textContent.includes('這支手機') || b.textContent.includes('測試機')) && canSwitch(b))) return { ok: false, why: '帳號頁可以把帳號切到這支手機：' + names };
  if (!devs.some(b => b.textContent.includes('辦公室') && canSwitch(b))) return { ok: false, why: '別台電腦的切換鈕不見了：' + names };
  ${OK_END_JS}`

export default {
  key: 'mnoself',
  kind: '手機不能切到本機檢查',
  source: probe => mnoselfProbeSource(probe),
}
