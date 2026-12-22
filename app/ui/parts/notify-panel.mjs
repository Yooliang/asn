import { NOTIFY_ITEMS } from '../lib/settings/prefs.mjs'
import { PUSH_TEXT } from '../lib/mobile/mobile-push.mjs'
import { BROWSER_NOTIFY_TEXT } from '../lib/notice/browser-notify.mjs'
import { NOW_PLAYING_TEXT } from '../lib/roster/now-playing.mjs'
import { WEB_LOCK_TEXT } from '../lib/settings/web-lock.mjs'
import { useLayout } from './layout.mjs'
import { AsnSettingRow, AsnSettingSection, AsnToggle } from './setting-parts.mjs'

export const NOTIFY_LAYOUTS = Object.freeze(['split', 'stack'])
export const NOW_PLAYING_KEY = 'nowPlaying'
export const BROWSER_NOTIFY_KEY_ITEM = 'browserNotify'
export const NOTIFY_SECTION_TITLE = '提醒'
export const NOTIFY_HELP = Object.freeze({ toast: '你沒在看那段對話時，有新訊息會在螢幕右下角跳出提示。' })

const VIBRATE_ITEMS = [
  { key: 'vibrateNudge', label: '對方傳來「震動」時，手機跟著震動' },
  { key: 'vibrateMsg', label: '收到新訊息時輕輕震一下' },
]

export function notifyItems(caps, { nowPlaying = false, locked = false } = {}) {
  const out = []
  if (caps?.push === true) out.push({ kind: 'push', key: 'push', label: PUSH_TEXT.label, token: 'prefs.push' })
  for (const i of NOTIFY_ITEMS) if (caps?.[i.key === 'toast' ? 'desktopToast' : 'notifySound'] === true) out.push({ kind: 'toggle', key: i.key, label: i.label, help: NOTIFY_HELP[i.key] ?? '', token: 'notify' })
  if (caps?.browserNotify === true) out.push({ kind: 'browser', key: BROWSER_NOTIFY_KEY_ITEM, label: BROWSER_NOTIFY_TEXT.label, help: BROWSER_NOTIFY_TEXT.help, token: 'browser-notify' })
  if (caps?.vibrate === true) for (const i of VIBRATE_ITEMS) out.push({ kind: 'toggle', key: i.key, label: i.label, token: `prefs.${i.key}` })
  if (nowPlaying === true) out.push({ kind: 'toggle', key: NOW_PLAYING_KEY, label: NOW_PLAYING_TEXT.label, help: locked ? WEB_LOCK_TEXT.nowPlaying : NOW_PLAYING_TEXT.note, token: 'now-playing', disabled: locked })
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
    return { lay, rows, helpOf, NOTIFY_SECTION_TITLE }
  },
  template: `<div class="asn-notify-card" :class="lay">
    <asn-setting-section v-if="rows.length" :title="NOTIFY_SECTION_TITLE">
      <asn-setting-row v-for="i in rows" :key="i.key" :label="i.label" :help="helpOf(i)">
        <asn-toggle v-if="i.kind === 'push'" class="asn-notify-push" :model-value="!!push.checked" :aria-label="i.label" @change="v => $emit('push', v)"></asn-toggle>
        <asn-toggle v-else-if="i.kind === 'browser'" class="asn-notify-browser" :class="lay" :model-value="!!browser.checked" :aria-label="i.label" @change="v => $emit('browser', v)"></asn-toggle>
        <asn-toggle v-else class="asn-notify-item" :class="lay" :model-value="!!values[i.key]" :disabled="i.disabled === true" :aria-label="i.label" @change="v => $emit('toggle', { key: i.key, on: v })"></asn-toggle>
        <template #under><p class="m-err" role="status" v-if="i.kind === 'push' && push.denied">{{ push.denied }}</p><p class="m-err" role="status" v-if="i.kind === 'browser' && browser.note">{{ browser.note }}</p></template>
      </asn-setting-row>
    </asn-setting-section>
  </div>`,
}
