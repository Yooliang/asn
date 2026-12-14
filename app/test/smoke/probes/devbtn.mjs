// 冒煙探測「帳號設備按鈕檢查」（probe.devbtn）。test/smoke/probes/ 底下的檔案由 smoke-registry.mjs 自動收集（#1540）
import { BG_RGB_JS, OK_END_JS, SLEEP_JS, VIS_OFFSET_JS, openSettingRowJs } from '../smoke-probe-js.mjs'

export const devbtnProbeSource = ({ devbtn, open = '' }) => `(async () => {
  ${SLEEP_JS}
  ${VIS_OFFSET_JS}
  const mobile = ${JSON.stringify(devbtn)} === 'mobile', open = ${JSON.stringify(open)};
  ${openSettingRowJs()}
  // #2698：電腦與手機是同一個帳號卡元件，設備列與鈕的標記一樣，只有外層容器不同
  const sel = (mobile ? '.m-dv-my' : '.dv-my') + ' .asn-acct-devrow .dv-devbtn';
  let btns = [];
  for (let i = 0; i < 60; i++) { btns = [...document.querySelectorAll(sel)].filter(vis); if (btns.some(b => (b.classList.contains('current') || b.classList.contains('st-current')))) break; await sleep(100) }
  const on = btns.filter(b => (b.classList.contains('current') || b.classList.contains('st-current')));
  const WORDS = ['使用中', '切換', '切換中…', '不能切換', '離線中'];
  for (const b of btns) { const t = b.textContent.trim(); if (!WORDS.includes(t)) return { ok: false, why: '設備鈕上的字「' + t + '」不在固定的五種裡' } }
  // #2111 ②：同一張卡裡所有鈕同尺寸（電腦 92×28、手機 100×40）、同一欄靠右（右緣一致、貼近卡片右邊）
  const W = mobile ? 100 : 92, H = mobile ? 40 : 28;
  for (const c of [...document.querySelectorAll((mobile ? '.m-dv-my' : '.dv-my') + ' .asn-acct')].filter(vis)) {
    const cbtns = [...c.querySelectorAll('.dv-devbtn')].filter(vis);
    if (!cbtns.length) continue;
    const k = c.getBoundingClientRect();
    for (const b of cbtns) {
      const r = b.getBoundingClientRect();
      if (Math.abs(r.width - W) > 0.6 || Math.abs(r.height - H) > 0.6) return { ok: false, why: '「' + b.textContent.trim() + '」鈕尺寸 ' + Math.round(r.width) + '×' + Math.round(r.height) + '，應為 ' + W + '×' + H };
      if (Math.abs(r.right - cbtns[0].getBoundingClientRect().right) > 0.6) return { ok: false, why: '設備鈕沒有在同一欄（右緣不一致）' };
      if (k.right - r.right > 24) return { ok: false, why: '設備鈕沒有靠右（離卡片右緣 ' + Math.round(k.right - r.right) + 'px）' };
    }
  }
  if (!on.length) return { ok: false, why: '沒有使用中的設備按鈕（共 ' + btns.length + ' 顆）' };
  for (const b of on) {
    const t = b.textContent.trim();
    if (!b.disabled) return { ok: false, why: '使用中的「' + t + '」應該不能按' };
    ${BG_RGB_JS}
    if (!(rgb[0] < 140 && rgb[1] < 140 && rgb[2] < 150)) return { ok: false, why: '使用中的「' + t + '」不是深灰底：' + getComputedStyle(b).backgroundColor };
  }
  const box = document.querySelector(mobile ? '.m-dv-my' : '.dv-my');
  if (box.textContent.includes('用在：')) return { ok: false, why: '還有「用在：」那一行' };
  // 卡片與裡面的東西都不超出窗格（窄的時候額度條原本會把卡片撐出去）：卡片在「我的帳號」區內、卡片裡看得到的元素都在卡片內
  const area = box.getBoundingClientRect();
  for (const c of [...box.querySelectorAll('.asn-acct')].filter(vis)) {
    const k = c.getBoundingClientRect(), who = c.querySelector('.asn-acct-mail')?.textContent.trim() ?? '';
    if (k.right > area.right + 0.5 || k.left < area.left - 0.5) return { ok: false, why: who + ' 的帳號卡超出窗格' };
    for (const e of [...c.querySelectorAll('*')].filter(vis)) { const r = e.getBoundingClientRect(); if (r.width && (r.right > k.right + 0.5 || r.left < k.left - 0.5)) return { ok: false, why: who + ' 的「' + (e.textContent.trim().slice(0, 20) || e.className) + '」（' + e.className + '）超出帳號卡：元素 ' + Math.round(r.left) + '–' + Math.round(r.right) + '、卡片 ' + Math.round(k.left) + '–' + Math.round(k.right) } }
  }
  if ([...box.querySelectorAll('button')].some(b => vis(b) && b.textContent.includes('切換到'))) return { ok: false, why: '還有「切換到…」按鈕' };
  for (const b of btns) {
    const c = b.closest('.asn-acct');
    const r = b.getBoundingClientRect(), k = c.getBoundingClientRect();
    if (r.right > k.right + 0.5 || r.left < k.left - 0.5) return { ok: false, why: '「' + b.textContent.trim() + '」超出帳號卡' };
    if (b.scrollWidth > b.clientWidth + 1) return { ok: false, why: '「' + b.textContent.trim() + '」的字被切' };
  }
  // #2698：標頭只留信箱、方案、⋯，沒有「開放查詢」「使用中」標籤，也沒有「額度回報」標籤；「N 天前」放在讀額度的那台設備旁
  for (const w of ['開放查詢', '額度回報']) if (box.textContent.includes(w)) return { ok: false, why: '畫面上不該再有「' + w + '」' };
  for (const c of [...box.querySelectorAll('.asn-acct')].filter(vis)) {
    const head = c.querySelector('.asn-acct-head');
    if (!head) return { ok: false, why: '帳號卡沒有標頭' };
    if (head.textContent.includes('使用中') || /\d+ (分鐘|小時|天)前/.test(head.textContent)) return { ok: false, why: '標頭不該有「使用中」或「N 天前」：' + head.textContent.trim() };
  }
  // #2111 ⑥：帳號頁沒有「我的帳號」標題；時間不加括號；電腦卡片右上角的「⋯」選單可開合、項目可按，卡片上沒有獨立的產生／撤銷鈕
  if ([...box.querySelectorAll(mobile ? '.m-dv-my-h' : '.dv-my-h')].some(vis)) return { ok: false, why: '帳號頁還有「我的帳號」那行標題' };
  if (/（\d+ (分鐘|小時|天)前）/.test(box.textContent)) return { ok: false, why: '時間還加了括號' };
  if (!mobile) {
    if ([...box.querySelectorAll('.dv-share')].some(vis)) return { ok: false, why: '卡片上還有獨立的產生／撤銷鈕' };
    const more = [...box.querySelectorAll('.asn-acct .asn-more-btn')].filter(vis);
    if (!more.length) return { ok: false, why: '帳號卡右上角沒有「⋯」' };
    const m = more[0], card = m.closest('.asn-acct');
    m.click(); await sleep(200);
    const items = [...card.querySelectorAll('.asn-more-item')].filter(vis);
    const names = items.map(i => i.textContent.trim());
    if (!items.length || !names.some(t => t === '產生查詢代碼' || t === '重新產生查詢代碼')) return { ok: false, why: '「⋯」選單沒有產生查詢代碼：' + names.join('、') };
    if (items.some(i => i.disabled)) return { ok: false, why: '「⋯」選單的項目不能按' };
    m.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await sleep(200);
    if ([...card.querySelectorAll('.asn-more-item')].some(vis)) return { ok: false, why: '按 Esc 後「⋯」選單沒有收起' };
    m.click(); await sleep(200);
    const back = card.querySelector('.asn-more-back'); if (!back) return { ok: false, why: '選單展開後沒有點外面收起的底層' };
    back.click(); await sleep(200);
    if ([...card.querySelectorAll('.asn-more-item')].some(vis)) return { ok: false, why: '點外面後「⋯」選單沒有收起' };
  }
  const before = (globalThis.__smokeCalls || []).length;
  on[0].click();
  await sleep(600);
  const sw = (globalThis.__smokeCalls || []).slice(before).map(c => c[0]).filter(c => /switch/i.test(c));
  if (sw.length) return { ok: false, why: '按使用中的按鈕發出了切換：' + sw.join('、') };
  if (document.querySelector('.m-sheet.open, .acct-confirm, [role="alertdialog"]')) return { ok: false, why: '按使用中的按鈕跳出了確認畫面' };
  ${OK_END_JS}`

export default {
  key: 'devbtn',
  kind: '帳號設備按鈕檢查',
  source: probe => devbtnProbeSource(probe),
}
