// #2746 存檔位置：把「真的掛載 ChatPane、後端用假的 Rust 存檔位置表」這一套共用起來
// （save-reveal-in-att-actions.test.mjs 測開啟資料夾，open-file-2746.test.mjs 測開啟檔案；兩支不各寫一份）。
// 假的 Rust：rec＝存檔位置表（附件編號 → 存到哪）、disk＝磁碟上現有的檔案；電腦的 can_open 照存檔路徑的副檔名（跟 Rust 的放行清單同一個意思：清單內才可以直接開），
// 手機（phone）這個假的只模擬 Rust 那一半：有記錄一律 here、一律不能直接開，也沒有 open 這個函式；外殼確認「項目還在不在」那一半見 phone-shell.mjs。
import { mountComponent } from './render.mjs'

// chatpane.mjs 在載入當下就解構全域 Vue，要用 mountComponent 共用的那一份真的 Vue（做法同 bottom-bar-height.test.mjs）
const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
globalThis.Vue = probe.Vue
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
const { shownPhotos } = await import('../../ui/lib/photo/photo.mjs')
probe.unmount()
if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue

export const settle = async m => { for (let i = 0; i < 10; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
export const NAME = 'asn阿藍'
export const FAR = '2099-01-01T00:00:00Z'
export const PAST = '2020-01-01T00:00:00Z'
const THUMB = 'data:image/webp;base64,UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA=='
const FULL = 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"/>'
export const file = (id, name, o = {}) => ({ id, kind: 'file', name, mime: 'application/octet-stream', bytes: 120_000, expires_at: FAR, ...o })
export const image = (id, name, o = {}) => ({ id, kind: 'image', name, mime: 'image/webp', bytes: 120_000, width: 800, height: 600, thumb: THUMB, expires_at: FAR, ...o })
export const FILE_A = file('11111111-1111-4111-8111-111111111111', '十二月電費單.pdf')
export const FILE_B = file('22222222-2222-4222-8222-222222222222', '現場照片清單.xlsx')
export const IMG_C = image('33333333-3333-4333-8333-333333333333', '機房外觀.webp')
export const GRID_1 = image('44444444-4444-4444-8444-444444444444', '配電盤一.webp')
export const GRID_2 = image('55555555-5555-4555-8555-555555555555', '配電盤二.webp')
export const OLD_FILE = file('66666666-6666-4666-8666-666666666666', '去年的合約.pdf', { expires_at: PAST })
export const OLD_IMG = image('77777777-7777-4777-8777-777777777777', '去年的照片.webp', { expires_at: PAST })
const F = (o = {}) => ({ id: 'M1/p1', node: 'M1', agent: 'a', nick: NAME, engine: 'claude', status: 'idle', partnerId: 'p_' + 'a'.repeat(20), ...o })
export const DESK_DIR = 'D:\\work\\asn阿藍\\Downloads\\ASN\\'
const OPENABLE = /\.(webp|png|jpe?g|gif|bmp|pdf|txt|md|json|log)$/i   // 假的放行清單（Rust 那份才是真的，這裡只模擬它的答案）

// openable＝false：假的 Rust 對每個檔案都回 can_open: false（專測「只能開資料夾」）。
// mode.state：real（照磁碟）｜unknown（查不準）｜throw（查詢逾時）；mode.cancel：存檔時按取消；mode.rename：{ 附件編號: 使用者在另存對話框改的檔名 }
export function backend({ phone = false, openable = true } = {}) {
  const disk = new Set(), rec = new Map(), mode = { state: 'real', rename: {} }
  const calls = { save: [], state: [], reveal: [], record: [], fetch: [], open: [] }
  const where = name => (phone ? `下載/ASN/${name}` : DESK_DIR + name)
  const here = id => phone || disk.has(rec.get(id))
  const api = {
    fetch: async id => { calls.fetch.push(id); return { name: 'x', mime: 'image/webp', data_url: FULL } },
    save: async (id, name) => {
      calls.save.push([id, name])
      if (mode.cancel) return null
      const path = where(mode.rename[id] ?? name)
      if (!phone) { rec.set(id, path); disk.add(path) }
      return path
    },
    savedState: async ids => {
      calls.state.push([...ids])
      if (mode.state === 'throw') throw new Error('逾時')
      return ids.filter(id => rec.has(id)).map(id => {
        if (mode.state === 'unknown') return { id, state: 'unknown', can_open: false }
        return { id, state: here(id) ? 'here' : 'moved', can_open: openable && !phone && here(id) && OPENABLE.test(rec.get(id)) }
      })
    },
    reveal: async (...args) => {
      calls.reveal.push(args)
      if (!phone && !disk.has(rec.get(args[0]))) throw new Error('找不到這個檔案，可能已被移動或刪除')
    },
  }
  if (phone) {
    api.share = async () => {}
    api.savedRecord = async (id, label) => { calls.record.push([id, label]); rec.set(id, label); disk.add(label) }
  } else {
    api.open = async (...args) => {
      calls.open.push(args)
      if (!disk.has(rec.get(args[0]))) throw new Error('找不到這個檔案，可能已被移動或刪除')
      if (!openable || !OPENABLE.test(rec.get(args[0]))) throw new Error('這種檔案不能直接開啟，請改按「開啟資料夾」')
    }
  }
  const preSaved = (a, name = a.name) => { const p = where(name); rec.set(a.id, p); disk.add(p) }   // 以前存過的（上一次開 ASN 的時候）
  return { api, calls, disk, rec, mode, preSaved }
}

export let P = null   // 掛載時給 ChatPane 的 props（reactive）：測試往 P.log 裡塞新訊息
export const mountPane = async (b, photos, { phone = false, log = null, globals = {}, extra = () => ({}) } = {}) => {
  shownPhotos.clear()
  const msgs = log ?? [{ k: 'them', text: '', t: 1, id: 'm1', photos }]
  const m = mountComponent(ChatPane, V => (P = V.reactive({ friend: F(), log: msgs, photoApi: b.api, noBar: true, phone, ...extra(V) })), { globals })
  await settle(m)
  return m
}
export const att = (m, a) => (a.kind === 'file' ? m.findAll('.att').find(c => c.querySelector('.fc-name')?.textContent.includes(a.name)) : m.find(`[data-att="${a.id}"]`)?.closest('.att'))
export const acts = (m, a) => [...(att(m, a)?.querySelectorAll('.att-acts button') ?? [])].map(b => b.dataset.act)
export const labels = (m, a) => [...(att(m, a)?.querySelectorAll('.att-acts button') ?? [])].map(b => b.textContent.trim())
export const act = (m, a, key) => att(m, a).querySelector(`[data-act="${key}"]`)
export const clickCard = (m, a) => m.trigger(att(m, a).querySelector('.filecard'), 'click')
export const cardSub = (m, a) => att(m, a).querySelector('.fc-sub').textContent.trim()
export const cardAria = (m, a) => att(m, a).querySelector('.filecard').getAttribute('aria-label')
export const focusWindow = async m => { m.window.dispatchEvent(new m.window.Event('focus')); await settle(m) }
export const viewer = m => m.document.querySelector('.photo-viewer')
export const viewerButtons = m => [...(viewer(m)?.querySelectorAll('.pv-msg button') ?? [])].map(x => x.textContent.trim())
