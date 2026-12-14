import { AsnToggle } from './setting-parts.mjs'
import { NOTIFY_ITEMS } from '../lib/settings/prefs.mjs'
import { PUSH_TEXT } from '../lib/mobile/mobile-push.mjs'
import { NOW_PLAYING_TEXT } from '../lib/roster/now-playing.mjs'
import { useLayout } from './layout.mjs'

export const NOTIFY_LAYOUTS = Object.freeze(['split', 'stack'])
export const NOW_PLAYING_KEY = 'nowPlaying'

// 手機的兩個震動開關（字與順序照搬家前的 m.html）；key 是 prefs 的欄位名
const VIBRATE_ITEMS = [
  { key: 'vibrateNudge', label: '對方傳來「震動」時，手機跟著震動' },
  { key: 'vibrateMsg', label: '收到新訊息時輕輕震一下' },
]

// 這張能力表下有哪些項目（順序：右下角通知那一組、震動、推播）。token＝設定值清單與 setting-needs 裡的標記，測試用它比對 needs。
export function notifyItems(caps, { nowPlaying = false } = {}) {
  const out = []
  if (caps?.desktopToast === true) for (const i of NOTIFY_ITEMS) out.push({ kind: 'toggle', key: i.key, label: i.label, token: 'notify' })
  if (caps?.vibrate === true) for (const i of VIBRATE_ITEMS) out.push({ kind: 'toggle', key: i.key, label: i.label, token: `prefs.${i.key}` })
  if (caps?.push === true) out.push({ kind: 'push', key: 'push', label: PUSH_TEXT.label, token: 'prefs.push' })
  if (nowPlaying === true) out.push({ kind: 'toggle', key: NOW_PLAYING_KEY, label: NOW_PLAYING_TEXT.label, note: NOW_PLAYING_TEXT.note, token: 'now-playing' })
  return out
}

export const AsnNotifyPanel = {
  name: 'AsnNotifyPanel',
  components: { AsnToggle },
  props: {
    items: { type: Array, default: () => [] },
    values: { type: Object, default: () => ({}) },
    push: { type: Object, default: () => ({ show: false }) },
    layout: { type: String, default: 'split' },
  },
  emits: ['toggle', 'push'],
  setup(props) {
    const { computed } = globalThis.Vue
    const { stack, lay } = useLayout(props)
    const toggles = computed(() => props.items.filter(i => i.kind === 'toggle'))
    const pushItem = computed(() => props.items.find(i => i.kind === 'push') ?? null)
    return { stack, lay, toggles, pushItem }
  },
  template: `<template v-if="!stack">
    <asn-toggle v-for="i in toggles" :key="i.key" class="asn-notify-item" :class="lay" :model-value="values[i.key] === true" :label="i.label" @change="on => $emit('toggle', { key: i.key, on })"></asn-toggle>
  </template>
  <template v-else>
    <div class="m-card m-form asn-notify-card" :class="lay">
      <template v-for="i in toggles" :key="i.key">
        <asn-toggle class="asn-notify-item" :model-value="values[i.key] === true" :label="i.label" @change="on => $emit('toggle', { key: i.key, on })"></asn-toggle>
        <p class="m-fine" v-if="i.note">{{ i.note }}</p>
      </template>
      <template v-if="pushItem && push.show">
        <asn-toggle class="asn-notify-push" :model-value="push.checked === true" :label="pushItem.label" @change="on => $emit('push', on)"></asn-toggle>
        <p class="m-fine">{{ push.note }}</p>
        <p class="m-err" role="status" v-if="push.denied">{{ push.denied }}</p>
      </template>
    </div>
  </template>`,
}
