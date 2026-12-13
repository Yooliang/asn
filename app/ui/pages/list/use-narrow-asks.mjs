import { createReloginDrawer } from '../../lib/account/relogin-drawer.mjs'
import { SECRET_TEXT, createAskSheets } from '../../lib/notice/ask-sheets.mjs'
import { createNarrowSheetNav } from '../../lib/roster/narrow-sheet-nav.mjs'
import { bindSheetBack } from '../../lib/mobile/sheet-back.mjs'

export function useNarrowAsks({ history, addPopListener, reactive, enabled, askApi, accountAuth, verifyApi, openLink, notify, readClipboard, signedIn, visible, deviceName, bellTaps, onAuthorized, gates, setIntervalFn = setInterval, onVisible = () => {} }) {
  const sheet = createNarrowSheetNav({ history, reactive, gates })
  addPopListener(e => sheet.onPop(e.state))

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

  const asks = createAskSheets({
    reactive, askApi, signedIn, visible, deviceName, openPage, setIntervalFn,
    claims: r => reloginDrawer.claims(r),
    sheetOpen: () => sheet.nav.sheet !== '',
    openSheet: record => {
      if (sheet.nav.sheet) return false
      sheet.push(record)
      return true
    },
  })

  const relogin = bindSheetBack({ record: 'relogin', nav: sheet.nav, push: sheet.push, gate: sheet.gate, isOpen: () => reloginDrawer.state.active, onBack: () => reloginDrawer.dismiss() })
  bindSheetBack({ record: 'secret-ask', nav: sheet.nav, push: () => {}, gate: sheet.gate, isOpen: () => !!asks.sec.cur, onBack: () => asks.secClose() })
  bindSheetBack({ record: 'term-ask', nav: sheet.nav, push: () => {}, gate: sheet.gate, isOpen: () => !!asks.tq.cur, onBack: () => asks.tqClose() })

  const openRelogin = ({ node, label = '', account = '', route = '' } = {}) => {
    if (!enabled() || !relogin.open()) return
    void reloginDrawer.open(node, label || deviceName(node) || node, account, { route })
  }

  const checkAll = () => { void asks.checkSecrets(); void asks.checkTermReqs() }
  if (enabled()) {
    onVisible(() => { void reloginDrawer.tick(); void reloginDrawer.poll(); checkAll() })
    setIntervalFn(() => { void asks.checkSecrets() }, asks.pollMs.secret)
    setIntervalFn(() => { void asks.checkTermReqs() }, asks.pollMs.term)
    bellTaps.push(() => { void reloginDrawer.poll(); checkAll() })
  }

  return { nav: sheet.nav, reloginDrawer, openRelogin, ...asks, SECRET_TEXT }
}
