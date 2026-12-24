import { t } from '../i18n/t.mjs'
import { AsnDialog } from '../core/dialog.mjs'
import { AsnActions, AsnButton, AsnNote, AsnStatus } from '../core/ui-kit.mjs'
import { copyManualCommand } from '../launch/model-switch.mjs'
import { hasCjk } from '../notice/plain-errors.mjs'
import { modernPageNames } from './partner-launch-ui.mjs'
import { partnerEngine } from './partner-ops.mjs'

export const TAKEOVER_API = 'asn:takeover-api'
export const TAKEOVER_LABEL = '接手'
export const TAKEOVER_TIP = '關掉原本的視窗，在 ASN 終端接回同一段對話'
export const TAKEOVER_NOTE = '移到 ASN 終端'
export const takeoverElsewhereText = () => t('takeover.elsewhere')
export const TAKEOVER_TEXT = Object.freeze({
  get checking() { return t('takeover.checking') },
  get busy() { return t('takeover.busy') },
  lead: name => t('takeover.lead', { name }),
  get points() { return [t('takeover.point_close_window'), t('takeover.point_reopen'), t('takeover.point_env'), t('takeover.point_background')] },
  get ok() { return t('takeover.ok') },
  get cancel() { return t('common.cancel') },
  get close() { return t('common.close') },
  get again() { return t('takeover.again') },
  done: name => t('takeover.done', { name }),
  get notExternal() { return t('takeover.not_external') },
  get unknown() { return t('takeover.unknown') },
  get failed() { return t('takeover.failed') },
  get copied() { return t('common.copied') },
  get copyCommand() { return t('takeover.copy_command') },
  get manualLabel() { return t('takeover.manual_label') },
  get manual() { return t('takeover.manual') },
})

const plain = (text, fallback) => (hasCjk(String(text ?? '')) ? modernPageNames(text) : fallback)

export async function askTakeover(api, partnerId, log = m => console.info('[ASN]', m)) {
  if (!partnerId || typeof api?.claudeTakeoverQuery !== 'function') return null
  try {
    const r = await api.claudeTakeoverQuery({ partner_id: partnerId })
    return typeof r?.external === 'boolean' ? r : null
  } catch (e) {
    log(`查能不能接手失敗：${e?.message ?? e}`)
    return null
  }
}

export async function runTakeover(api, partnerId, look, log = m => console.info('[ASN]', m)) {
  try {
    const r = await api.claudeTakeoverRun({ partner_id: partnerId, pid: look.pid, sessionId: look.sessionId })
    if (r?.ok === true) return { ok: true, reason: '', manual: '', note: plain(r.note, '') }
    log(`接手沒有完成（${r?.stage ?? '不明'}）：${r?.reason ?? ''}`)
    return { ok: false, reason: plain(r?.reason, TAKEOVER_TEXT.failed), manual: String(r?.manual ?? '') }
  } catch (e) {
    log(`接手失敗：${e?.message ?? e}`)
    return { ok: false, reason: plain(e?.message ?? e, TAKEOVER_TEXT.failed), manual: '' }
  }
}

export function createTakeoverDialog({ api, partnerId, state, log }) {
  async function check() {
    Object.assign(state, { phase: 'checking', reason: '', manual: '', note: '', copied: false })
    const look = await askTakeover(api, partnerId, log)
    state.look = look
    if (!look) Object.assign(state, { phase: 'blocked', reason: TAKEOVER_TEXT.unknown })
    else if (!look.external) Object.assign(state, { phase: 'blocked', reason: TAKEOVER_TEXT.notExternal })
    else if (!look.ok) Object.assign(state, { phase: 'blocked', reason: plain(look.reason, TAKEOVER_TEXT.unknown) })
    else state.phase = 'confirm'
  }
  async function submit() {
    if (state.phase !== 'confirm') return false
    state.phase = 'busy'
    const r = await runTakeover(api, partnerId, state.look, log)
    Object.assign(state, { phase: r.ok ? 'done' : 'failed', reason: r.reason, manual: r.manual, note: r.note ?? '' })
    return r.ok
  }
  return { check, submit }
}

export const initialTakeover = () => ({ phase: 'checking', look: null, reason: '', manual: '', note: '', copied: false })

export const TakeoverDialog = {
  name: 'TakeoverDialog',
  components: { AsnDialog, AsnActions, AsnButton, AsnNote, AsnStatus },
  props: { api: { type: Object, default: null }, partnerId: { type: String, required: true }, name: { type: String, default: '' } },
  emits: ['close', 'done'],
  setup(props, { emit }) {
    const { computed, inject, reactive, onMounted } = globalThis.Vue
    const api = props.api ?? inject(TAKEOVER_API, null)
    const st = reactive(initialTakeover())
    const flow = createTakeoverDialog({ api, partnerId: props.partnerId, state: st })
    const submit = async () => { if (await flow.submit()) emit('done', { partnerId: props.partnerId, text: TAKEOVER_TEXT.done(props.name) }) }
    const close = () => { if (st.phase !== 'busy') emit('close') }
    onMounted(() => void flow.check())
    const heading = computed(() => `${TAKEOVER_LABEL}「${props.name}」`)
    return { st, T: TAKEOVER_TEXT, heading, submit, close, check: flow.check, copy: () => copyManualCommand(st) }
  },
  template: `
<asn-dialog :title="heading" @close="close">
  <asn-status kind="busy" :text="T.checking" v-if="st.phase === 'checking'"></asn-status>
  <template v-else-if="st.phase === 'confirm'">
    <p class="asn-lead">{{ T.lead(name) }}</p>
    <ul class="model-points"><li v-for="p in T.points" :key="p">{{ p }}</li></ul>
  </template>
  <asn-status kind="busy" :text="T.busy" v-else-if="st.phase === 'busy'"></asn-status>
  <template v-else-if="st.phase === 'done'">
    <asn-status kind="ok" :text="T.done(name)"></asn-status>
    <asn-note v-if="st.note">{{ st.note }}</asn-note>
  </template>
  <asn-status kind="fail" :text="st.reason" v-else></asn-status>
  <template v-if="st.manual">
    <p class="asn-lead">{{ T.manual }}</p>
    <textarea class="model-manual" readonly rows="3" :value="st.manual" :aria-label="T.manualLabel"></textarea>
  </template>
  <asn-actions class="partner-actions">
    <asn-button v-if="st.manual" @click="copy">{{ st.copied ? T.copied : T.copyCommand }}</asn-button>
    <asn-button v-if="st.phase === 'blocked'" @click="check">{{ T.again }}</asn-button>
    <asn-button :disabled="st.phase === 'busy'" @click="close">{{ st.phase === 'confirm' || st.phase === 'busy' ? T.cancel : T.close }}</asn-button>
    <asn-button level="primary" v-if="st.phase === 'confirm'" @click="submit">{{ T.ok }}</asn-button>
  </asn-actions>
</asn-dialog>`,
}

export const showTakeoverElsewhere = (result, friend, selfNode) => result?.engine === 'claude' && result.opened_by === 'user' && friend?.node !== selfNode

export const TakeoverElsewhere = {
  name: 'TakeoverElsewhere',
  components: { AsnButton },
  setup: () => ({ TAKEOVER_LABEL, takeoverElsewhereText }),
  template: `
<div class="op-field">
  <asn-button :disabled="true" aria-describedby="takeover-elsewhere-why">{{ TAKEOVER_LABEL }}</asn-button>
  <small class="asn-why" id="takeover-elsewhere-why">{{ takeoverElsewhereText() }}</small>
</div>`,
}

export function createTakeoverLook({ api, friend, selfNode, active = () => true, ask = askTakeover }) {
  const { ref, watch } = globalThis.Vue
  const look = ref(null)
  let seq = 0
  let held = ''
  const target = () => {
    const f = friend()
    const own = f && !f.room && !f.pending && f.partnerId && f.node === selfNode() && f.status !== 'offline' && partnerEngine(f) === 'claude'
    return own ? f.partnerId : ''
  }
  async function refresh() {
    const id = target()
    const mine = ++seq
    if (id !== held) { held = id; look.value = null }
    if (!id || !active()) return
    const r = await ask(api, id)
    if (mine === seq) look.value = r
  }
  watch(() => [target(), friend()?.status, active()].join('\n'), () => void refresh(), { immediate: true })
  return { look, refresh }
}
