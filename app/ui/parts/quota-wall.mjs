import { AsnQuotaRing } from './quota-ring.mjs'
import { AsnQuotaWallDrawer } from './quota-wall-drawer.mjs'
import { useLayout } from './layout.mjs'
import { QUOTA_WALL_TEXT } from '../lib/account/quota-wall.mjs'
import { createQuotaDrawer } from '../lib/account/quota-drawer.mjs'
import { vendorIconSvg } from '../lib/roster/vendor-icons.mjs'

export const AsnQuotaWall = {
  name: 'AsnQuotaWall',
  components: { AsnQuotaRing, AsnQuotaWallDrawer },
  props: {
    cells: { type: Array, default: () => [] },
    layout: { type: String, default: 'split' },
    partnersOf: { type: Function, default: () => [] },
    drawer: { type: Object, default: null },
  },
  emits: ['partner'],
  setup(props, { emit }) {
    const { computed, watch, onBeforeUnmount } = globalThis.Vue
    const { lay } = useLayout(props)
    const own = props.drawer ?? createQuotaDrawer()
    const picked = computed(() => props.cells.find(c => c.key === own.st.key) ?? null)
    const partners = computed(() => (picked.value ? props.partnersOf(picked.value) : []))
    watch([() => own.st.key, () => props.cells, lay], () => { if (own.st.key && !picked.value) own.close() })
    watch(lay, () => own.close())
    onBeforeUnmount(() => own.close())
    const open = cell => own.open(cell.key)
    const pickPartner = p => own.choose(() => emit('partner', p.id))
    return { lay, picked, partners, open, pickPartner, close: () => own.close(), vendorIconSvg, T: QUOTA_WALL_TEXT }
  },
  template: `<section :class="['asn-qwall', lay]" :aria-label="T.group">
      <ul class="asn-qwall-legend"><li v-for="l in T.legend" :key="l.level" :class="'lv-' + l.level"><i aria-hidden="true"></i><b>{{ l.name }}</b><span>{{ l.range }}</span></li></ul>
      <ul class="asn-qwall-grid">
        <li v-for="c in cells" :key="c.key"><button type="button" :class="['asn-qcell', { 'is-blank': c.kind === 'blank', 'is-stale': c.stale }]" :data-cell="c.key" :aria-label="c.aria" :title="c.kind === 'blank' ? c.text : null" @click="open(c)">
          <span class="asn-qcell-head"><span class="asn-qcell-vi" aria-hidden="true" v-html="vendorIconSvg(c.vendor)"></span><b class="asn-qcell-name">{{ c.account }}</b></span>
          <asn-quota-ring :pct="c.pct" :level="c.level" :aria="c.aria"></asn-quota-ring>
          <small class="asn-qcell-why" v-if="c.kind === 'blank'">{{ c.text }}</small>
        </button></li>
      </ul>
      <asn-quota-wall-drawer :cell="picked" :partners="partners" @close="close" @pick="pickPartner"></asn-quota-wall-drawer>
    </section>`,
}
