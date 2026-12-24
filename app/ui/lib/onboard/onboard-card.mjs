import { t } from '../i18n/t.mjs'
import { STEP_ACCOUNT, STEP_DEVICE, TEXT, checkName, stepLabel } from './onboard.mjs'
import { AsnButton, AsnNote, AsnStatus } from '../core/ui-kit.mjs'

export const OnboardCard = {
  components: { AsnButton, AsnNote, AsnStatus },
  props: {
    steps: { type: Array, required: true },
    deviceDefault: { type: String, default: '' },
    api: { type: Object, required: true },   // { setAccountName(name), setDeviceName(name) }
    mobile: { type: Boolean, default: false },
  },
  emits: ['done'],
  setup(props, { emit }) {
    const { ref, computed } = globalThis.Vue
    const idx = ref(0), busy = ref(false), error = ref(''), note = ref('')
    const accountText = ref(''), deviceText = ref(props.deviceDefault)
    const step = computed(() => props.steps[idx.value])
    const last = computed(() => idx.value >= props.steps.length - 1)
    const head = computed(() => (step.value === STEP_ACCOUNT ? TEXT.accountHead : TEXT.deviceHead))
    const hint = computed(() => (step.value === STEP_ACCOUNT ? TEXT.accountHint : TEXT.deviceHint))
    const progress = computed(() => stepLabel(props.steps, step.value))
    const submit = async () => {
      if (busy.value) return
      const c = checkName(step.value === STEP_ACCOUNT ? accountText.value : deviceText.value)
      if (!c.ok) { error.value = c.error; return }
      busy.value = true; error.value = ''
      try {
        if (step.value === STEP_ACCOUNT) await props.api.setAccountName(c.name)
        else {
          const r = await props.api.setDeviceName(c.name)
          // 連不上後台：名字先存在這台，說一聲再往下走（不卡住）
          if (r && r.deferred === true && r.note) { note.value = r.note; await new Promise(res => setTimeout(res, 1800)) }
        }
        if (last.value) { emit('done'); return }
        idx.value += 1
      } catch (e) { error.value = String(e?.message ?? e) || t('onboard.save_failed') } finally { busy.value = false }
    }
    return { TEXT, STEP_ACCOUNT, STEP_DEVICE, step, last, head, hint, progress, accountText, deviceText, busy, error, note, submit, t }
  },
  template: `<form class="onboard-form" @submit.prevent="submit" novalidate>
      <asn-note class="onboard-progress" v-if="progress">{{ progress }}</asn-note>
      <label class="onboard-field"><b>{{ head }}</b>
        <input v-if="step === STEP_ACCOUNT" class="set-input" v-model="accountText" maxlength="40" autocomplete="off" enterkeyhint="done" :disabled="busy" :aria-label="t('onboard.account_name')">
        <input v-else class="set-input" v-model="deviceText" maxlength="40" autocomplete="off" enterkeyhint="done" :disabled="busy" :aria-label="t('onboard.device_name')">
      </label>
      <asn-note>{{ hint }}</asn-note>
      <asn-note v-if="note">{{ note }}</asn-note>
      <asn-status kind="fail" v-if="error" role="alert" :text="error"></asn-status>
      <asn-button type="submit" level="primary" :disabled="busy">{{ busy ? TEXT.saving : (last ? TEXT.done : TEXT.next) }}</asn-button>
      <asn-note v-if="last">{{ TEXT.settingsNote }}</asn-note>
    </form>`,
}
