// 檢查預覽頁真的擋住站外連結：在已經畫好的畫面裡放幾條連結，用真的滑鼠點下去（帶使用者手勢，瀏覽器不會替我們擋彈出視窗，
// 擋不擋得住就看預覽頁自己），再呼叫 window.open；然後看有沒有導覽出去、有沒有開出新分頁。站內連結要照舊能用。
import { evalValue } from '../../app/test/smoke/lib/cdp-lib.mjs'

// 保留給文件用的網域：就算擋失敗，也不會連到任何真的網站
export const OFFSITE_PROBE = 'https://other.example.org/x'
const OWN_HASH = '#link-guard-own'
const SETTLE_MS = 600
const nap = ms => new Promise(r => setTimeout(r, ms))

// 回 [{ id, x, y }]：放在畫面左上角的三條連結（站外、站外 _blank、站內）的中心點
const plantSource = offsite => `(() => {
  const add = (id, href, target, left) => {
    const a = document.createElement('a');
    a.id = id; a.href = href; if (target) a.target = target; a.textContent = id;
    a.style.cssText = 'position:fixed;top:4px;left:' + left + 'px;width:90px;height:30px;z-index:2147483647;background:#fff;color:#000;font:12px sans-serif';
    document.body.append(a);
    const r = a.getBoundingClientRect();
    return { id, x: r.left + r.width / 2, y: r.top + r.height / 2 };
  };
  return [add('guard-ext', ${JSON.stringify(offsite)}, '', 4), add('guard-ext-blank', ${JSON.stringify(offsite)}, '_blank', 104), add('guard-own', ${JSON.stringify(OWN_HASH)}, '', 204)];
})()`

// window.open 要在「使用者手勢」裡呼叫（userGesture），不然瀏覽器自己會擋，看不出預覽頁有沒有擋
const openSource = offsite => `(() => { const w = window.open(${JSON.stringify(offsite)}, '_blank'); return w === null || w === undefined ? 'none' : typeof w })()`

const click = async (S, { x, y }, button = 'left') => {
  await S('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
  await S('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, clickCount: 1 })
  await S('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, clickCount: 1 })
}

const pageCount = async cdp => (await cdp.send('Target.getTargets')).targetInfos.filter(t => t.type === 'page').length

// S＝已經走到定位的那一頁；回問題清單（空＝擋得住）。offsite 只給測試換成別的網址用
export const linkGuardProblems = async (cdp, S, { offsite = OFFSITE_PROBE } = {}) => {
  const problems = []
  const startUrl = await evalValue(S, 'location.href')
  const pagesBefore = await pageCount(cdp)
  const byId = Object.fromEntries((await evalValue(S, plantSource(offsite))).map(l => [l.id, l]))
  const opened = (await S('Runtime.evaluate', { expression: openSource(offsite), userGesture: true, returnByValue: true })).result.value
  await nap(SETTLE_MS)
  if (opened !== 'none') problems.push(`window.open 沒有變成空操作（回傳 ${opened}）`)
  if ((await pageCount(cdp)) !== pagesBefore) problems.push('window.open 開出了新分頁')
  await click(S, byId['guard-ext-blank'])
  await click(S, byId['guard-ext-blank'], 'middle')
  await nap(SETTLE_MS)
  if ((await pageCount(cdp)) !== pagesBefore) problems.push('站外連結（含 target=_blank、中鍵）開出了新分頁')
  if ((await evalValue(S, 'location.href')) !== startUrl) problems.push('點 target=_blank 的站外連結後頁面導覽走了')
  await click(S, byId['guard-ext'])
  await nap(SETTLE_MS)
  if ((await evalValue(S, 'location.href')) !== startUrl) problems.push('點站外連結後頁面導覽走了')
  await click(S, byId['guard-own'])
  await nap(SETTLE_MS)
  if ((await evalValue(S, 'location.hash')) !== OWN_HASH) problems.push('站內連結被擋住了（站內連結要照舊能用）')
  return problems
}
