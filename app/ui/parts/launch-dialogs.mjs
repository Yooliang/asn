import { AsnDialog } from '../lib/core/dialog.mjs'
import { AsnActions, AsnButton, AsnNote } from '../lib/core/ui-kit.mjs'

const KIT = Object.freeze({ AsnDialog, AsnActions, AsnButton, AsnNote })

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
