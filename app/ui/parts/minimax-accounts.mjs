import { ADVANCED_TEXT } from '../lib/settings/advanced.mjs'
import { AsnButton, AsnNote, AsnStatus } from '../lib/core/ui-kit.mjs'
import { t } from '../lib/i18n/t.mjs'
import { AsnSettingRow, AsnSettingSection } from './setting-parts.mjs'

export const AsnMinimaxAccounts = {
  name: 'AsnMinimaxAccounts',
  components: { AsnButton, AsnNote, AsnSettingRow, AsnSettingSection, AsnStatus },
  props: { st: { type: Object, required: true }, busy: { type: Boolean, default: false } },
  emits: ['act'],
  setup(props, { emit }) {
    const { ref, watch } = globalThis.Vue
    const email = ref('')
    watch(() => props.st.needsEmail, () => { email.value = '' })
    const act = (op, value) => emit('act', op, value)
    const save = () => act('minimax-name', email.value)
    return { ADVANCED_TEXT, email, save, t }
  },
  template: `<asn-setting-section :title="ADVANCED_TEXT.accountHead" :aside="ADVANCED_TEXT.scopeLocal">
      <asn-setting-row v-if="st.needsEmail" :label="t('minimax_account.who')" :help="t('minimax_account.who_help')">
        <template #under>
          <form class="dv-mm" @submit.prevent="save">
            <input type="email" autocomplete="off" :placeholder="t('minimax_account.email')" :aria-label="t('minimax_account.email')" v-model="email" />
            <asn-button type="submit" level="primary" :disabled="busy || !email.trim()">{{ t('minimax_account.keep') }}</asn-button>
          </form>
        </template>
      </asn-setting-row>
      <asn-setting-row v-if="st.saved.length" :label="t('minimax_account.count', { count: st.saved.length })">
        <template #under><asn-note>{{ t('minimax_account.where') }}</asn-note></template>
      </asn-setting-row>
      <asn-note v-if="!st.needsEmail && !st.saved.some(a => a.current)">{{ st.renewing ? t('minimax_account.busy') : t('minimax_account.not_signed_in') }}</asn-note>
      <asn-status v-if="st.msg" :kind="st.failed ? 'fail' : 'ok'" :text="st.msg"></asn-status>
    </asn-setting-section>`,
}
