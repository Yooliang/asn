import { createLinkLine, LINK_REST_MS, LINK_STEADY_MS } from '../link/link-line.mjs'
import { getLocal, sessionStore, setLocal } from '../settings/local-prefs.mjs'
import { BELL_EVENT } from './web-bell.mjs'
import { createWebPace, PACE_EVENT, RESUME_MS, withList } from './web-pace.mjs'
import { DOING_EVENT } from '../partner/doing.mjs'
import { createMarks, createResume, createResumeGate, createResumeStore, newsOf, newsOfFrame } from './web-resume.mjs'
import { createTabSeat } from './web-tab.mjs'
import { incoming, LINK_TOKEN_ACTION, outgoing } from './web-uplink.mjs'
import { sinceMs } from '../core/paced-query.mjs'
import { LINK_NEWS_LEVEL } from '../link/link-core.mjs'

export const LINK_CURSOR_KEY = 'asnLinkCursor'
export const LINK_HIDDEN_MS = 10 * 60_000
export const LINK_LATE_MS = 5 * 60_000
export const LINK_SPREAD_MS = 10_000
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
  setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = id => clearTimeout(id), now = () => Date.now(), random, onState = () => {}, bellUp = () => false, log = console.warn,
  livePresence = () => null, coverPresence = () => {},
}) {
  let node = ''
  let seat = null
  let link = null
  let gate = null
  let kept = null
  let hide = null
  let unwatch = null
  let late = null
  let shown = 'off'
  let pressedAt = null
  let uplinkOn = false
  let quietAt = -Infinity
  let marks = createMarks()
  let catchUp = null
  let catchTimer = null
  let marksFull = false

  const settle = state => {
    if (late !== null) clearTimer(late)
    late = null
    shown = state
    onState(state)
  }
  const waiting = () => {
    if (shown === 'replaced') settle('off')
    if (shown === 'down' || late !== null) return
    late = setTimer(() => { log('[ASN]', '常駐連線超過五分鐘沒接上，先靠門鈴與定時拉信，背景繼續重連'); settle('down') }, LINK_LATE_MS)
  }
  const replaced = () => {
    const again = pressedAt !== null && sinceMs(pressedAt, now()) < LINK_STEADY_MS
    pressedAt = null
    gate?.reset()
    log('[ASN]', again ? '剛重新連線，常駐連線又換到別處，過一陣子再自己連' : '常駐連線換到別處，先只用門鈴，過一陣子再自己連')
    settle(again ? 'off' : 'replaced')
  }
  const pace = createWebPace({ steadyMs: LINK_STEADY_MS, now, show: p => { void emit(PACE_EVENT, withList(p, bellUp())) }, tell: p => seat?.tell({ pace: p }) })
  const ring = news => { void emit(BELL_EVENT, news) }
  const take = news => { ring(news); if (news.rooms) kept?.advance(news.rooms) }
  const announce = news => { take(news); seat?.tell(news) }
  const doing = news => { void emit(DOING_EVENT, news); seat?.tell({ doing: news }) }
  const lentNews = news => (news.mail ? { ...news, mail: news.mail.map(m => ({ ...m, shared: true })) } : news)
  const resumeFailed = e => { log('[ASN]', `常駐連線補漏失敗，改用原本的拉信：${String(e?.message ?? e)}`) }
  const answered = got => {
    if (got?.presence !== undefined) coverPresence(got.presence)
    const r = marks.take(got)
    marksFull = r.full
    const before = pace.told()
    pace.caught(r.caught)
    if (before) pace.news(r)
  }
  const unarm = () => {
    if (catchTimer !== null) clearTimer(catchTimer)
    catchTimer = null
  }
  const arm = () => {
    if (catchTimer !== null || !catchUp || !marksFull || !pace.leading()) return
    catchTimer = setTimer(async () => {
      catchTimer = null
      const mine = link
      if (!mine || mine.state() !== 'connected' || !pace.leading()) return
      try { await catchUp(() => link === mine, true) } catch (e) { resumeFailed(e); pace.caught(false) }
      arm()
    }, RESUME_MS)
  }
  const closeLink = () => {
    unarm()
    catchUp = null
    pace.lost()
    const old = link
    link = null
    gate?.reset()
    gate = null
    old?.stop()
    if (old) settle('off')
  }
  const openLink = () => {
    const sink = frame => {
      if (frame.t === 'cmd') { log('[ASN]', '網頁沒有本機指令，略過一則常駐連線的指令'); return }
      if (frame.t === 'doing') { doing({ node: frame.node, partner_id: frame.partner, all: frame.all, runs: frame.runs }); return }
      if (frame.t === 'resync') { void gate?.start(true); return }
      announce(newsOfFrame(frame))
    }
    link = createLinkLine({
      base, askToken: () => backend.call(LINK_TOKEN_ACTION, { body: {} }), sink, store: createCursorStore({ node, storage }), hello: { kind: 'web', ver: version, news: LINK_NEWS_LEVEL },
      pack: frame => { pace.sent(frame); return outgoing(frame) }, unpack: incoming, spreadMs: LINK_SPREAD_MS,
      through: pass => {
        catchUp = createResume({ backend, store: kept, deliver: announce, answered, extras: () => { const presence = livePresence(); return { marks: marks.sent(), ...(presence ? { presence } : {}) } } })
        gate = createResumeGate({
          resume: catchUp, pass,
          resynced: seq => link?.resynced(seq),
          onFail: e => { resumeFailed(e); pace.caught(false); announce(newsOf(null)) },
          onReady: () => { pace.ready(); settle('up') },
        })
        const { receive } = gate
        return frame => { receive(frame); pace.heard(frame); arm() }
      },
      onDial: waiting,
      onOpen: () => { quietAt = -Infinity; void gate?.start(); doing({ up: true }) },
      onLost: () => { doing({ up: false }); unarm(); pace.lost(); gate?.reset() },
      onRest: refused => { gate?.reset(); if (refused) settle('off') },
      onFallback: reason => { unarm(); pace.lost(); if (reason === 'replaced') replaced(); if (reason === 'version') { gate?.reset(); settle('off') } },
      makeSocket, setTimer, clearTimer, now, random, log,
    })
    link.start()
  }
  const ask = async (action, parts, retry) => {
    try { return await link.request(action, parts, { retry }) } catch (e) { quietAt = now(); throw e }
  }
  const watch = () => {
    if (hide !== null) clearTimer(hide)
    hide = null
    if (screen.visible()) seat.queue()
    else hide = setTimer(() => { hide = null; seat?.leave() }, LINK_HIDDEN_MS)
  }
  const stop = (pull = false) => {
    pace.lost(pull)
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
      uplinkOn = who?.web_uplink === true
      const next = who?.web_link === true && typeof who.node === 'string' ? who.node : ''
      if (next === node) return
      stop(true)
      if (!next) return
      if (!locks || !makeChannel) { log('[ASN]', '這個瀏覽器做不到只留一個分頁連線，照舊只用門鈴'); return }
      node = next
      kept = createResumeStore({ node, storage, log })
      marks = createMarks()
      marksFull = false
      pace.joined()
      try {
        seat = createTabSeat({ name: seatName(node), locks, makeChannel, onTaken: () => { pace.taken(); openLink() }, onLeft: closeLink, onNews: news => (news?.doing ? void emit(DOING_EVENT, news.doing) : news?.pace ? pace.hear(news.pace) : take(lentNews(newsOf(news)))), log })
        unwatch = screen.onVisibility(watch)
        seat.queue()
        watch()
      } catch (e) {
        log('[ASN]', `常駐連線準備失敗，照舊只用門鈴：${String(e?.message ?? e)}`)
        stop()
      }
    },
    stop: () => stop(),
    wake() { if (link && link.state() !== 'connected' && shown !== 'replaced') { closeLink(); openLink() } },
    retry() { if (link && link.state() !== 'connected') { closeLink(); pressedAt = now(); openLink() } },
    uplink: () => (uplinkOn && sinceMs(quietAt, now()) >= LINK_REST_MS && link?.state() === 'connected' ? { request: ask } : null),
    bellLost: () => pace.retell(),
    slow: () => pace.slow(),
    covering: () => catchTimer !== null,
    state: () => link?.state() ?? (seat ? 'waiting' : 'off'),
  }
}
