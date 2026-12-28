import { POLL_MS as SECRET_POLL_MS, TEXT as SECRET_TEXT, countdownText, errorText as secretErrorText, normalizeList as secretList, nextToAsk, secretError as secretValidate } from './secret-ask.mjs'
import { POLL_MS as TQ_POLL_MS, TEXT as TERMREQ_TEXT, decideArgs, errorText as termErrorText, normalizeList as termList, pastUntil } from '../term/term-ask.mjs'
import { AUTOCLOSE_MS } from './perm-ask.mjs'
import { msgOf } from './plain-errors.mjs'
import { t } from '../i18n/t.mjs'

const ENDED = /already_answered|not_found|已經結束/
const SEND_FAILED = secretErrorText('')
const NEVER_ARRIVED = /^(?:secret_pending\b|\S+ 連線失敗：[^（]*（連線階段)/

export const SECRET_RECORD = 'secret-ask'
export const TERM_RECORD = 'term-ask'
export { SECRET_TEXT, TERMREQ_TEXT }

export function createAskSheets({ reactive, askApi, signedIn, visible, deviceName, claims = () => false, openPage, sheetOpen, openSheet, afterSheet = (_, run) => run(), now = Date.now, setIntervalFn = setInterval, clearIntervalFn = clearInterval }) {
  const { computed } = globalThis.Vue
  const sec = reactive({ cur: null, secret: '', error: '', sent: '', busy: false, left: 0, until: 0, lost: '', openErr: '' })
  const tq = reactive({ cur: null, choice: null, error: '', sent: '', busy: false, left: 0, until: 0, lost: '' })
  const secDismissed = new Set()
  const tqDismissed = new Set()
  let secTimer = null
  let tqTimer = null

  const secCountdown = computed(() => (sec.sent ? '' : countdownText(sec.left)))
  const tqCountdown = computed(() => (tq.sent ? '' : countdownText(tq.left)))
  const secClose = () => { clearIntervalFn(secTimer); secTimer = null; sec.secret = ''; sec.cur = null; sec.busy = false; sec.openErr = '' }
  const tqClose = () => { clearIntervalFn(tqTimer); tqTimer = null; tq.cur = null; tq.choice = null; tq.busy = false }

  const idle = () => !sec.busy && !tq.busy && !sec.cur && !tq.cur && !sheetOpen() && signedIn() && visible()

  const setLeft = (st, seconds) => { st.left = seconds; st.until = now() + seconds * 1000 }
  const mineArrived = st => st.lost !== '' && st.lost === st.cur?.id && !pastUntil(st.until, now())
  const showSent = st => { Object.assign(st, { busy: true, error: '', sent: t('ask.sent_before') }); setLeft(st, AUTOCLOSE_MS / 1000) }

  function answerFailed(st, id, e, text) {
    if (st.cur?.id !== id) return
    if (ENDED.test(msgOf(e)) && mineArrived(st)) return showSent(st)
    if (text === SEND_FAILED && !NEVER_ARRIVED.test(msgOf(e))) st.lost = id
    Object.assign(st, { error: text, busy: false })
  }

  function follow(st, id, raw, rows, leave) {
    if (!Array.isArray(raw?.requests) || st.cur?.id !== id || st.busy) return
    if (!raw.requests.some(r => r?.id === id)) return mineArrived(st) ? showSent(st) : leave()
    const row = rows.find(r => r.id === id)
    if (row) setLeft(st, row.secondsLeft)
  }

  async function secretsNow() {
    try { return await askApi.secretPending() } catch (e) { console.info('[ASN] 查密碼請求失敗，下一輪再查', String(e?.message ?? e)); return null }
  }

  async function termReqsNow() {
    try { return await askApi.termReqList() } catch (e) { console.info('[ASN] 查終端請求失敗，下一輪再查', String(e?.message ?? e)); return null }
  }

  async function checkSecrets() {
    if (sec.cur && !sec.busy) return dropAnswered()
    if (!idle()) return
    const next = nextToAsk(secretList(await secretsNow()).filter(r => !claims(r)), secDismissed)
    if (!next || !idle() || !openSheet(SECRET_RECORD)) return
    Object.assign(sec, { cur: next, secret: '', error: '', sent: '', busy: false, lost: '', openErr: '' })
    setLeft(sec, next.secondsLeft)
    clearIntervalFn(secTimer)
    secTimer = setIntervalFn(() => { if (sec.left > 0) sec.left -= 1; else { secDismissed.add(sec.cur?.id); leaveSecret() } }, 1000)
  }

  async function dropAnswered() {
    if (!signedIn() || !visible()) return
    const id = sec.cur.id
    const raw = await secretsNow()
    follow(sec, id, raw, secretList(raw), leaveSecret)
  }

  async function checkTermReqs() {
    if (tq.cur && !tq.busy) return dropDecided()
    if (!idle()) return
    const next = nextToAsk(termList(await termReqsNow(), deviceName, now()), tqDismissed)
    if (!next || !idle() || !openSheet(TERM_RECORD)) return
    Object.assign(tq, { cur: next, choice: null, error: '', sent: '', busy: false, lost: '' })
    setLeft(tq, next.secondsLeft)
    clearIntervalFn(tqTimer)
    tqTimer = setIntervalFn(() => { if (tq.left > 0) tq.left -= 1; else { tqDismissed.add(tq.cur?.id); leaveTerm() } }, 1000)
  }

  async function dropDecided() {
    if (!signedIn() || !visible()) return
    const id = tq.cur.id
    const raw = await termReqsNow()
    follow(tq, id, raw, termList(raw, deviceName, now()), leaveTerm)
  }

  const checkNext = () => { void checkSecrets(); void checkTermReqs() }
  function leave(st, close, record) {
    const shown = !!st.cur
    close()
    if (shown) afterSheet(record, checkNext)
  }
  const leaveSecret = () => leave(sec, secClose, SECRET_RECORD)
  const leaveTerm = () => leave(tq, tqClose, TERM_RECORD)

  const secOpenPage = async () => {
    const url = sec.cur?.link
    if (!url) return
    sec.openErr = ''
    sec.openErr = await openPage(url, SECRET_TEXT.openFail)
  }

  async function answerSecret(deny) {
    const cur = sec.cur
    if (!cur || sec.busy) return
    if (!deny) { const err = secretValidate(sec.secret); if (err) { sec.error = err; return } }
    sec.busy = true; sec.error = ''
    const value = deny ? null : sec.secret
    sec.secret = ''
    try { await askApi.secretReply(cur.id, value); if (sec.cur?.id === cur.id) leaveSecret() } catch (e) { answerFailed(sec, cur.id, e, secretErrorText(e)) }
  }

  async function decideTermReq(decision) {
    const cur = tq.cur
    if (!cur || tq.busy) return
    const args = decideArgs(cur, decision, tq.choice)
    if (!args) { tq.error = TERMREQ_TEXT.pickFirst; return }
    tq.busy = true; tq.error = ''
    try { await askApi.termReqDecide(args); if (tq.cur?.id === cur.id) leaveTerm() } catch (e) { answerFailed(tq, cur.id, e, termErrorText(e)) }
  }

  const laterSecret = () => { if (sec.cur) secDismissed.add(sec.cur.id); leaveSecret() }
  const laterTermReq = () => { if (tq.cur) tqDismissed.add(tq.cur.id); leaveTerm() }

  return {
    sec, tq, secCountdown, tqCountdown, secOpenPage, answerSecret, decideTermReq, laterSecret, laterTermReq,
    checkSecrets, checkTermReqs, secClose, tqClose, pollMs: { secret: SECRET_POLL_MS, term: TQ_POLL_MS },
  }
}
