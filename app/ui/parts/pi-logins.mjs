import { AsnButton, AsnStatus } from '../lib/core/ui-kit.mjs'
import { PI_LOGIN_TEXT } from '../lib/account/pi-logins.mjs'

export const AsnPiLogins = {
  name: 'AsnPiLogins',
  components: { AsnButton, AsnStatus },
  props: { st: { type: Object, required: true }, away: { type: Boolean, default: false }, online: { type: Boolean, default: true } },
  emits: ['act'],
  setup(props, { emit }) {
    const { onMounted, onBeforeUnmount } = globalThis.Vue
    const act = (op, value) => emit('act', op, value)
    onMounted(() => act('pi-logins-read'))
    onBeforeUnmount(() => act('pi-logins-leave'))
    return { act, T: PI_LOGIN_TEXT }
  },
  template: `<section class="set-card" data-vendor="pi" :aria-label="T.title">
      <h3 class="set-h">{{ T.title }}</h3>
      <small>{{ away ? T.awayNote(st, online) : T.note }}</small>
      <ul class="dv-accts" v-if="st.rows.length && online">
        <li class="dv-acct" v-for="r in st.rows" :key="r.provider" :data-provider="r.provider" :data-state="r.state">
          <span class="dv-mail">{{ r.label }}</span>
          <span class="dv-side">
            <span :class="r.state === 'lost' ? 'asn-acct-lost' : ['dv-tag', r.state === 'in' ? 'on' : 'off']">{{ T.state[r.state] }}</span>
            <asn-button v-if="!away && (r.state === 'lost' || r.state === 'out')" :state="st.opening === r.provider ? 'busy' : ''" :disabled="!!st.opening" @click="act('pi-logins-open', r.provider)">{{ st.opening === r.provider ? T.opening : st.asked === r.provider && !st.error ? T.again : r.state === 'lost' ? T.relogin : T.login }}</asn-button>
          </span>
          <div class="dv-acctnotes dv-pilogin" v-if="r.partners.length || st.asked === r.provider">
            <small v-if="r.partners.length">{{ T.lost(r.partners.join('、')) }}</small>
            <asn-status kind="fail" v-if="st.asked === r.provider && st.error" :text="st.error"></asn-status>
            <template v-else-if="st.asked === r.provider">
              <small role="status">{{ T.steps(r.label) }}<template v-if="r.state === 'lost'">{{ T.afterLost }}</template></small>
              <asn-status v-if="r.state !== 'lost'" :kind="st.gaveUp ? 'warn' : 'busy'" :text="st.gaveUp ? T.gaveUp : T.watching"></asn-status>
            </template>
          </div>
        </li>
      </ul>
      <asn-status kind="fail" v-if="!away && st.failed && !st.reading" :text="T.failed"></asn-status>
      <small role="status" v-else-if="st.reading && !st.rows.length">{{ T.reading }}</small>
      <div class="dv-ibtns" v-if="!away"><asn-button :disabled="st.reading" @click="act('pi-logins-recheck')">{{ T.recheck }}</asn-button></div>
    </section>`,
}
