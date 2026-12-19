export const AsnLoginShell = {
  name: 'AsnLoginShell',
  props: {
    phone: { type: Boolean, default: false },
    heading: { type: String, default: '' },
    avatar: { type: String, default: '' },
    showAvatar: { type: Boolean, default: true },
    showCard: { type: Boolean, default: true },
  },
  template: `<div class="pane login-pane" :class="{ 'login-phone': phone }"><slot name="sky"></slot><div class="login-card" v-if="showCard"><div class="login-avatar" v-if="showAvatar" :class="{ 'is-logo': !avatar }"><img :src="avatar || '../../img/logo.svg'" alt="" draggable="false"></div><h1 class="login-h">{{ heading }}</h1><slot></slot></div></div>`,
}
