import { expiredHint, TEXT } from './photo-inline.mjs'

const GONE_RATIO = 0.62

export const AttPhoto = {
  name: 'AttPhoto',
  props: {
    p: { type: Object, required: true },
    state: { type: String, default: 'wait' },
    src: { type: String, default: '' },
    box: { type: Object, required: true },
    cell: { type: Number, default: 0 },
    title: { type: String, default: '' },
    bigText: { type: String, default: TEXT.bigBtn },
    canOpen: { type: Boolean, default: true },
    texts: { type: Object, default: null },
    retryable: { type: Boolean, default: true },
    sharp: { type: Boolean, default: false },
  },
  emits: ['open', 'retry', 'load'],
  setup(props) {
    const T = Vue.computed(() => ({ ...TEXT, ...props.texts }))
    const clickable = () => props.canOpen && (props.state === 'ready' || props.state === 'loading' || props.state === 'wait')
    const style = () => {
      if (props.cell > 0) return { width: props.cell + 'px', height: props.cell + 'px' }
      if (props.state === 'expired') return { width: Math.max(props.box.w, 160) + 'px', height: Math.round(Math.max(props.box.w, 160) * GONE_RATIO) + 'px' }
      return { width: props.box.w + 'px', height: props.box.h + 'px' }
    }
    const cls = () => ({
      [`st-${props.state}`]: true, blur: !props.sharp && (props.state === 'loading' || props.state === 'failed' || props.state === 'big'),
      gone: props.state === 'expired', cell: props.cell > 0, nodim: !props.box.known && props.cell <= 0,
    })
    const aria = () => `照片：${props.title}${props.state === 'expired' ? '（已過期）' : ''}`
    const goneHint = () => expiredHint(props.p)
    return { T, clickable, style, cls, aria, goneHint }
  },
  template: `
    <component :is="clickable() ? 'button' : 'div'" :type="clickable() ? 'button' : null" class="photo att-frame" :class="cls()" :style="style()"
      :data-att="p.id" :data-state="state" :title="title" :aria-label="aria()" @click="clickable() && $emit('open')">
      <img v-if="src && state !== 'expired'" :src="src" alt="">
      <span class="att-ov" v-if="state === 'loading'"><span class="att-spin" aria-hidden="true"></span><span class="att-t">{{ T.loading }}</span></span>
      <span class="att-ov" v-else-if="state === 'failed'" role="alert">
        <span class="att-t">{{ T.failTitle }}</span><small v-if="T.failHint">{{ T.failHint }}</small>
        <button v-if="retryable" class="att-pill" type="button" @click.stop="$emit('retry')">{{ T.retry }}</button>
      </span>
      <span class="att-ov" v-else-if="state === 'big'">
        <button class="att-pill alt" type="button" @click.stop="$emit('load')">{{ bigText }}</button><small>{{ T.bigHint }}</small>
      </span>
      <span class="att-ov" v-else-if="state === 'expired'">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="4.5" width="17" height="15" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="M4 17l5-4.5 3.5 3 3-2.5L20 16"/><path d="M3 3l18 18"/></svg>
        <span class="att-t">{{ T.expiredTitle }}</span><small>{{ goneHint() }}</small>
      </span>
    </component>`,
}
