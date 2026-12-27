import { AsnButton } from '../lib/core/ui-kit.mjs'
import { NOTICE_CAT_ICON, noticeTime } from '../lib/notice/notice.mjs'

export const AsnNoticeFeedList = {
  name: 'AsnNoticeFeedList',
  components: { AsnButton },
  props: {
    cats: { type: Array, default: () => [] },
    cat: { type: String, default: 'all' },
    rows: { type: Array, default: () => [] },
    unreadCount: { type: Number, default: 0 },
    selKey: { type: String, default: '' },
    headOnly: { type: Boolean, default: false },
  },
  emits: ['update:cat', 'open', 'markAll'],
  setup() {
    return { NOTICE_CAT_ICON, noticeTime }
  },
  template: `<div class="asn-notice-feed" :class="headOnly ? 'is-head' : 'list'">
  <div class="nt-chips" role="group" aria-label="通知分類">
    <div class="nt-pill">
      <button v-for="c in cats" :key="c.key" class="nt-chip" type="button" :class="{ on: cat === c.key }" :aria-pressed="cat === c.key" @click="$emit('update:cat', c.key)">{{ c.label }}</button>
    </div>
    <asn-button v-if="!headOnly" class="nt-all" :disabled="!unreadCount" @click="$emit('markAll')">全部標為已讀</asn-button>
  </div>
  <div class="nt-scroll" v-if="!headOnly">
    <slot></slot>
    <ul>
      <li v-for="r in rows" :key="r.key">
        <button class="buddy nt-row" type="button" :class="{ on: !!selKey && selKey === r.key, 'nt-unread': r.unread }" :aria-current="!!selKey && selKey === r.key ? 'true' : null" :disabled="r.inert === true" @click="$emit('open', r.key)">
          <svg class="cat-ic nt-ic" :class="'nt-' + r.cat" viewBox="0 0 24 24" aria-hidden="true"><path :d="NOTICE_CAT_ICON[r.cat]"/></svg>
          <span class="b-text">
            <span class="b-line"><span class="b-nick">{{ r.title }}</span><time class="nt-time">{{ noticeTime(r.t) }}</time></span>
            <span class="b-psm" v-if="r.summary">{{ r.summary }}</span>
          </span>
          <i class="nt-dot" v-if="r.unread" title="未讀" aria-label="未讀"></i>
        </button>
      </li>
    </ul>
  </div>
  </div>`,
}
