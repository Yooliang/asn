import { t } from '../lib/i18n/t.mjs'
import { AsnHelp, AsnNote, AsnSegmented, AsnStatus } from '../lib/core/ui-kit.mjs'
import { NOTICE_GROUPS, NOTICE_TEXT, noticeFixedHelp, noticeFixedLabel, noticeOptions } from '../lib/settings/notice-prefs.mjs'
import { WEB_LOCK_TEXT } from '../lib/settings/web-lock.mjs'
import { useStack } from './layout.mjs'
import { AsnSettingRow } from './setting-parts.mjs'

export const AsnNoticeSettings = {
  name: 'AsnNoticeSettings',
  components: { AsnHelp, AsnNote, AsnSegmented, AsnStatus, AsnSettingRow },
  props: {
    layout: { type: String, default: 'split' },
    signedIn: { type: Boolean, default: null },
    locked: { type: Boolean, default: false },
    levels: { type: Object, default: null },
    busy: { type: String, default: '' },
    failed: { type: String, default: '' },
    msg: { type: String, default: '' },
  },
  emits: ['pick', 'retry'],
  setup(props) {
    const optionsOf = row => noticeOptions(row, props.busy !== '')
    const valueOf = row => props.levels?.[row.topic] ?? ''
    return { t, stack: useStack(props), NOTICE_GROUPS, NOTICE_TEXT, WEB_LOCK_TEXT, noticeFixedHelp, noticeFixedLabel, optionsOf, valueOf }
  },
  template: `<div :class="stack ? 'is-stack' : 'is-split'">
    <asn-note v-if="locked">{{ WEB_LOCK_TEXT.notice }}</asn-note>
    <asn-note v-else-if="signedIn === false">{{ NOTICE_TEXT.signedOut }}</asn-note>
    <asn-status v-else-if="!levels && msg" kind="unreadable" :text="msg" retry @retry="$emit('retry')"></asn-status>
    <asn-status v-else-if="!levels" kind="busy"></asn-status>
    <template v-else>
      <section v-for="g in NOTICE_GROUPS" :key="g.title" class="asn-sec">
        <div class="asn-row asn-sec-head"><h3 class="asn-sec-title">{{ g.title }}</h3><asn-help v-if="g.help" :text="g.help" :label="t('setting_parts.help', { label: g.title })"></asn-help></div>
        <asn-setting-row v-for="r in g.rows" :key="r.topic" :data-topic="r.topic" :label="r.label" :help="r.help">
          <asn-segmented :options="optionsOf(r)" :value="valueOf(r)" :label="r.label" @pick="v => $emit('pick', { topic: r.topic, level: v })"></asn-segmented>
          <template #under><asn-status v-if="failed === r.topic" kind="fail" :text="msg"></asn-status></template>
        </asn-setting-row>
      </section>
      <section class="asn-sec">
        <div class="asn-row asn-sec-head"><h3 class="asn-sec-title">{{ NOTICE_TEXT.fixedTitle }}</h3></div>
        <asn-setting-row :label="noticeFixedLabel()" :help="noticeFixedHelp()"><small>{{ NOTICE_TEXT.fixedValue }}</small></asn-setting-row>
      </section>
    </template>
  </div>`,
}
