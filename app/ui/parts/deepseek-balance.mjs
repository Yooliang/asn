import { AsnButton, AsnStatus } from '../lib/core/ui-kit.mjs'
import { t } from '../lib/i18n/t.mjs'
import { formatCheckTime } from '../lib/update/update.mjs'
import { QUOTA_TEXT } from '../lib/account/quota-readers.mjs'
import { amountsText, failText, balanceStale } from '../lib/account/deepseek-balance.mjs'

export const AsnDeepseekBalance = {
  name: 'AsnDeepseekBalance',
  components: { AsnButton, AsnStatus },
  props: { st: { type: Object, required: true } },
  emits: ['act'],
  setup(props, { emit }) {
    const { ref, watch, onMounted } = globalThis.Vue
    const act = (op, value) => emit('act', op, value)
    const open = ref(false)
    const key = ref('')
    const save = () => act('deepseek-key-save', key.value)
    watch(() => props.st.hasKey, () => { key.value = ''; open.value = false })
    onMounted(() => { if (balanceStale(props.st)) act('deepseek-balance-read') })
    return { act, t, QUOTA_TEXT, open, key, save, amountsText, failText, formatCheckTime }
  },
  template: `<li class="dv-qrow" data-reader="deepseek">
      <span class="dv-qname"><b>{{ t('deepseek.title') }}</b>
        <small v-if="!st.supported">{{ QUOTA_TEXT.minimaxUnsupported }}</small>
        <template v-else>
          <small v-if="!st.hasKey">{{ t('deepseek.note') }}</small>
          <template v-if="st.balance">
            <span data-balance>{{ t('deepseek.left', { amounts: amountsText(st.balance) }) }}</span>
            <small>{{ t('deepseek.read_at', { time: formatCheckTime(st.balance.readAt) }) }}</small>
            <asn-status kind="warn" v-if="!st.balance.usable" :text="t('deepseek.used_up')"></asn-status>
          </template>
          <small role="status" v-if="st.busy">{{ t('deepseek.reading') }}</small>
          <asn-status kind="fail" v-else-if="st.failure" :text="failText(st.failure)"></asn-status>
          <asn-status :kind="st.noteFail ? 'fail' : 'ok'" v-if="st.note" :text="st.note"></asn-status>
          <span class="dv-ibtns" v-if="st.hasKey">
            <asn-button :disabled="st.busy" @click="act('deepseek-balance-read')">{{ t('deepseek.read_again') }}</asn-button>
            <asn-button state="danger" :disabled="st.busy" @click="act('deepseek-key-remove')">{{ st.confirm ? t('deepseek.key_remove_confirm') : t('deepseek.key_remove') }}</asn-button>
          </span>
          <form class="dv-mm" v-if="!st.hasKey && open" @submit.prevent="save">
            <input type="password" autocomplete="off" :placeholder="t('deepseek.key_field')" :aria-label="t('deepseek.key_field')" v-model="key" />
            <asn-button type="submit" :disabled="st.busy">{{ t('deepseek.key_save') }}</asn-button>
          </form>
        </template></span>
      <asn-button class="dv-qbtn" v-if="st.supported && !st.hasKey && !open" :disabled="st.busy" @click="open = true">{{ t('deepseek.key_open') }}</asn-button>
    </li>`,
}
