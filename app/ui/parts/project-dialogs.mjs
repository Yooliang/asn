import { AsnDialog } from '../lib/core/dialog.mjs'
import { t } from '../lib/i18n/t.mjs'
import { winSize } from '../lib/core/win-size.mjs'
import { AsnActions, AsnButton, AsnNote, AsnStatus } from '../lib/core/ui-kit.mjs'
import { placeMenu } from '../lib/roster/menu-place.mjs'
import { MAX_PROJECT_NAME, NEW_PROJECT_KEY, removeProjectText } from '../lib/roster/projects.mjs'

const stepFocus = (buttons, now, key) => {
  const i = buttons.indexOf(now), last = buttons.length - 1
  if (key === 'Home') return buttons[0]
  if (key === 'End') return buttons[last]
  return key === 'ArrowDown' ? buttons[i >= last ? 0 : i + 1] : buttons[i <= 0 ? last : i - 1]
}

export const AsnProjectMenu = {
  name: 'AsnProjectMenu',
  props: {
    title: { type: String, default: '' },
    items: { type: Array, default: () => [] },
    radio: { type: Boolean, default: false },
    at: { type: Object, required: true },
  },
  emits: ['pick', 'close'],
  setup(props, { emit }) {
    const { nextTick, onBeforeUnmount, onMounted, reactive, ref } = globalThis.Vue
    const root = ref(null)
    const pos = reactive({ x: props.at.x, y: props.at.y })
    const back = document.activeElement
    const outside = e => { if (!root.value?.contains(e.target)) emit('close') }
    const blurred = () => emit('close')
    const onKey = e => {
      if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); emit('close'); return }
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
      e.preventDefault()
      stepFocus([...root.value.querySelectorAll('button')], document.activeElement, e.key)?.focus()
    }
    onMounted(async () => {
      document.addEventListener('pointerdown', outside, true)
      window.addEventListener('blur', blurred)
      await nextTick()
      const r = root.value?.getBoundingClientRect()
      if (!r) return
      Object.assign(pos, placeMenu(props.at, { w: r.width, h: r.height }, winSize()))
      ;(root.value.querySelector('[aria-checked="true"]') ?? root.value.querySelector('button'))?.focus()
    })
    onBeforeUnmount(() => {
      document.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('blur', blurred)
      if (root.value?.contains(document.activeElement) && back?.isConnected) back.focus?.()
    })
    return { root, pos, onKey, NEW_PROJECT_KEY }
  },
  template: `<ul class="av-menu buddy-menu asn-project-menu" ref="root" role="menu" :aria-label="title" :style="{ left: pos.x + 'px', top: pos.y + 'px' }" @click.stop @keydown="onKey">
    <li class="menu-title" role="presentation">{{ title }}</li>
    <li v-for="it in items" :key="it.key"><button type="button" :role="radio && it.key !== NEW_PROJECT_KEY ? 'menuitemradio' : 'menuitem'" :aria-checked="radio && it.key !== NEW_PROJECT_KEY ? (it.checked ? 'true' : 'false') : null" @click="$emit('pick', it.key)">{{ radio ? (it.checked ? '✓ ' : '　') : '' }}{{ it.label }}</button></li>
  </ul>`,
}

const DLG_TITLE = Object.freeze({ add: '新增專案', added: '新增專案', rename: '專案改名', remove: '刪除專案' })
const DLG_OK = Object.freeze({ add: '新增', rename: '儲存', remove: '刪除' })

export const AsnProjectDlg = {
  name: 'AsnProjectDlg',
  components: { AsnDialog, AsnActions, AsnButton, AsnNote, AsnStatus },
  props: { dlg: { type: Object, required: true }, layout: { type: String, default: 'split' } },
  emits: ['close', 'submit'],
  setup() {
    const typed = globalThis.Vue.ref(false)
    return { typed, DLG_TITLE, DLG_OK, MAX_PROJECT_NAME, removeProjectText, t }
  },
  template: `<asn-dialog :layout="layout" show-title :key="dlg.kind === 'added' ? 'done' : 'form'" :title="DLG_TITLE[dlg.kind]" :backdrop-close="layout !== 'stack' || !typed || dlg.kind === 'added'" @input="typed = true" :initial-focus="dlg.kind === 'added' ? '.partner-actions button' : 'input'" @close="$emit('close')">
    <p class="asn-lead" v-if="dlg.kind === 'remove'">{{ removeProjectText(dlg.name, dlg.count) }}</p>
    <p class="asn-lead" v-else-if="dlg.kind === 'added'" role="status">{{ t('project.added', { name: dlg.name }) }}</p>
    <label class="op-field" v-else>專案名字
      <input class="set-input" type="text" autocomplete="off" v-model="dlg.name" :aria-invalid="dlg.error ? 'true' : null" @keydown.enter="$event.isComposing || ($event.preventDefault(), $emit('submit'))">
    </label>
    <asn-note v-if="dlg.kind === 'add' || dlg.kind === 'rename'">最多 {{ MAX_PROJECT_NAME }} 個字，只有你自己看得到。</asn-note>
    <asn-status kind="fail" :text="dlg.error" v-if="dlg.error"></asn-status>
    <asn-actions class="partner-actions" v-if="dlg.kind === 'added'">
      <asn-button level="primary" @click="$event.detail > 1 || $emit('close')">{{ t('common.got_it') }}</asn-button>
    </asn-actions>
    <asn-actions class="partner-actions" v-else>
      <asn-button @click="$emit('close')">取消</asn-button>
      <asn-button v-if="dlg.kind === 'remove'" state="danger" @click="$emit('submit')">{{ DLG_OK.remove }}</asn-button>
      <asn-button v-else level="primary" @click="$emit('submit')">{{ DLG_OK[dlg.kind] }}</asn-button>
    </asn-actions>
  </asn-dialog>`,
}
