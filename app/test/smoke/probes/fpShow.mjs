import { AT_JS, OK_CATCH_END_JS, SLEEP_JS, VIS_JS } from '../smoke-probe-js.mjs'

const HSCROLL_HAS_GUARD_JS = `if (document.documentElement.scrollWidth > innerWidth + 1) return { ok: false, why: '有橫向捲動' };`
const REQ_ID = '11111111-1111-4111-8111-111111111111'
const REQ_ID_NEW = '22222222-2222-4222-8222-222222222222'

// 假的 29×29 格子（三個定位方塊＋固定亂數），只拿來看畫面，不是真的能掃的碼
function fakeRows(n = 29) {
  const g = Array.from({ length: n }, () => Array(n).fill('0'))
  let s = 1863
  const rnd = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648 }
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) g[y][x] = rnd() < 0.48 ? '1' : '0'
  for (const [ox, oy] of [[0, 0], [n - 7, 0], [0, n - 7]]) {
    for (let i = -1; i < 8; i++) for (let j = -1; j < 8; j++) { const y = oy + i, x = ox + j; if (y >= 0 && y < n && x >= 0 && x < n) g[y][x] = '0' }
    for (let i = 0; i < 7; i++) for (let j = 0; j < 7; j++) g[oy + i][ox + j] = (i === 0 || j === 0 || i === 6 || j === 6 || (i >= 2 && i <= 4 && j >= 2 && j <= 4)) ? '1' : '0'
  }
  return g.map(r => r.join(''))
}

// skin：這扇視窗是 Rust 新開的，外觀跟著名單視窗走（真機是同一個 localStorage 的 asnSkin，加上名單送的 asn:skin 事件）；
// 冒煙每個情境是獨立的分頁，這裡走 asn:skin 那條路把外觀交給它。click：按「取消核對」看有沒有帶編號送出（按下去會變灰，所以截圖的情境不按）
export const fpShowDeskSource = ({ skin = 'aero', click = false, swap = false } = {}) => `(async () => {
  try {
  ${SLEEP_JS}
  ${VIS_JS}
  ${AT_JS}
  for (const fn of ((globalThis.__smokeListeners || {})['asn:skin'] || [])) fn({ event: 'asn:skin', payload: ${JSON.stringify(skin)} });
  await sleep(300);
  if (document.documentElement.getAttribute('data-skin') !== ${JSON.stringify(skin)}) return { ok: false, why: '外觀沒有換成 ' + ${JSON.stringify(skin)} };
  let box = null;
  for (let i = 0; i < 60 && !box; i++) { box = document.querySelector('.fps canvas.fp-qr'); if (!box) await sleep(100) }
  if (!vis(box)) return { ok: false, why: '沒有畫出 QR Code' };
  if (box.getBoundingClientRect().width < 180) return { ok: false, why: 'QR Code 太小：' + Math.round(box.getBoundingClientRect().width) };
  const t = s => (document.querySelector(s)?.textContent ?? '').trim();
  if (t('.fps-h') !== '你的手機正在核對這台電腦') return { ok: false, why: '標題不對：' + t('.fps-h') };
  if (t('.fps-body') !== '請用手機的相機，掃下面這個 QR Code。') return { ok: false, why: '說明不對：' + t('.fps-body') };
  if (!/^這台電腦的指紋　[0-9a-f]{4} [0-9a-f]{4} [0-9a-f]{4} [0-9a-f]{4}$/.test(t('.fps-fp'))) return { ok: false, why: '指紋不對：' + t('.fps-fp') };
  if (!/^核對完成後，這個視窗會自己關起來（還剩 [0-5] 分 \\d{1,2} 秒）$/.test(t('.fps-left'))) return { ok: false, why: '倒數不對：' + t('.fps-left') };
  if ((document.querySelector('.titlebar .t-text')?.textContent ?? '').trim() !== '核對這台電腦') return { ok: false, why: '視窗標題不對' };
  const btn = document.querySelector('.fps-cancel');
  if (!vis(btn) || btn.textContent.trim() !== '取消核對') return { ok: false, why: '沒有「取消核對」' };
  const r = btn.getBoundingClientRect();
  if (r.bottom > innerHeight || r.right > innerWidth) return { ok: false, why: '「取消核對」超出視窗' };
  ${HSCROLL_HAS_GUARD_JS}
  { const h = document.querySelector('.fps-h').getBoundingClientRect(), b = document.querySelector('.t-btns').getBoundingClientRect();
    if (h.top < b.bottom && b.left < h.right && h.bottom > b.top) return { ok: false, why: '標題被右上角的視窗鈕蓋到' } }
  if (btn.disabled) return { ok: false, why: '「取消核對」一開始就不能按' };
  if (!${JSON.stringify(click)}) return { ok: true, why: '' };
  // swap：視窗已開著又來新請求時，Rust 對這扇視窗送 asn:fpshow（經事件中心收），取消鈕要改帶新編號（#2038 PR-7）
  const want = ${JSON.stringify(swap)} ? ${JSON.stringify(REQ_ID_NEW)} : ${JSON.stringify(REQ_ID)};
  if (${JSON.stringify(swap)}) {
    const subs = (globalThis.__smokeListeners || {})['asn:fpshow'] || [];
    if (subs.length !== 1) return { ok: false, why: 'asn:fpshow 的底層監聽數應該是 1，實際是 ' + subs.length };
    for (const fn of subs) fn({ event: 'asn:fpshow', payload: { id: ${JSON.stringify(REQ_ID_NEW)}, until: 4102444800000 } });
    await sleep(200);
  }
  globalThis.__smokeCalls = [];
  globalThis.__smokeInput(JSON.stringify({ click: at(btn) }));
  let sent = [];
  for (let i = 0; i < 30; i++) { sent = (globalThis.__smokeCalls || []).filter(c => c[0] === 'fp_show_cancel'); if (sent.length) break; await sleep(100) }
  if (sent.length !== 1 || sent[0][1]?.id !== want) return { ok: false, why: '按「取消核對」沒有帶' + (${JSON.stringify(swap)} ? '換過的新' : '那筆') + '編號送出：' + JSON.stringify(sent) };
  ${OK_CATCH_END_JS}`

const desk = (name, skin, click = false, swap = false) => ({ name, page: `pages/panel/panel.html?kind=fpshow&id=${REQ_ID}&until=4102444800000`, width: 480, height: 560, state: { signedIn: true, fpShowDesk: true, ...(skin ? { skin } : {}) }, ready: '#app.win .fps', probe: { fpShow: 'desk', skin: skin ?? 'aero', click, swap }, ...(click ? {} : { shot: `${name}.png` }) })

export default {
  key: 'fpShow',
  kind: '核對指紋時電腦跳出的 QR Code 視窗檢查',
  source: probe => fpShowDeskSource({ skin: probe.skin, click: probe.click === true, swap: probe.swap === true }),
  scenarios: [
    desk('panel-fpshow-aero'), desk('panel-fpshow-modern', 'modern'), desk('panel-fpshow-line', 'line'), desk('panel-fpshow-cancel', undefined, true), desk('panel-fpshow-swap', undefined, true, true),
  ],
  table: scenario => (scenario.state?.fpShowDesk ? { device_own_fingerprint_qr: { size: 29, rows: fakeRows(29) }, device_own_fingerprint: 'a3f907c251de8b40', fp_show_cancel: null } : undefined),
}
