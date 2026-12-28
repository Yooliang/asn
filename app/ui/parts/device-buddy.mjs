import { AsnAvatar } from '../lib/avatar/avatar-badge.mjs'
import { nameplateView } from '../lib/chat/actionbar.mjs'
import { plain } from '../lib/chat/text.mjs'
import { nickWithDevice } from '../lib/roster/twin-device.mjs'

export const AsnDeviceBuddy = {
  name: 'AsnDeviceBuddy',
  components: { AsnAvatar },
  props: {
    friend: { type: Object, required: true },
    src: { type: String, default: '' },
  },
  emits: ['open'],
  setup() {
    return { nameplateView, nickWithDevice, plain }
  },
  template: `<button class="m-buddy" :class="{ offline: friend.status === 'offline' }" type="button" @click="$emit('open', friend.id)">
      <span class="m-av-wrap"><asn-avatar size="sm" :src="src" :friend="friend" :status="friend.status" :off="false"></asn-avatar></span>
      <span class="b-text"><span class="b-line"><span class="b-nick">{{ plain(nickWithDevice(friend)) }}</span><span class="b-st">{{ nameplateView(friend).state }}</span></span></span>
      <span class="m-dv-chev" aria-hidden="true">›</span>
    </button>`,
}
