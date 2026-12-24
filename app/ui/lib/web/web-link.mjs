import { createLinkLine } from '../link/link-line.mjs'
import { getLocal, sessionStore, setLocal } from '../settings/local-prefs.mjs'
import { BELL_EVENT, ringOf } from './web-bell.mjs'
import { createTabSeat } from './web-tab.mjs'

export const LINK_CURSOR_KEY = 'asnLinkCursor'
export const LINK_HIDDEN_MS = 10 * 60_000
export const seatName = node => `asn-link:${node}`

export function createCursorStore({ node, storage }) {
  const prefix = `${node}:`
  return {
    load() {
      const saved = getLocal(LINK_CURSOR_KEY, storage) ?? ''
      const seq = saved.startsWith(prefix) ? Number(saved.slice(prefix.length)) : 0
      return Number.isSafeInteger(seq) && seq > 0 ? seq : 0
    },
    save: seq => { setLocal(LINK_CURSOR_KEY, `${prefix}${seq}`, storage) },
  }
}

export function createWebLink({
  backend, base, emit, screen, version,
  locks = globalThis.navigator?.locks,
  makeChannel = typeof globalThis.BroadcastChannel === 'function' ? name => new globalThis.BroadcastChannel(name) : null,
  makeSocket,
  storage = sessionStore(),
  setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = id => clearTimeout(id), now = () => Date.now(), log = console.warn,
}) {
  let node = ''
  let seat = null
  let link = null
  let hide = null
  let unwatch = null

  const ring = news => { void emit(BELL_EVENT, news) }
  const announce = news => { ring(news); seat?.tell(news) }
  const closeLink = () => {
    const old = link
    link = null
    old?.stop()
  }
  const openLink = () => {
    const sink = frame => {
      if (frame.t === 'cmd') { log('[ASN]', '網頁沒有本機指令，略過一則常駐連線的指令'); return }
      announce(ringOf(frame.kind))
      if (frame.t === 'resync') link?.resynced(link.top())
    }
    link = createLinkLine({
      base, askToken: () => backend.call('link_token', { body: {} }), sink, store: createCursorStore({ node, storage }), hello: { kind: 'web', ver: version },
      makeSocket, setTimer, clearTimer, now, log,
    })
    link.start()
  }
  const watch = () => {
    if (hide !== null) clearTimer(hide)
    hide = null
    if (screen.visible()) seat.queue()
    else hide = setTimer(() => { hide = null; seat?.leave() }, LINK_HIDDEN_MS)
  }
  const stop = () => {
    node = ''
    if (hide !== null) clearTimer(hide)
    hide = null
    unwatch?.()
    unwatch = null
    const old = seat
    seat = null
    old?.close()
    closeLink()
  }
  return {
    configure(who) {
      const next = who?.web_link === true && typeof who.node === 'string' ? who.node : ''
      if (next === node) return
      stop()
      if (!next) return
      if (!locks || !makeChannel) { log('[ASN]', '這個瀏覽器做不到只留一個分頁連線，照舊只用門鈴'); return }
      node = next
      try {
        seat = createTabSeat({ name: seatName(node), locks, makeChannel, onTaken: openLink, onLeft: closeLink, onNews: news => ring(ringOf(news?.kind)), log })
        unwatch = screen.onVisibility(watch)
        seat.queue()
        watch()
      } catch (e) {
        log('[ASN]', `常駐連線準備失敗，照舊只用門鈴：${String(e?.message ?? e)}`)
        stop()
      }
    },
    stop,
    state: () => link?.state() ?? (seat ? 'waiting' : 'off'),
  }
}
