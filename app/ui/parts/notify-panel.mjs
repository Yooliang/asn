import { t } from '../lib/i18n/t.mjs'
import { NOTIFY_ITEMS } from '../lib/settings/prefs.mjs'
import { PUSH_TEXT } from '../lib/mobile/mobile-push.mjs'
import { BROWSER_NOTIFY_TEXT } from '../lib/notice/browser-notify.mjs'
import { useLayout } from './layout.mjs'
import { AsnSettingRow, AsnSettingSection, AsnToggle } from './setting-parts.mjs'

export const NOTIFY_LAYOUTS = Object.freeze(['split', 'stack'])
export const BROWSER_NOTIFY_KEY_ITEM = 'browserNotify'
export const notifySectionTitle = () => t('notify_panel.title')
export const NOTIFY_HELP = Object.freeze({ get toast() { return t('notify_panel.toast_help') } })

const VIBRATE_ITEMS = [
  { key: 'vibrateNudge', get label() { return t('notify_panel.vibrate_nudge') } },
  { key: 'vibrateMsg', get label() { return t('notify_panel.vibrate_message') } },
]

export function notifyItems(caps) {
  const out = []
  if (caps?.push === true) out.push({ kind: 'push', key: 'push', label: PUSH_TEXT.label, token: 'prefs.push' })
  for (const i of NOTIFY_ITEMS) if (caps?.[i.key === 'toast' ? 'desktopToast' : 'notifySound'] === true) out.push({ kind: 'toggle', key: i.key, label: i.label, help: NOTIFY_HELP[i.key] ?? '', token: 'notify' })
  if (caps?.browserNotify === true) out.push({ kind: 'browser', key: BROWSER_NOTIFY_KEY_ITEM, label: BROWSER_NOTIFY_TEXT.label, help: BROWSER_NOTIFY_TEXT.help, token: 'browser-notify' })
  if (caps?.vibrate === true) for (const i of VIBRATE_ITEMS) out.push({ kind: 'toggle', key: i.key, label: i.label, token: `prefs.${i.key}` })
  return out
}

export const AsnNotifyPanel = {
  name: 'AsnNotifyPanel',
  components: { AsnSettingRow, AsnSettingSection, AsnToggle },
  props: {
    items: { type: Array, default: () => [] },
    values: { type: Object, default: () => ({}) },
    push: { type: Object, default: () => ({ show: false }) },
    browser: { type: Object, default: () => ({ checked: false, note: '' }) },
    layout: { type: String, default: 'split' },
  },
  emits: ['toggle', 'push', 'browser'],
  setup(props) {
    const { computed } = globalThis.Vue
    const { lay } = useLayout(props)
    const rows = computed(() => props.items.filter(i => i.kind === 'toggle' || i.kind === 'browser' || (i.kind === 'push' && props.push?.show)))
    const helpOf = i => (i.kind === 'push' ? props.push?.note ?? '' : i.help ?? '')
    return { lay, rows, helpOf, notifySectionTitle }
  },
  template: `<div class="asn-notify-card" :class="lay">
    <asn-setting-section v-if="rows.length" :title="notifySectionTitle()">
      <asn-setting-row v-for="i in rows" :key="i.key" :label="i.label" :help="helpOf(i)">
        <asn-toggle v-if="i.kind === 'push'" class="asn-notify-push" :model-value="!!push.checked" :aria-label="i.label" @change="v => $emit('push', v)"></asn-toggle>
        <asn-toggle v-else-if="i.kind === 'browser'" class="asn-notify-browser" :class="lay" :model-value="!!browser.checked" :aria-label="i.label" @change="v => $emit('browser', v)"></asn-toggle>
        <asn-toggle v-else class="asn-notify-item" :class="lay" :model-value="!!values[i.key]" :aria-label="i.label" @change="v => $emit('toggle', { key: i.key, on: v })"></asn-toggle>
        <template #under><p class="m-err" role="status" v-if="i.kind === 'push' && push.denied">{{ push.denied }}</p><p class="m-err" role="status" v-if="i.kind === 'browser' && browser.note">{{ browser.note }}</p></template>
      </asn-setting-row>
    </asn-setting-section>
  </div>`,
}
