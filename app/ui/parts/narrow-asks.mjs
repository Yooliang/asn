import { AsnReloginDrawer } from './relogin-drawer.mjs'
import { AsnSecretSheet } from './secret-sheet.mjs'
import { AsnTermReqSheet } from './term-req-sheet.mjs'

export const AsnNarrowAsks = {
  name: 'AsnNarrowAsks',
  components: { AsnReloginDrawer, AsnSecretSheet, AsnTermReqSheet },
  props: { asks: { type: Object, required: true } },
  template: `<asn-relogin-drawer :flow="asks.reloginDrawer"></asn-relogin-drawer>
  <asn-secret-sheet :flow="asks"></asn-secret-sheet>
  <asn-term-req-sheet :flow="asks"></asn-term-req-sheet>`,
}
