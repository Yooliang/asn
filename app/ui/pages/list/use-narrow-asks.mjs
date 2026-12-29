import { createReloginDrawer } from '../../lib/account/relogin-drawer.mjs'
import { SECRET_TEXT, createAskSheets } from '../../lib/notice/ask-sheets.mjs'
import { afterSheetRecord, bindSheetBack } from '../../lib/mobile/sheet-back.mjs'
import { sinceMs } from '../../lib/core/paced-query.mjs'

export function useNarrowAsks({ reactive, enabled, drawerEnabled = enabled, askApi,accountAuth, verifyApi, openLink, notify, readClipboard, signedIn, visible, deviceName, realLabel = () => '', bellTaps, onAuthorized, sheetNav, setIntervalFn = setInterval, onVisible = () => {}, pace = null, now = () => Date.now() }) {
  const sheet = sheetNav

  const openPage = async (url, failText) => {
    try { await openLink(url); return '' } catch (e) { console.info('[ASN] 開啟登入頁失敗', String(e?.message ?? e).split(url).join('（網址略）')); return failText }
  }

  const reloginDrawer = createReloginDrawer({
    authApi: accountAuth, verifyApi, reactive, notify,
    openPage: url => openPage(url, SECRET_TEXT.openFail),
    readClipboard,
    onAuthorized,
    setIntervalFn,
  })

  const owed = { secret: false, term: false }
  const settled = (key, call) => async (...args) => { const got = await call(...args); owed[key] = false; return got }
  const askedApi = askApi && { ...askApi, secretPending: settled('secret', (...a) => askApi.secretPending(...a)), termReqList: settled('term', (...a) => askApi.termReqList(...a)) }
  const asks = createAskSheets({
    reactive, askApi: askedApi, signedIn, visible, deviceName, openPage, setIntervalFn,
    claims: r => reloginDrawer.claims(r),
    sheetOpen: () => sheet.nav.sheet !== '',
    afterSheet: (record, run) => afterSheetRecord(sheet.nav, record, run),
    openSheet: record => {
      if (sheet.nav.sheet) return false
      return sheet.push(record) !== false
    },
  })

  const relogin = bindSheetBack({ record: 'relogin', nav: sheet.nav, push: sheet.push, gate: sheet.gate, isOpen: () => reloginDrawer.state.active, onBack: () => reloginDrawer.dismiss() })
  bindSheetBack({ record: 'secret-ask', nav: sheet.nav, push: () => {}, gate: sheet.gate, isOpen: () => !!asks.sec.cur, onBack: () => asks.laterSecret() })
  bindSheetBack({ record: 'term-ask', nav: sheet.nav, push: () => {}, gate: sheet.gate, isOpen: () => !!asks.tq.cur, onBack: () => asks.laterTermReq() })

  const openRelogin = ({ node, label = '', account = '', route = '' } = {}) => {
    if (!drawerEnabled()) return
    const show = () => void reloginDrawer.open(node, label || deviceName(node) || node, account, { route, realLabel: realLabel(node) })
    if (!relogin.openSoon(show) && !sheet.nav.sheet && !sheet.gate.busy()) show()
  }

  const checkAll = () => { void asks.checkSecrets(); void asks.checkTermReqs() }
  if (drawerEnabled()) {
    onVisible(() => { void reloginDrawer.tick(); void reloginDrawer.poll() })
    bellTaps.push(() => { void reloginDrawer.poll() })
  }
  if (enabled()) {
    onVisible(checkAll)
    const due = (open, ms) => { let at = -Infinity; return () => { const t = now(); if (pace?.resuming() && !open() && sinceMs(at, t) < pace.floor(ms)) return false; at = t; return true } }
    const secretDue = due(() => !!asks.sec.cur || owed.secret, asks.pollMs.secret), termDue = due(() => !!asks.tq.cur || owed.term, asks.pollMs.term)
    setIntervalFn(() => { if (secretDue()) void asks.checkSecrets() }, asks.pollMs.secret)
    setIntervalFn(() => { if (termDue()) void asks.checkTermReqs() }, asks.pollMs.term)
    pace?.onChanged('secret_req', () => { owed.secret = true; void asks.checkSecrets() })
    pace?.onChanged('term_req', () => { owed.term = true; void asks.checkTermReqs() })
    bellTaps.push(checkAll)
  }

  return { nav: sheet.nav, reloginDrawer, openRelogin, ...asks, SECRET_TEXT }
}
