import { afterSheetRecord, bindSheetBack } from '../../lib/mobile/sheet-back.mjs'
import { createQuotaDrawer } from '../../lib/account/quota-drawer.mjs'

export const useQuotaWall = sheetNav => createQuotaDrawer({
  bind: ({ isOpen, onBack }) => bindSheetBack({ record: 'quota-wall', nav: sheetNav.nav, push: sheetNav.push, gate: sheetNav.gate, isOpen, onBack }),
  afterRecord: run => afterSheetRecord(sheetNav.nav, 'quota-wall', run),
})
