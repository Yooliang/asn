import { AsnButton, AsnStatus } from '../lib/core/ui-kit.mjs'
import { NOTICE_CAT_ICON, NOTICE_CAT_LABEL, NOTICE_CHAT_LEAD, NOTICE_SCREEN_LABEL, noticeTime } from '../lib/notice/notice.mjs'

export const AsnNoticeDetail = {
  name: 'AsnNoticeDetail',
  components: { AsnButton, AsnStatus },
  props: {
    row: { type: Object, default: null },
    emptyText: { type: String, default: '目前沒有通知。' },
  },
  emits: ['go'],
  setup() {
    return { NOTICE_CAT_ICON, NOTICE_CAT_LABEL, NOTICE_CHAT_LEAD, NOTICE_SCREEN_LABEL, noticeTime }
  },
  template: `<div class="pane panel-pane asn-notice-detail">
    <template v-if="row">
      <div class="nt-meta">
        <svg class="cat-ic" viewBox="0 0 24 24" aria-hidden="true"><path :d="NOTICE_CAT_ICON[row.cat]"/></svg>
        <span class="nt-cat">{{ NOTICE_CAT_LABEL[row.cat] }}</span>
        <span class="nt-dev" v-if="row.dev">{{ row.dev }}</span>
        <time class="nt-time">{{ noticeTime(row.t) }}</time>
      </div>
      <h2 class="panel-h nt-h">{{ row.title }}</h2>
      <template v-if="row.chat">
        <div class="nt-body" v-if="row.chat.rest">{{ row.chat.rest }}</div>
        <div class="nt-body">{{ NOTICE_CHAT_LEAD }}</div>
      </template>
      <template v-else>
        <div class="m-body md-on" v-if="row.screen"><pre class="md-code"><code>{{ row.screen }}</code></pre></div>
        <div class="nt-body" v-else-if="row.rest">{{ row.rest }}</div>
      </template>
      <div class="nt-go" v-if="row.go"><asn-button level="primary" @click="$emit('go', row.go)">{{ row.go.label }}</asn-button></div>
      <details class="m-screen-fold" v-if="row.chat && row.chat.screen"><summary>{{ NOTICE_SCREEN_LABEL }}</summary><div class="m-body md-on"><pre class="md-code"><code>{{ row.chat.screen }}</code></pre></div></details>
    </template>
    <asn-status class="nt-empty" kind="empty" :text="emptyText" v-else></asn-status>
  </div>`,
}
