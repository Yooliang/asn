import { AsnDialog } from '../lib/core/dialog.mjs'
import { AsnActions, AsnButton, AsnNote, AsnStatus } from '../lib/core/ui-kit.mjs'
import { AsnGuideSite } from '../lib/device/new-computer-guide-view.mjs'
import { VENDOR_LOGIN_TEXT } from '../lib/launch/vendor-login.mjs'

const KIT = Object.freeze({ AsnDialog, AsnActions, AsnButton, AsnNote, AsnStatus })

export const AsnLaunchNotice = {
  name: 'AsnLaunchNotice',
  components: KIT,
  props: { notice: { type: Object, required: true }, layout: { type: String, default: 'split' } },
  emits: ['close', 'go', 'open-log'],
  template: `<asn-dialog :layout="layout" show-title :title="notice.title" @close="$emit('close')">
    <p class="asn-lead">{{ notice.body }}</p>
    <asn-note v-if="notice.logPath">記錄檔：<code>{{ notice.logPath }}</code></asn-note>
    <asn-actions class="partner-actions">
      <asn-button v-if="notice.logPath" @click="$emit('open-log')">開啟記錄資料夾</asn-button>
      <asn-button :level="notice.goId ? 'secondary' : 'primary'" @click="$emit('close')">知道了</asn-button>
      <asn-button v-if="notice.goId" level="primary" @click="$emit('go', notice.goId)">前往</asn-button>
    </asn-actions>
  </asn-dialog>`,
}

export const AsnVendorLogin = {
  name: 'AsnVendorLogin',
  components: { ...KIT, AsnGuideSite },
  props: { st: { type: Object, required: true } },
  emits: ['back', 'open', 'recheck', 'site'],
  setup: () => ({ T: VENDOR_LOGIN_TEXT }),
  template: `<div class="partner-step" role="group" :aria-label="st.title">
    <div><asn-button level="text" @click="$emit('back')">{{ T.back }}</asn-button></div>
    <p class="asn-lead">{{ st.why }}</p>
    <ol class="model-points"><li v-for="s in st.steps" :key="s">{{ s }}</li></ol>
    <asn-guide-site v-if="st.site" :site="st.site" @go="$emit('site', $event)"></asn-guide-site>
    <asn-status v-if="st.error" kind="fail" :text="st.error"></asn-status>
    <asn-status v-if="st.gaveUp" kind="warn" :text="st.gaveUpText"></asn-status>
    <asn-status v-else kind="busy" :text="st.watching"></asn-status>
    <asn-actions>
      <asn-button v-if="st.gaveUp || st.install" @click="$emit('recheck')">{{ T.recheck }}</asn-button>
      <asn-button v-if="st.canOpen" level="primary" :state="st.opening ? 'busy' : ''" @click="$emit('open')">{{ st.opening ? T.opening : T.open }}</asn-button>
    </asn-actions>
  </div>`,
}
