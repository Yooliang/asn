import { POLL_MS as SECRET_POLL_MS, TEXT as SECRET_TEXT, countdownText, errorText as secretErrorText, normalizeList as secretList, nextToAsk, secretError as secretValidate } from './secret-ask.mjs'
import { POLL_MS as TQ_POLL_MS, TEXT as TERMREQ_TEXT, decideArgs, errorText as termErrorText, normalizeList as termList } from '../term/term-ask.mjs'

export const SECRET_RECORD = 'secret-ask'
export const TERM_RECORD = 'term-ask'
export { SECRET_TEXT, TERMREQ_TEXT }

export function createAskSheets({ reactive, askApi, signedIn, visible, deviceName, claims = () => false, openPage, sheetOpen, openSheet, setIntervalFn = setInterval, clearIntervalFn = clearInterval }) {
  const { computed } = globalThis.Vue
  const sec = reactive({ cur: null, secret: '', error: '', busy: false, left: 0, openErr: '' })
  const tq = reactive({ cur: null, choice: null, error: '', busy: false, left: 0 })
  const secDismissed = new Set()
  const tqDismissed = new Set()
  let secTimer = null
  let tqTimer = null

  const secCountdown = computed(() => countdownText(sec.left))
  const tqCountdown = computed(() => countdownText(tq.left))
  const secClose = () => { clearIntervalFn(secTimer); secTimer = null; sec.secret = ''; sec.cur = null; sec.busy = false; sec.openErr = '' }
  const tqClose = () => { clearIntervalFn(tqTimer); tqTimer = null; tq.cur = null; tq.choice = null; tq.busy = false }

  const idle = () => !sec.busy && !tq.busy && !sec.cur && !tq.cur && !sheetOpen() && signedIn() && visible()

  async function checkSecrets() {
    if (sec.cur && !sec.busy) return dropAnswered()
    if (!idle()) return
    let list
    try { list = secretList(await askApi.secretPending()) } catch (e) { console.info('[ASN] 查密碼請求失敗，下一輪再查', String(e?.message ?? e)); return }
    const next = nextToAsk(list.filter(r => !claims(r)), secDismissed)
    if (!next || !idle() || !openSheet(SECRET_RECORD)) return
    Object.assign(sec, { cur: next, secret: '', error: '', busy: false, left: next.secondsLeft, openErr: '' })
    clearIntervalFn(secTimer)
    secTimer = setIntervalFn(() => { if (sec.left > 0) sec.left -= 1; else { secDismissed.add(sec.cur?.id); leaveSecret() } }, 1000)
  }

  async function dropAnswered() {
    if (!signedIn() || !visible()) return
    const id = sec.cur.id
    let raw
    try { raw = await askApi.secretPending() } catch (e) { console.info('[ASN] 查密碼請求失敗，下一輪再查', String(e?.message ?? e)); return }
    if (!Array.isArray(raw?.requests)) return
    if (sec.cur?.id === id && !sec.busy && !raw.requests.some(r => r?.id === id)) leaveSecret()
  }

  async function checkTermReqs() {
    if (tq.cur && !tq.busy) return dropDecided()
    if (!idle()) return
    let list
    try { list = termList(await askApi.termReqList(), deviceName) } catch (e) { console.info('[ASN] 查終端請求失敗，下一輪再查', String(e?.message ?? e)); return }
    const next = nextToAsk(list, tqDismissed)
    if (!next || !idle() || !openSheet(TERM_RECORD)) return
    Object.assign(tq, { cur: next, choice: null, error: '', busy: false, left: next.secondsLeft })
    clearIntervalFn(tqTimer)
    tqTimer = setIntervalFn(() => { if (tq.left > 0) tq.left -= 1; else { tqDismissed.add(tq.cur?.id); leaveTerm() } }, 1000)
  }

  async function dropDecided() {
    if (!signedIn() || !visible()) return
    const id = tq.cur.id
    let raw
    try { raw = await askApi.termReqList() } catch (e) { console.info('[ASN] 查終端請求失敗，下一輪再查', String(e?.message ?? e)); return }
    if (!Array.isArray(raw?.requests)) return
    if (tq.cur?.id === id && !tq.busy && !raw.requests.some(r => r?.id === id)) leaveTerm()
  }

  const leaveSecret = secClose
  const leaveTerm = tqClose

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
    try { await askApi.secretReply(cur.id, value); leaveSecret() } catch (e) { sec.error = secretErrorText(e); sec.busy = false }
  }

  async function decideTermReq(decision) {
    const cur = tq.cur
    if (!cur || tq.busy) return
    const args = decideArgs(cur, decision, tq.choice)
    if (!args) { tq.error = TERMREQ_TEXT.pickFirst; return }
    tq.busy = true; tq.error = ''
    try { await askApi.termReqDecide(args); leaveTerm() } catch (e) { tq.error = termErrorText(e); tq.busy = false }
  }

  const laterSecret = () => { if (sec.cur) secDismissed.add(sec.cur.id); leaveSecret() }
  const laterTermReq = () => { if (tq.cur) tqDismissed.add(tq.cur.id); leaveTerm() }

  return {
    sec, tq, secCountdown, tqCountdown, secOpenPage, answerSecret, decideTermReq, laterSecret, laterTermReq,
    checkSecrets, checkTermReqs, secClose, tqClose, pollMs: { secret: SECRET_POLL_MS, term: TQ_POLL_MS },
  }
}
