import { AsnDialog } from '../lib/core/dialog.mjs'
import { AsnActions, AsnButton, AsnNote, AsnStatus } from '../lib/core/ui-kit.mjs'
import { VENDOR_LOGIN_TEXT } from '../lib/launch/vendor-login.mjs'

const KIT = Object.freeze({ AsnDialog, AsnActions, AsnButton, AsnNote, AsnStatus })

export const AsnModelDlg = {
  name: 'AsnModelDlg',
  components: KIT,
  props: {
    dlg: { type: Object, required: true },
    text: { type: Object, required: true },
  },
  emits: ['close', 'copy', 'submit'],
  template: `<asn-dialog layout="split" :title="text.title" @close="$emit('close')">
    <p class="asn-lead" v-if="!dlg.done">{{ text.lead }}</p>
    <ul class="model-points" v-if="!dlg.done && !dlg.error"><li v-for="p in text.points" :key="p">{{ p }}</li></ul>
    <asn-status kind="busy" :text="text.busy" v-if="dlg.busy"></asn-status>
    <asn-status kind="ok" :text="dlg.done" v-if="dlg.done"></asn-status>
    <asn-status kind="fail" :text="dlg.error" v-if="dlg.error"></asn-status>
    <div v-if="dlg.manual">
      <asn-note>可以把下面這行貼到終端機，手動接續對話：</asn-note>
      <textarea class="model-manual" readonly rows="3" :value="dlg.manual" aria-label="手動重開指令"></textarea>
    </div>
    <asn-actions class="partner-actions">
      <asn-button v-if="dlg.manual" @click="$emit('copy')">{{ dlg.copied ? '已複製' : '複製指令' }}</asn-button>
      <asn-button :disabled="dlg.busy" @click="$emit('close')">{{ dlg.done || dlg.error ? '關閉' : text.cancel }}</asn-button>
      <asn-button level="primary" v-if="!dlg.done && !dlg.error" :disabled="dlg.busy" @click="$emit('submit')">{{ text.ok }}</asn-button>
    </asn-actions>
  </asn-dialog>`,
}

export const AsnLaunchNotice = {
  name: 'AsnLaunchNotice',
  components: KIT,
  props: { notice: { type: Object, required: true } },
  emits: ['close', 'go', 'open-log'],
  template: `<asn-dialog layout="split" :title="notice.title" @close="$emit('close')">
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
  components: KIT,
  props: { st: { type: Object, required: true } },
  emits: ['back', 'open', 'recheck'],
  setup: () => ({ T: VENDOR_LOGIN_TEXT }),
  template: `<div class="partner-step" role="group" :aria-label="T.go(st.label)">
    <div><asn-button level="text" @click="$emit('back')">{{ T.back }}</asn-button></div>
    <p class="asn-lead">{{ T.why(st.label) }}</p>
    <ol class="model-points"><li v-for="s in st.steps" :key="s">{{ s }}</li></ol>
    <asn-status v-if="st.error" kind="fail" :text="st.error"></asn-status>
    <asn-status v-if="st.gaveUp" kind="warn" :text="T.gaveUp"></asn-status>
    <asn-status v-else kind="busy" :text="st.local ? T.watching : T.watchingThere"></asn-status>
    <asn-actions>
      <asn-button v-if="st.gaveUp" @click="$emit('recheck')">{{ T.recheck }}</asn-button>
      <asn-button v-if="st.canOpen" level="primary" :state="st.opening ? 'busy' : ''" @click="$emit('open')">{{ st.opening ? T.opening : T.open }}</asn-button>
    </asn-actions>
  </div>`,
}
