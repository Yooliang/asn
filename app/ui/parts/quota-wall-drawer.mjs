import { AsnDialog } from '../lib/core/dialog.mjs'
import { AsnButton } from '../lib/core/ui-kit.mjs'
import { QUOTA_WALL_TEXT } from '../lib/account/quota-wall.mjs'
import { vendorIconSvg } from '../lib/roster/vendor-icons.mjs'

export const AsnQuotaWallDrawer = {
  name: 'AsnQuotaWallDrawer',
  components: { AsnButton, AsnDialog },
  props: {
    cell: { type: Object, default: null },
    partners: { type: Array, default: () => [] },
  },
  emits: ['close', 'pick'],
  setup: () => ({ T: QUOTA_WALL_TEXT, vendorIconSvg }),
  template: `<asn-dialog v-if="cell" layout="stack" class="asn-qdrawer" :title="T.drawerTitle" @close="$emit('close')">
      <h2 class="m-ops-h">{{ T.drawerTitle }}</h2>
      <div class="asn-qd-who"><span class="asn-qcell-vi" aria-hidden="true" v-html="vendorIconSvg(cell.vendor)"></span><b class="asn-qd-account">{{ cell.account }}</b><span class="asn-qd-remain" v-if="cell.pct !== null">{{ T.remain(cell.pct) }}</span></div>
      <ul class="asn-qd-list" v-if="partners.length"><li v-for="p in partners" :key="p.id"><button type="button" class="asn-qd-partner" :data-partner="p.id" @click="$emit('pick', p)"><span class="asn-qd-name">{{ p.name }}</span><small class="asn-qd-device" v-if="p.device">{{ T.on(p.device) }}</small></button></li></ul>
      <p class="asn-qd-empty" v-else>{{ T.noPartners }}</p>
      <asn-button class="m-ops-cancel" @click="$emit('close')">{{ T.close }}</asn-button>
  </asn-dialog>`,
}
