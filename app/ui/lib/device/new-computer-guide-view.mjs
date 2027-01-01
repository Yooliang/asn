import { GUIDE_TEXT } from './new-computer-guide.mjs'
import { AsnButton, AsnNote, AsnStatus } from '../core/ui-kit.mjs'

const ACTION_TEXT = { open: GUIDE_TEXT.open, login: GUIDE_TEXT.login, install: GUIDE_TEXT.install }

export const AsnGuideSite = {
  name: 'AsnGuideSite',
  components: { AsnNote },
  props: { site: { type: Object, required: true } },
  emits: ['go'],
  setup: () => ({ T: GUIDE_TEXT }),
  template: `<asn-note>{{ site.before }}<a class="ng-link" href="#" role="link" @click.prevent="$emit('go', site)">{{ site.name }}</a>{{ site.after }}</asn-note>
    <asn-note class="ng-edge" v-if="site.edge">{{ T.edgeKeep }}</asn-note>`,
}

export const NewGuideCard = {
  name: 'NewGuideCard',
  components: { AsnButton, AsnGuideSite, AsnNote, AsnStatus },
  props: { rows: { type: Array, required: true }, hint: { type: Object, default: null }, rechecking: { type: Boolean, default: false }, canRecheck: { type: Boolean, default: false } },
  emits: ['act', 'site', 'hide', 'recheck'],
  setup(props) {
    const { nextTick, ref, watch } = globalThis.Vue
    const card = ref(null)
    const failed = () => (props.hint?.kind === 'fail' && props.hint.text ? `${props.hint.key} ${props.hint.text}` : '')
    const showHint = () => card.value?.querySelector('[role="alert"]')?.scrollIntoView?.({ block: 'nearest' })
    watch(failed, text => { if (text) void nextTick(showHint) })
    return { T: GUIDE_TEXT, card, actionText: r => ACTION_TEXT[r.action] ?? '' }
  },
  template: `<section ref="card" class="ng-card" aria-label="新手引導">
    <h3 class="ng-title">{{ T.title }}</h3>
    <ul class="ng-rows">
      <li class="ng-row" v-for="r in rows" :key="r.key" :data-vendor="r.key">
        <span class="ng-name">{{ r.label }}</span>
        <span class="ng-act">
          <asn-status v-if="r.checking" kind="busy" :text="T.checking"></asn-status>
          <asn-button class="ng-btn" v-else-if="r.action" :data-act="r.action" @click="$emit('act', r)">{{ actionText(r) }}</asn-button>
        </span>
        <asn-note v-if="r.note">{{ r.note }}</asn-note>
        <asn-guide-site v-if="r.site" :site="r.site" @go="$emit('site', $event)"></asn-guide-site>
        <asn-status :kind="hint.kind || 'warn'" v-if="hint && hint.key === r.key && hint.text" role="alert" :text="hint.text"></asn-status>
      </li>
    </ul>
    <div class="ng-foot">
      <asn-button class="ng-recheck" v-if="canRecheck" :disabled="rechecking" @click="$emit('recheck')">{{ rechecking ? T.checking : T.recheck }}</asn-button>
      <button type="button" class="ng-hide" @click="$emit('hide')">{{ T.hide }}</button>
    </div>
  </section>`,
}
