import { statusLook } from '../partner/partner-status.mjs'

export const PinDot = {
  name: 'PinDot',
  props: { status: { type: String, default: 'online' } },
  computed: { dot() { return statusLook(this.status) } },
  template: `<span class="pin-dot" :class="'st-' + dot" role="img" aria-label="已釘選" title="已釘選"><svg viewBox="0 0 24 24" width="100%" height="100%" aria-hidden="true"><path d="M9 3h6l-1 6 3 3v2h-4v6l-1 1-1-1v-6H7v-2l3-3z" fill="currentColor"/></svg></span>`,
}
