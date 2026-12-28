import { AsnAvatar } from '../lib/avatar/avatar-badge.mjs'
import { AsnRoomAvatar } from '../lib/avatar/room-avatar.mjs'
import { listTimeText } from '../lib/chat/line-chat.mjs'
import { hitChat, hitSpeaker } from '../lib/chat/message-find.mjs'
import { AsnStatus } from '../lib/core/ui-kit.mjs'
import { t } from '../lib/i18n/t.mjs'
import { AsnGroupHead } from './group-head.mjs'
import { AsnRosterRow } from './roster-row.mjs'

export const AsnMessageHits = {
  name: 'AsnMessageHits',
  components: { AsnAvatar, AsnGroupHead, AsnRoomAvatar, AsnRosterRow, AsnStatus },
  props: {
    find: { type: Object, required: true },
    friends: { type: Array, default: () => [] },
    rooms: { type: Array, default: () => [] },
    nameOf: { type: Function, required: true },
    emo: { type: Function, required: true },
    avatarOf: { type: Function, required: true },
    sayOf: { type: Function, default: () => '' },
    line: { type: Boolean, default: false },
  },
  emits: ['open', 'retry'],
  data: () => ({ folded: false }),
  computed: {
    rows() {
      return this.find.hits.map(hit => {
        const chat = hitChat(hit, { friends: this.friends, rooms: this.rooms })
        return { key: `${hit.room}#${hit.seq}`, hit, chat, name: chat?.friend ? this.nameOf(chat.friend) : chat?.name ?? t('search.no_chat'), who: hitSpeaker(hit, chat), time: listTimeText(hit.at_ms) }
      })
    },
  },
  methods: { t },
  template: `<div class="msg-hits" v-if="find.on && find.wanted">
    <asn-group-head :heading="t('search.messages')" :collapsed="folded" @toggle="folded = !folded"></asn-group-head>
    <template v-if="!folded">
      <ul>
        <li v-for="row in rows" :key="row.key">
          <asn-roster-row class="msg-hit" :kind="row.chat?.room ? 'room' : 'friend'" :name="emo(row.name)" name-html :note="line ? '' : row.time" :time="line ? row.time : ''" @open="$emit('open', row)">
            <template #avatar>
              <asn-avatar v-if="row.chat?.friend" :src="avatarOf(row.chat.friend)" :friend="row.chat.friend" :status="row.chat.friend.status" :off="row.chat.friend.status === 'offline'" :say="sayOf(row.chat.friend.status)"></asn-avatar>
              <asn-room-avatar v-else :name="row.name"></asn-room-avatar>
            </template>
            <template #words><span class="b-psm"><template v-if="row.who">{{ row.who }}：</template>{{ row.hit.cut_before ? '…' : '' }}{{ row.hit.before }}<mark>{{ row.hit.hit }}</mark>{{ row.hit.after }}{{ row.hit.cut_after ? '…' : '' }}</span></template>
          </asn-roster-row>
        </li>
      </ul>
      <div class="gl-pad">
        <asn-status v-if="find.phase === 'busy'" kind="busy" :text="t('search.busy')"></asn-status>
        <asn-status v-else-if="find.phase === 'fail'" kind="unreadable" :text="t('search.fail')" retry @retry="$emit('retry')"></asn-status>
        <asn-status v-if="find.note" kind="fail" :text="find.note"></asn-status>
        <asn-status v-if="find.phase === 'done'" kind="empty" :text="(rows.length ? '' : t('search.none')) + (find.more ? t('search.more') : '') + t('search.range')"></asn-status>
        <asn-status v-if="find.unread > 0" kind="empty" :text="t('search.unread', { count: find.unread })"></asn-status>
      </div>
    </template>
  </div>`,
}
