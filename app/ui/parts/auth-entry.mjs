import { AsnButton } from '../lib/core/ui-kit.mjs'
import { authEntryOf } from '../lib/account/auth-entry.mjs'

export const AsnAuthEntry = {
  name: 'AsnAuthEntry',
  components: { AsnButton },
  props: { kind: { type: String, default: 'new' }, dev: { type: Object, required: true }, account: { type: Object, default: null }, api: { type: Object, default: null } },
  emits: ['authorize'],
  setup(props, { emit }) {
    const { computed } = globalThis.Vue
    const entry = computed(() => authEntryOf(props.dev, { supported: props.api?.supported?.() === true, legacy: props.api?.legacy !== false, account: props.kind === 'row' ? props.account : null }))
    const press = () => {
      const e = entry.value
      const pick = { node: props.dev.key, label: props.dev.label, account: props.kind === 'row' ? props.account?.email ?? '' : '', route: e.route }
      emit('authorize', pick)
      if (e.route !== 'local') props.api?.authorize?.(pick)
    }
    return { entry, press }
  },
  template: `<span class="dv-auth-entry" v-if="entry.show" :data-kind="kind">
      <asn-button :disabled="!entry.enabled" :data-route="entry.route" @click="press">{{ entry.label }}</asn-button>
      <small v-if="entry.reason" role="status">{{ entry.reason }}</small>
    </span>`,
}
