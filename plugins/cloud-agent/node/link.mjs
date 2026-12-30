import fs from 'node:fs'
import { createLinkLine, createLinkPace, createLinkUplink, incoming, LINK_REST_MS, LINK_STEADY_MS, outgoing, resendRule } from './link-line.mjs'
import { api, cfg, sendVia, writeAtomic } from './lib.mjs'

const MAIL_FORMAT = 1
const ACK_BATCH = 100
export const RETRY = {"safe":["whoami","list","account_flags","avatar","partner_avatar","tts_voices","inbox","inbox_peek","resume","ack","sent_status","chat_history","read_sync","room_list","room_pin_get","room_card_use","group_confirm_list","group_note_list","group_card_empty_list","group_card_find","partner_list","partner_ops","launchers","report_get","usage_list","acct_roster","acct_switch_status","term_req_list","perm_req_list","fp_show_status","secret_pending","device_replace_candidates","device_web_sessions","web_sessions_list","cloud_node_list","cloud_channel_list","node_setup_status","node_update_status","node_device_key","account_name","account_settings","account_device_prefs","account_chat_pins","account_projects","account_notice_prefs","attach_url","attach_commit"],"unless":{"resume":["presence","roster_names"],"account_name":["name"],"account_settings":["ai_wake_limit","other_account_auto","web_idle_minutes","security"],"account_device_prefs":["prefs"],"account_chat_pins":["pins"],"account_projects":["projects"],"account_notice_prefs":["topic","level"]},"keyed":{"send":"client_id","room_post":"client_id","partner_claim":"claim_key","room_read":"since"}}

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
  let taking = false
  let asking = 0
  let later = null
  let noted = false
  const shut = () => { taking = false; asking += 1; clearTimeout(later); later = null }
  const rest = () => {
    shut()
    if (line.state() === 'connected') later = setTimeout(() => void greet(), LINK_REST_MS).unref()
  }
  async function greet() {
    shut()
    const mine = asking
    const got = await line.request('whoami', { q: {}, b: null }, { retry: true }).catch(e => ({ status: 0, body: { error: e.code ?? e.message } }))
    if (mine !== asking) return
    if (got.status === 200 && got.body?.node === cfg.node) {
      taking = true
      noted = false
      log('即時連線：送東西也走這條')
      return
    }
    rest()
    if (!noted) log(`即時連線：送東西還不能走這條（${got.body?.error ?? got.status}），照舊用一般請求`)
    noted = true
  }
  async function request(action, parts, retry) {
    try {
      const got = await line.request(action, parts, { retry })
      if (taking && got.status >= 500) rest()
      return got
    } catch (e) {
      if (taking) rest()
      throw e
    }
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
    onOpen: () => { log('即時連線：接上了，先補拉一次'); void greet(); catchUp() },
    onLost: () => { round += 1; shut(); pace.lost() },
    onFallback: () => { shut(); pace.lost() },
    pack: frame => { pace.sent(frame); return outgoing(frame) }, unpack: incoming,
    through: pass => frame => { pass(frame); pace.heard(frame) },
    accept: frame => caughtRound === round || !Number.isSafeInteger(frame?.seq),
    log: (_tag, text) => log(`即時連線：${text}`),
  })
  sendVia(createLinkUplink({ find: () => (taking && line.state() === 'connected' ? { request } : null), canResend: resendRule(RETRY), onUnsure: ({ action, code, again }) => log(`即時連線：${action} 沒有等到結果（${code}），${again ? '改用一般請求再送' : '這次不再送，免得重複'}`) }))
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
