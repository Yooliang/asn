import { reopensAfterSwitch, switchVendorName } from '../lib/account/switch-vendors.mjs'
import { AsnDialog } from '../lib/core/dialog.mjs'
import { AsnActions, AsnButton, AsnNote, AsnStatus } from '../lib/core/ui-kit.mjs'
import { CLOSE_NOTE, CONFIRM_NOTE } from '../lib/device/device-acct-dialog.mjs'
import { SECURITY_TEXT } from '../lib/settings/security.mjs'

const KIT = Object.freeze({ AsnDialog, AsnActions, AsnButton, AsnNote, AsnStatus })
const vendorName = switchVendorName

export const AsnDeviceAcct = {
  name: 'AsnDeviceAcct',
  components: KIT,
  props: {
    title: { type: String, required: true },
    view: { type: Object, required: true },
    busy: { type: Boolean, default: false },
    layout: { type: String, default: 'split' },
  },
  emits: ['close', 'pick', 'switch'],
  setup: () => ({ CONFIRM_NOTE, CLOSE_NOTE }),
  template: `<asn-dialog :layout="layout" show-title :title="title" @close="$emit('close')">
    <div><asn-note>{{ view.onlineText }}</asn-note><p class="asn-lead">{{ view.currentText }}</p><asn-note>{{ view.reportedText }}</asn-note></div>
    <ul class="acct-list" v-if="view.rows.length">
      <li v-for="a in view.rows" :key="a.email">
        <label class="chk"><input type="radio" name="device-acct" :value="a.email" :checked="a.picked" :disabled="a.current || a.incomplete || busy" @change="$emit('pick', a.email)" /><span class="acct-txt"><span class="acct-name">{{ a.email }}<em v-if="a.current">使用中</em><em v-else-if="a.incomplete">{{ a.incompleteLabel }}</em></span><asn-status v-if="a.incomplete && !a.current" kind="warn" :text="a.incompleteReason"></asn-status><small v-if="a.plan">{{ a.plan }}</small><small class="acct-quota" :class="{ stale: a.quotaStale }" v-if="a.quotaText">{{ a.quotaText }}<template v-if="a.quotaMeta">（{{ a.quotaMeta }}）</template></small></span></label>
      </li>
    </ul>
    <asn-status :text="view.status" v-if="view.status"></asn-status>
    <asn-note>{{ CONFIRM_NOTE }}{{ CLOSE_NOTE }}</asn-note>
    <asn-actions class="partner-actions">
      <asn-button @click="$emit('close')">關閉</asn-button>
      <asn-button level="primary" :disabled="!view.canSwitch" @click="$emit('switch')">切換</asn-button>
    </asn-actions>
  </asn-dialog>`,
}

export const AsnAcctIncoming = {
  name: 'AsnAcctIncoming',
  components: KIT,
  props: { item: { type: Object, required: true } },
  emits: ['decline', 'approve'],
  setup: () => ({ vendorName, reopensAfterSwitch }),
  template: `<asn-dialog layout="split" :title="'有人要切換這台的 ' + vendorName(item.vendor) + ' 帳號'" @close="$emit('decline', item.id)">
    <p class="asn-lead">「{{ item.fromLabel }}」要求把這台電腦的 {{ vendorName(item.vendor) }} 帳號切換成 {{ item.email }}。</p>
    <asn-note><template v-if="reopensAfterSwitch(item.vendor)">同意後，這台開著的 {{ vendorName(item.vendor) }} 視窗要關掉重開，才會用新帳號。</template><template v-else>同意後馬上生效，開著的 Claude 視窗不用重開。</template>不是你本人操作就按拒絕。</asn-note>
    <asn-actions class="partner-actions">
      <asn-button @click="$emit('decline', item.id)">拒絕</asn-button>
      <asn-button level="primary" @click="$emit('approve', item.id)">同意切換</asn-button>
    </asn-actions>
  </asn-dialog>`,
}

export const AsnAcctDone = {
  name: 'AsnAcctDone',
  components: KIT,
  props: { item: { type: Object, required: true } },
  emits: ['undo', 'dismiss'],
  setup: () => ({ vendorName, reopensAfterSwitch, SECURITY_TEXT }),
  template: `<asn-dialog layout="split" :title="'已依手機的要求切換 ' + vendorName(item.vendor) + ' 帳號'" @close="$emit('dismiss', item.id)">
    <p class="asn-lead">「{{ item.fromLabel }}」要求把這台電腦的 {{ vendorName(item.vendor) }} 帳號切換成 {{ item.email }}，已經切好了。</p>
    <asn-note><template v-if="reopensAfterSwitch(item.vendor)">開著的 {{ vendorName(item.vendor) }} 視窗要關掉重開，才會用新帳號。不是你本人操作，請到 設定 → 安全性 關掉「{{ SECURITY_TEXT.allowSwitch }}」。</template><template v-else>開著的 Claude 視窗不用重開。不是你本人操作，請按「還原」（會回到這次切換之前的帳號），並到 設定 → 安全性 關掉「{{ SECURITY_TEXT.allowSwitch }}」。</template></asn-note>
    <asn-actions class="partner-actions">
      <asn-button v-if="!reopensAfterSwitch(item.vendor)" @click="$emit('undo', item.id)">還原</asn-button>
      <asn-button level="primary" @click="$emit('dismiss', item.id)">知道了</asn-button>
    </asn-actions>
  </asn-dialog>`,
}
