import fs from 'node:fs'
import { createLinkLine, createLinkPace, LINK_STEADY_MS } from './link-line.mjs'
import { api, cfg, writeAtomic } from './lib.mjs'

const MAIL_FORMAT = 1
const ACK_BATCH = 100

function readCursor(log) {
  try {
    const saved = JSON.parse(fs.readFileSync(cfg.linkState, 'utf8'))
    return saved?.node === cfg.node && Number.isSafeInteger(saved.cursor) && saved.cursor > 0 ? saved.cursor : 0
  } catch (e) {
    if (e.code !== 'ENOENT') log(`即時連線：讀不到上次處理到第幾則，從頭補：${e.message}`)
    return 0
  }
}

function mailsOf(frame) {
  const list = frame.a === 'inbox' && frame.fmt === MAIL_FORMAT ? frame.b?.messages : null
  return Array.isArray(list) && list.length && list.every(m => typeof m?.id === 'string' && typeof m.body === 'string' && !m.room) ? list : null
}

export function startLink({ storeMail, pull, log, version, onPace = () => {}, onLeft = () => {} }) {
  if (typeof globalThis.WebSocket !== 'function') {
    log(`即時連線：這個 Node（${process.version}）沒有內建 WebSocket，照舊用門鈴與輪詢收信`)
    return null
  }
  let round = 1
  let caughtRound = 0
  const waitingAck = []
  let acking = false
  let pushed = false

  const pace = createLinkPace({ steadyMs: LINK_STEADY_MS, now: () => performance.now(), show: p => onPace(pushed && p.mail_ms > 0 ? p.mail_ms : 0) })
  async function askToken() {
    const got = await api('link_token', { method: 'POST', body: {} })
    pushed = got.push === true
    if (!pushed) onPace(0)
    return got
  }
  const catchUp = () => { round += 1; void pull('link') }

  async function ackStored() {
    if (acking) return
    acking = true
    try {
      while (waitingAck.length) {
        const ids = waitingAck.slice(0, ACK_BATCH)
        await api('ack', { method: 'POST', body: { ids } })
        waitingAck.splice(0, ids.length)
      }
    } catch (e) {
      waitingAck.length = 0
      log(`即時連線：確認收到沒送成功：${e.message}（信已存好，下一次拉信會補確認）`)
      onLeft()
    } finally { acking = false }
  }

  const sink = frame => {
    if (frame.t === 'resync') { catchUp(); return }
    if (frame.t === 'cmd') { log('即時連線：雲端代理沒有本機指令，略過一則'); return }
    const mails = mailsOf(frame)
    if (!mails) { void pull('link', frame.kind === 'room' ? 'rooms' : 'full'); return }
    for (const m of mails) { storeMail(m); waitingAck.push(m.id) }
    void ackStored()
  }

  const line = createLinkLine({
    base: cfg.baseUrl, askToken, sink, hello: { kind: 'cloud-agent-node', ver: version },
    store: { load: () => readCursor(log), save: cursor => writeAtomic(cfg.linkState, JSON.stringify({ node: cfg.node, cursor })) },
    onOpen: () => { log('即時連線：接上了，先補拉一次'); catchUp() },
    onLost: () => { round += 1; pace.lost() },
    onFallback: () => pace.lost(),
    pack: frame => { pace.sent(frame); return frame },
    through: pass => frame => { pass(frame); pace.heard(frame) },
    accept: frame => caughtRound === round || !Number.isSafeInteger(frame?.seq),
    log: (_tag, text) => log(`即時連線：${text}`),
  })
  line.start()

  return {
    mark: () => ({ round, top: line.top() }),
    pulled(mark, { stuck, more }) {
      if (caughtRound === round || mark.round !== round || stuck) return
      if (more || line.top() > mark.top) { void pull('link'); return }
      try { line.resynced(mark.top) } catch (e) { log(`即時連線：處理到第幾則沒存成：${e.message}`) }
      caughtRound = round
      pace.ready()
    },
  }
}
