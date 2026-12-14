// 冒煙探測「讀額度在『設備 → 這台』、不在帳號頁，且沒有開關」（probe.quotaMove，#2111 ④、#3309）。test/smoke/probes/ 底下的檔案由 smoke-registry.mjs 自動收集（#1540）
// 兩種情境：
//   where＝device：開「設備」→ 點本機那一列的「詳情」→ 找得到「這台讀額度」卡，有 Grok／Gemini／MiniMax 各一列，沒有開關，「加入帳號」鈕靠右
//   where＝account：開「帳號」頁 → 找不到「這台讀額度」卡、沒有任何讀額度的開關與引導句
// 不放截圖（不進 ui-shots-diff）。
import { CATCH_END_JS, SLEEP_JS, VIS_OFFSET_JS } from '../smoke-probe-js.mjs'
import { settingMe, storeWithMe } from '../smoke-me.mjs'

export const quotaMoveProbeSource = ({ where }) => `(async () => {
  try {
  ${SLEEP_JS}
  ${VIS_OFFSET_JS}
  const where = ${JSON.stringify(where)};
  if (where === 'account') {
    for (let i = 0; i < 60 && !document.querySelector('.dv-acctpage .dv-my-v'); i++) await sleep(100);
    if (!document.querySelector('.dv-acctpage')) return { ok: false, why: '沒有開到帳號頁' };
    if (document.querySelector('.dv-qread')) return { ok: false, why: '帳號頁出現了「這台讀額度」' };
    const page = document.querySelector('.dv-acctpage');
    // 只擋讀額度的開關，別種開關不在這支的範圍。認法：讀額度那一列的 class／data-reader，或勾選框所在那一列的字提到「額度」
    const readerSwitch = [...page.querySelectorAll('input[type=checkbox]')].find(b => b.closest('.dv-qrow, [data-reader]') || b.classList.contains('dv-qsw') || /額度/.test((b.closest('label')?.textContent ?? '') + (b.getAttribute('aria-label') ?? '')));
    if (readerSwitch) return { ok: false, why: '帳號頁還有讀額度的開關：' + (readerSwitch.closest('label')?.textContent ?? readerSwitch.getAttribute('aria-label') ?? '').trim().slice(0, 30) };
    if (/讀 Grok 額度|讀 Gemini 額度|讀 Claude 額外帳號|自動換新|MiniMax|還沒開啟額度上報/.test(page.textContent)) return { ok: false, why: '帳號頁還有讀額度的字：' + page.textContent.slice(0, 80) };
    return { ok: true, why: '電腦帳號頁：沒有讀額度的開關與引導句' };
  }
  for (let i = 0; i < 60 && !document.querySelector('.dv-list .dv-row'); i++) await sleep(100);
  const rows = [...document.querySelectorAll('.dv-list .dv-row')].filter(vis);
  const self = rows.find(r => !r.querySelector('[aria-label="設備順序"]'));
  if (!self) return { ok: false, why: '設備列表裡找不到本機那一列（共 ' + rows.length + ' 列）' };
  const more = [...self.querySelectorAll('button')].find(b => b.textContent.trim() === '詳情');
  if (!more) return { ok: false, why: '本機那一列沒有「詳情」鈕' };
  more.click();
  let card = null;
  for (let i = 0; i < 60 && !card; i++) { card = [...document.querySelectorAll('.dv-qread')].find(vis) || null; if (!card) await sleep(100) }
  if (!card) return { ok: false, why: '本機的詳情裡找不到「這台讀額度」' };
  if (card.querySelector('h3').textContent.trim() !== '這台讀額度') return { ok: false, why: '標題不是「這台讀額度」：' + card.querySelector('h3').textContent };
  const names = [...card.querySelectorAll('.dv-qrow')].map(r => r.querySelector('b').textContent.trim());
  if (names.join('|') !== '讀 Grok 額度|讀 Gemini 額度|MiniMax') return { ok: false, why: '各列不對：' + names.join('|') };
  if (card.querySelector('.dv-qrows input[type=checkbox]')) return { ok: false, why: '讀額度的各列不該有開關' };
  const mm = card.querySelector('[data-reader="minimax"]');
  if (!mm.querySelector('.dv-qbtn') || mm.querySelector('.dv-qbtn').textContent.trim() !== '加入帳號') return { ok: false, why: '缺 MiniMax 的「加入帳號」鈕' };
  const b0 = mm.querySelector('.dv-qbtn').getBoundingClientRect();
  if (mm.getBoundingClientRect().right - b0.right > 24) return { ok: false, why: '「加入帳號」鈕沒有靠右' };
  if (card.getBoundingClientRect().right > innerWidth + 1) return { ok: false, why: '這一區超出視窗' };
  return { ok: true, why: '電腦設備→這台：「這台讀額度」' + names.join('、') + '，沒有開關、「加入帳號」靠右' };
  ${CATCH_END_JS}`

const base = { signedIn: true }
const READERS = { grok: false, grok_installed: true, agy: false, minimax: [], minimax_supported: true, status: {} }
const ME_DEVICES = settingMe('devices')

export default {
  key: 'quotaMove',
  kind: '讀額度的位置檢查（設備→這台有、帳號頁沒有、沒有開關）',
  source: probe => quotaMoveProbeSource(probe),
  scenarios: [
    { name: 'list-quota-device', page: 'pages/list/list.html', state: { ...base, devicesPage: true, quotaMove: 'device' }, ready: '#app.win .dv-set', probe: { quotaMove: 'x', where: 'device' } },
    { name: 'list-quota-account', page: 'pages/list/list.html', state: { ...base, devicesPage: true, roster: 'resets', quotaMove: 'account' }, ready: '#app.win .dv-my .asn-acct', probe: { quotaMove: 'x', where: 'account' } },
  ],
  table: (scenario, t) => {
    const k = scenario.state?.quotaMove
    if (!k) return undefined
    const patch = { quota_readers_get: READERS }
    if (k === 'device') patch.store_load = storeWithMe(t, ME_DEVICES)
    return patch
  },
}
