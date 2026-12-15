import { KEYS_TEXT, TERM_KEYS } from './term-keys.mjs'
import { LineIcon } from '../chat/line-icons.mjs'

export const TermKeyArea = {
  name: 'TermKeyArea',
  components: { LineIcon },
  props: {
    numberKeyList: { type: Array, default: () => [] },
    urlRow: { type: Object, required: true },
    keysUsable: { type: Boolean, default: true },
    copyNote: { type: String, default: '' },
    phone: { type: Boolean, default: false },
  },
  emits: ['press', 'copy', 'url'],
  setup(_, { emit }) {
    return { TERM_KEYS, KEYS_TEXT, pressKey: k => emit('press', k), copyScreen: () => emit('copy'), onUrlRow: () => emit('url') }
  },
  template: `
<div class="m-term-keys" :class="{ 'is-wide-sub': numberKeyList.some(k => k.span > 1) }" :data-toast-anchor="phone ? 'foot' : null" role="group" :aria-label="KEYS_TEXT.row">
    <button v-for="k in TERM_KEYS" :key="k.id" type="button" class="m-term-key" :class="'k-' + k.id" :aria-label="k.aria" :disabled="!keysUsable" @click="pressKey(k)">{{ k.label }}</button>
    <button type="button" class="m-term-copy" :aria-label="KEYS_TEXT.copy" :title="KEYS_TEXT.copy" @click="copyScreen"><line-icon name="copy" :size="22"></line-icon>{{ KEYS_TEXT.copyLabel }}</button>
    <span class="m-term-copied" role="status" v-if="copyNote">{{ copyNote }}</span>
    <button v-for="k in numberKeyList" :key="'n' + k.id" type="button" class="m-term-key m-term-sub" :class="'k-' + k.id" :aria-label="k.aria" :title="k.title" :style="{ '--span': k.span }" :disabled="!keysUsable" @click="pressKey(k)">{{ k.label }}</button>
    <button v-if="urlRow.kind !== 'none'" type="button" class="m-term-login m-term-sub" :aria-label="urlRow.aria" :title="urlRow.aria" @click="onUrlRow"><span>{{ urlRow.label }}</span><line-icon v-if="urlRow.kind === 'one'" name="external" :size="18"></line-icon><span v-else class="m-term-count">{{ urlRow.count }}</span></button>
  </div>`,
}
