import { AsnButton, AsnNote, AsnStatus } from '../lib/core/ui-kit.mjs'
import { AsnText } from './setting-parts.mjs'
import { AsnLoginShell } from './login-shell.mjs'
import { errorText } from '../lib/account/login.mjs'
import { LOCK_TITLE } from '../lib/web/web-login.mjs'
import { PIN_DIGITS, PIN_TEXT, pinDigits, pinField, waitText } from '../lib/web/web-pin.mjs'
import { sinceMs } from '../lib/core/paced-query.mjs'

const PIN_GATE_TEXT = Object.freeze({
  create: { title: '建立 PIN', sub: '畫面鎖住時，用這 6 位數字打開。換瀏覽器登入，也是輸入這一組。', button: '建立' },
  enter: { title: LOCK_TITLE, sub: '輸入 PIN 就能接著用，夥伴照常工作。', button: '解鎖' },
  forgot: { title: '設新的 PIN', sub: '設好後，其他瀏覽器會鎖住，用新的這一組打開。', button: '儲存' },
  help: '忘記 PIN，重新登入就能設一組新的。',
})

export const AsnWebPinGate = {
  name: 'AsnWebPinGate',
  components: { AsnLoginShell, AsnButton, AsnNote, AsnStatus, AsnText },
  props: {
    kind: { type: String, required: true },
    seconds: { type: Number, default: 0 },
    save: { type: Function, required: true },
    open: { type: Function, required: true },
    forget: { type: Function, required: true },
    leave: { type: Function, required: true },
  },
  setup(props) {
    const { computed, nextTick, onBeforeUnmount, onMounted, ref } = globalThis.Vue
    const kind = ref(props.kind === 'wait' ? 'enter' : props.kind), pin = ref(''), again = ref(''), busy = ref(false), error = ref(''), box = ref(null)
    const held = ref({ at: 0, ms: 0 }), now = ref(Date.now())
    const holdFor = seconds => { now.value = Date.now(); held.value = { at: now.value, ms: seconds * 1000 } }
    const left = computed(() => held.value.ms - sinceMs(held.value.at, now.value))
    if (props.kind === 'wait') holdFor(props.seconds || 60)
    const waiting = computed(() => left.value > 0)
    const timer = setInterval(() => { now.value = Date.now() }, 1000)
    timer.unref?.()
    const text = computed(() => PIN_GATE_TEXT[kind.value])
    const creating = computed(() => kind.value !== 'enter')
    const ready = computed(() => !busy.value && !waiting.value && pin.value.length === PIN_DIGITS && (!creating.value || again.value.length === PIN_DIGITS))
    const focus = () => { void nextTick(() => inputs()[0]?.focus()) }
    const clear = () => { pin.value = ''; again.value = ''; focus() }
    const run = async work => {
      busy.value = true; error.value = ''
      let known
      try { known = await work() } catch (e) { known = { text: errorText(e) } }
      if (!known) return
      if (known.kind === 'wait') holdFor(known.seconds)
      else if (known.kind) kind.value = known.kind
      error.value = known.text ?? ''
      busy.value = false
      clear()
    }
    const submit = async () => {
      if (!ready.value) return
      if (!creating.value) { await run(() => props.open(pin.value)); return }
      if (pin.value !== again.value) { error.value = PIN_TEXT.mismatch; clear(); return }
      await run(() => props.save(pin.value))
    }
    const inputs = () => [...(box.value?.querySelectorAll('input') ?? [])]
    const type = (at, value) => {
      const to = at ? again : pin
      to.value = pinDigits(value)
      const field = inputs()[at]
      if (field && field.value !== to.value) field.value = to.value
      if (to.value.length < PIN_DIGITS || busy.value) return
      if (!creating.value) void nextTick(submit)
      else if (!at && again.value === '') inputs()[1]?.focus()
    }
    const leave = () => run(() => props.leave()), forget = () => run(() => props.forget())
    onMounted(focus)
    onBeforeUnmount(() => clearInterval(timer))
    return { PIN_GATE_TEXT, PIN_DIGITS, mask: pinField(), text, creating, pin, again, busy, error, box, waiting, waitLine: computed(() => waitText(left.value / 1000)), ready, submit, type, forget, leave }
  },
  template: `<asn-login-shell :heading="text.title">
    <p class="login-sub">{{ text.sub }}</p>
    <asn-status kind="fail" v-if="waiting || error" role="alert" :text="waiting ? waitLine : error"></asn-status>
    <div ref="box" class="login-pin">
      <asn-text v-bind="mask" inputmode="numeric" enterkeyhint="go" autocomplete="off" :maxlength="PIN_DIGITS" :model-value="pin" :disabled="busy || waiting" label="PIN" :placeholder="PIN_DIGITS + ' 位數字'" @update:model-value="type(0, $event)" @keydown.enter="submit"></asn-text>
      <asn-text v-if="creating" v-bind="mask" inputmode="numeric" enterkeyhint="go" autocomplete="off" :maxlength="PIN_DIGITS" :model-value="again" :disabled="busy || waiting" label="再輸入一次 PIN" placeholder="再輸入一次" @update:model-value="type(1, $event)" @keydown.enter="submit"></asn-text>
    </div>
    <asn-button class="login-btn" level="primary" :disabled="!ready" @click="submit">{{ text.button }}</asn-button>
    <template v-if="!creating">
      <asn-note>{{ PIN_GATE_TEXT.help }}</asn-note>
      <asn-button class="login-btn" :disabled="busy" @click="forget">忘記 PIN</asn-button>
    </template>
    <asn-button class="login-btn" :disabled="busy" @click="leave">登出</asn-button>
  </asn-login-shell>`,
}
