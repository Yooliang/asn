import { AsnDialog } from '../lib/core/dialog.mjs'
import { AsnActions, AsnButton, AsnNote, AsnStatus } from '../lib/core/ui-kit.mjs'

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
    <asn-note v-if="!dlg.done">{{ text.lead }}</asn-note>
    <ul class="model-points" v-if="!dlg.done && !dlg.error"><li v-for="p in text.points" :key="p">{{ p }}</li></ul>
    <asn-status kind="busy" text="正在切換…（舊視窗關掉、新視窗開好大約要十幾秒）" v-if="dlg.busy"></asn-status>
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

export const launchNoticeLines = body => String(body ?? '').split('\n').filter(line => line.trim())

export const AsnLaunchNotice = {
  name: 'AsnLaunchNotice',
  components: KIT,
  props: { notice: { type: Object, required: true } },
  emits: ['close', 'open-log'],
  setup: () => ({ launchNoticeLines }),
  template: `<asn-dialog layout="split" :title="notice.title" @close="$emit('close')">
    <asn-note v-for="(line, i) in launchNoticeLines(notice.body)" :key="i">{{ line }}</asn-note>
    <asn-note v-if="notice.logPath">記錄檔：<code>{{ notice.logPath }}</code></asn-note>
    <asn-actions class="partner-actions">
      <asn-button v-if="notice.logPath" @click="$emit('open-log')">開啟記錄資料夾</asn-button>
      <asn-button level="primary" @click="$emit('close')">知道了</asn-button>
    </asn-actions>
  </asn-dialog>`,
}
