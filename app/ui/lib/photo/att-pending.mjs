import { t } from '../i18n/t.mjs'
import { AttActions } from './att-actions.mjs'
import { AttPhoto } from './att-photo.mjs'
import { PEND_ACTS, PEND_TEXT, pendBox } from './pending-attach.mjs'
import { formatBytes } from './photo.mjs'

export const AttPending = {
  name: 'AttPending',
  components: { AttActions, AttPhoto },
  props: {
    e: { type: Object, required: true },
    phone: { type: Boolean, default: false },
  },
  emits: ['act', 'noprev', 'size'],
  setup(props, { emit }) {
    const T = PEND_TEXT
    const failed = () => props.e.state === 'fail'
    const stateText = () => (props.e.state === 'wait' ? T.wait : T.busy)
    const showImg = () => props.e.kind === 'image' && !!props.e.preview && !props.e.noPrev
    const photoState = () => (failed() ? 'failed' : 'loading')
    const texts = () => ({ loading: stateText(), failTitle: T.failTitle, failHint: '' })
    const ident = () => ({ id: props.e.id, name: props.e.name })
    const box = () => pendBox(props.e, { phone: props.phone })
    const sub = () => (failed() ? T.failTitle : `${formatBytes(props.e.bytes)}　${stateText()}`)
    const onLoad = ev => { if (ev.target?.tagName === 'IMG') emit('size', { width: ev.target.naturalWidth, height: ev.target.naturalHeight }) }
    const onError = ev => { if (ev.target?.tagName === 'IMG') emit('noprev') }
    const label = () => {
      const args = { name: props.e.name, state: failed() ? T.failTitle : stateText() }
      return props.e.kind === 'image' ? t('pending_file.photo_label', args) : t('pending_file.file_label', args)
    }
    return { t, ACTS: PEND_ACTS, failed, showImg, photoState, texts, ident, box, sub, onLoad, onError, label }
  },
  template: `
    <div class="att pend-att" :data-state="e.state" :data-pend="e.id" role="group" :aria-label="label()" @load.capture="onLoad" @error.capture="onError">
      <att-photo v-if="showImg()" :p="ident()" :state="photoState()" :src="e.preview" :box="box()" :can-open="false" :texts="texts()" :retryable="false" sharp></att-photo>
      <div v-else class="filecard pend-file">
        <svg viewBox="0 0 24 24" width="28" height="28" aria-hidden="true"><path d="M6 2.5h8.5L19 7v14.5H6z" fill="#fff" stroke="#4a5d73" stroke-width="1.4" stroke-linejoin="round"/><path d="M14.5 2.5V7H19" fill="none" stroke="#4a5d73" stroke-width="1.4" stroke-linejoin="round"/></svg>
        <span class="fc-text"><span class="fc-name">{{ e.name }}</span><span class="fc-sub" :role="failed() ? 'alert' : null">{{ sub() }}</span></span>
      </div>
      <att-actions v-if="failed()" :items="ACTS" :note="e.error" :label="t('pending_file.not_sent', { name: e.name })" @act="k => $emit('act', k)"></att-actions>
    </div>`,
}
