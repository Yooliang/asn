import { t } from '../i18n/t.mjs'
import { AsnDialog } from '../core/dialog.mjs'
import { AsnActions, AsnButton, AsnNote, AsnStatus } from '../core/ui-kit.mjs'
import { PICK_TEXT, nowText, pickChange, pickModel, pickSections, pickText, pickVersion, startPick } from './model-choices.mjs'
import { copyManualCommand, modelRecord, submitSwitch } from './model-switch.mjs'

const LONG_NAME = 24
const WIDE_NAME = 12
const PHONE_NAME = 8
const TAG_ROOM = 2

export function pickColumns(section, layout) {
  if (section.key === 'effort') return section.items.length > 5 ? 4 : section.items.length
  const longest = Math.max(...section.items.map(i => i.label.length))
  if (longest > LONG_NAME) return 1
  if (longest > WIDE_NAME) return 2
  if (layout === 'stack' && Math.max(...section.items.map(i => i.label.length + (i.tag ? TAG_ROOM : 0))) > PHONE_NAME) return 2
  if (section.items.length !== 4) return 3
  return layout === 'stack' ? 2 : 4
}

export const AsnModelPicker = {
  name: 'AsnModelPicker',
  components: { AsnDialog, AsnActions, AsnButton, AsnNote, AsnStatus },
  props: {
    friend: { type: Object, required: true },
    switcher: { type: Object, required: true },
    layout: { type: String, default: 'split' },
    onRecord: { type: Function, default: null },
  },
  emits: ['close', 'busy', 'run'],
  setup(props, { emit }) {
    const { ref, reactive, computed, nextTick, onMounted, onBeforeUnmount, watch } = globalThis.Vue
    const name = props.friend.agent || props.friend.nick || ''
    const gone = new AbortController()
    const found = ref(null)
    const sel = ref(null)
    const outcome = ref(null)
    const run = reactive({ busy: false, done: '', error: '', manual: '', copied: false })
    const choices = computed(() => found.value?.choices ?? null)
    const change = computed(() => (choices.value ? pickChange(choices.value, sel.value) : {}))
    const same = computed(() => !Object.keys(change.value).length)
    const wrong = computed(() => (choices.value?.typed && sel.value.model ? choices.value.typed.problem(sel.value.model) : ''))
    const sections = computed(() => pickSections(choices.value, sel.value).map(s => ({ ...s, columns: pickColumns(s, props.layout) })))
    async function load(force = false) {
      found.value = null
      const st = await props.switcher.query(props.friend, { signal: gone.signal, force })
      if (gone.signal.aborted) return
      if (st.state === 'none') console.info('[ASN] no window to switch the model in', st.reason)
      if (st.choices) sel.value = startPick(st.choices)
      found.value = st
    }
    function pick(key, id) {
      if (run.busy) return
      const by = { model: pickModel, version: pickVersion }[key]
      sel.value = by ? by(choices.value, sel.value, id) : { ...sel.value, [key]: id }
      if (props.layout === 'stack') void nextTick(() => outcome.value?.scrollIntoView?.({ block: 'center' }))
    }
    async function submit() {
      if (same.value || wrong.value || found.value.state !== 'ready') return
      if (props.switcher.request) { emit('run', props.switcher.request(change.value)); emit('close'); return }
      const st = found.value, friendId = props.friend.id, want = { ...change.value, label: pickText(choices.value, sel.value) }
      await submitSwitch(run, () => props.switcher.run(st, want), r => props.onRecord?.({ friendId, ...modelRecord(name, r) }))
    }
    watch(() => run.busy, on => emit('busy', on), { flush: 'sync' })
    onMounted(() => load())
    onBeforeUnmount(() => gone.abort())
    return { t, T: PICK_TEXT, name, found, sel, outcome, run, choices, same, wrong, sections, load, pick, submit, nowText, pickText, copy: () => copyManualCommand(run) }
  },
  template: `<asn-dialog :layout="layout" :class="layout === 'stack' ? 'm-body' : ''" :title="T.title" :busy="run.busy" @close="!run.busy && $emit('close')">
    <h2 v-if="layout === 'stack'" class="m-ops-h">{{ T.title }}</h2>
    <asn-status kind="busy" :text="t('model.checking')" v-if="!found"></asn-status>
    <template v-else-if="run.busy || run.done || run.error">
      <asn-status kind="busy" :text="choices.busy" v-if="run.busy"></asn-status>
      <asn-status kind="ok" :text="run.done" v-if="run.done"></asn-status>
      <asn-status kind="fail" :text="run.error" v-if="run.error"></asn-status>
      <template v-if="run.manual">
        <asn-note>{{ t('model.manual_hint') }}</asn-note>
        <textarea class="model-manual" readonly rows="3" :value="run.manual" :aria-label="t('model.manual_label')"></textarea>
      </template>
    </template>
    <template v-else>
      <asn-note v-if="choices">{{ t('model.now_is', { name }) }} <strong>{{ nowText(choices) }}</strong></asn-note>
      <asn-note kind="warn" v-if="found.reason" :action-label="t('model.again')" @action="load(true)">{{ found.reason }}</asn-note>
      <template v-if="choices">
        <label class="op-field" v-if="choices.typed">{{ T.model }}
          <input class="set-input" type="text" v-model.trim="sel.model" maxlength="101" autocomplete="off" autocapitalize="off" spellcheck="false" :placeholder="choices.typed.placeholder" :aria-label="T.model" @keydown.enter.prevent="submit">
        </label>
        <asn-note v-if="choices.typed?.note">{{ choices.typed.note }}</asn-note>
        <div class="mp-sec" v-for="s in sections" :key="s.key" role="group" :aria-label="s.label" :data-pick="s.key">
          <div class="mp-name" aria-hidden="true">{{ s.label }}</div>
          <div class="mp-grid" :style="{ '--mp-columns': s.columns }"><asn-button v-for="i in s.items" :key="i.id" :class="{ 'is-on': i.on }" :aria-pressed="i.on ? 'true' : 'false'" :data-value="i.id" @click="pick(s.key, i.id)">{{ i.label }}<small v-if="i.tag">{{ i.tag }}</small></asn-button></div>
          <asn-note v-if="s.note">{{ s.note }}</asn-note>
        </div>
        <div class="mp-next" ref="outcome" role="status"><b>{{ same ? T.same : wrong || t('model.switch_to', { pick: pickText(choices, sel) }) }}</b><asn-note>{{ same ? T.sameHint : wrong ? '' : choices.effect }}</asn-note></div>
      </template>
    </template>
    <asn-actions class="partner-actions">
      <asn-button v-if="run.manual" @click="copy">{{ run.copied ? t('model.copied') : t('model.copy') }}</asn-button>
      <asn-button :disabled="run.busy" @click="$emit('close')">{{ run.done || run.error || (found && !choices) ? t('model.close') : t('common.cancel') }}</asn-button>
      <asn-button level="primary" v-if="choices && !run.done && !run.error" :disabled="run.busy || same || Boolean(wrong) || found.state !== 'ready'" @click="submit">{{ t('model.go') }}</asn-button>
    </asn-actions>
  </asn-dialog>`,
}
