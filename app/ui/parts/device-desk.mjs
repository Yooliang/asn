import { AsnButton, AsnNote, AsnStatus } from '../lib/core/ui-kit.mjs'
import { TEXT as KNOWN } from '../lib/device/known-peers.mjs'
import { FP_MARK_TEXT } from '../lib/device/fp-mark.mjs'

export const AsnDeviceDesk = {
  name: 'AsnDeviceDesk',
  components: { AsnButton, AsnNote, AsnStatus },
  props: {
    dev: { type: Object, required: true },
    known: { type: Object, default: null },
    deviceFp: { type: String, default: '' },
    knownSt: { type: Object, default: null },
    quota: { type: Object, default: null },
    quotaText: { type: Object, default: () => ({}) },
    accounts: { type: Object, default: null },
    mmOpenModel: { type: Boolean, default: false },
    mmEmailModel: { type: String, default: '' },
    mmKeyModel: { type: String, default: '' },
  },
  emits: ['act', 'mm-add', 'update:mmOpenModel', 'update:mmEmailModel', 'update:mmKeyModel'],
  setup(props, { emit }) {
    const { computed } = globalThis.Vue
    const act = (op, value) => emit('act', op, value)
    const mmOpen = computed({ get: () => props.mmOpenModel, set: v => emit('update:mmOpenModel', v) })
    const mmEmail = computed({ get: () => props.mmEmailModel, set: v => emit('update:mmEmailModel', v) })
    const mmKey = computed({ get: () => props.mmKeyModel, set: v => emit('update:mmKeyModel', v) })
    const QUOTA_TEXT = computed(() => props.quotaText)
    return { act, mmOpen, mmEmail, mmKey, QUOTA_TEXT, KNOWN, FP_MARK_TEXT }
  },
  template: `<div class="set-card dv-qread" v-if="dev.self && quota" :aria-label="QUOTA_TEXT.title">
      <h3 class="set-h">{{ QUOTA_TEXT.title }}</h3>
      <ul class="dv-qrows">
        <li class="dv-qrow" data-reader="grok" v-if="quota.grokInstalled">
          <span class="dv-qname"><b>{{ QUOTA_TEXT.grok }}</b><small>{{ QUOTA_TEXT.grokNote }}</small>
            <asn-status kind="fail" v-if="quota.grok && quota.status.grok" :text="quota.status.grok"></asn-status></span>
        </li>
        <li class="dv-qrow" data-reader="gemini">
          <span class="dv-qname"><b>{{ QUOTA_TEXT.agy }}</b>
            <asn-status kind="fail" v-if="quota.agy && quota.status.agy" :text="quota.status.agy"></asn-status></span>
        </li>
        <li class="dv-qrow" data-reader="claude" v-if="quota.extraDirs.length">
          <span class="dv-qname"><b>{{ QUOTA_TEXT.extra }}</b><small>{{ QUOTA_TEXT.extraShort }}{{ QUOTA_TEXT.extraDirs(quota.extraDirs.length) }}</small>
            <template v-if="quota.extra">
              <asn-status kind="fail" v-for="d in quota.extraDirs.filter(x => x.status)" :key="d.name" :text="d.status"></asn-status>
              <small v-if="quota.extraRefresh">{{ QUOTA_TEXT.refreshActive }}</small>
              <template v-if="quota.confirm === 'refresh'">
                <asn-note kind="warn">{{ QUOTA_TEXT.refreshRisk }}{{ QUOTA_TEXT.refreshWarn }}<template #action><asn-button :disabled="quota.busy" @click="act('quota-refresh', true)">{{ QUOTA_TEXT.refreshConfirm }}</asn-button></template></asn-note>
              </template>
              <span class="dv-ibtns" v-if="quota.confirm !== 'refresh'">
                <asn-button :disabled="quota.busy" @click="act('quota-refresh', !quota.extraRefresh)">{{ quota.extraRefresh ? QUOTA_TEXT.refreshOff : QUOTA_TEXT.refreshOn }}</asn-button>
              </span>
              <details><summary>{{ QUOTA_TEXT.more }}</summary>
                <small>{{ QUOTA_TEXT.refreshNote }}</small>
                <small>{{ QUOTA_TEXT.refreshRisk }}</small>
                <small>{{ QUOTA_TEXT.refreshWarn }}</small>
                <small>{{ QUOTA_TEXT.refreshStopped }}</small>
              </details>
            </template></span>
        </li>
        <li class="dv-qrow" data-reader="minimax">
          <span class="dv-qname"><b>{{ QUOTA_TEXT.minimax }}</b>
            <small v-if="!quota.minimaxSupported">{{ QUOTA_TEXT.minimaxUnsupported }}</small>
            <template v-else>
              <small>{{ QUOTA_TEXT.minimaxNote }}</small>
              <small v-if="quota.minimax.length">{{ QUOTA_TEXT.minimaxCount(quota.minimax.length) }}</small>
            </template></span>
          <asn-button class="dv-qbtn" v-if="quota.minimaxSupported && quota.minimax.length < 2 && !mmOpen" :disabled="quota.busy" @click="mmOpen = true">{{ QUOTA_TEXT.minimaxOpen }}</asn-button>
        </li>
      </ul>
      <template v-if="quota.minimaxSupported">
        <ul class="dv-accts" v-if="quota.minimax.length">
          <li class="dv-acct" v-for="m in quota.minimax" :key="m.email">
            <span class="dv-mail">{{ m.email }}</span>
            <span class="dv-side"><asn-button state="danger" :disabled="quota.busy" @click="act('quota-mm-remove', m.email)">{{ quota.confirm === 'minimax\\n' + m.email ? QUOTA_TEXT.minimaxConfirmRemove : QUOTA_TEXT.minimaxRemove }}</asn-button></span>
            <asn-status kind="fail" class="dv-why" v-if="!m.hasKey" :text="QUOTA_TEXT.minimaxNoKey"></asn-status>
            <asn-status kind="fail" class="dv-why" v-else-if="m.status" :text="m.status"></asn-status>
          </li>
        </ul>
        <form class="dv-mm" v-if="mmOpen && quota.minimax.length < 2" @submit.prevent="$emit('mm-add')">
          <input type="email" autocomplete="off" :placeholder="QUOTA_TEXT.minimaxEmail" :aria-label="QUOTA_TEXT.minimaxEmail" v-model="mmEmail" />
          <input type="password" autocomplete="off" :placeholder="QUOTA_TEXT.minimaxKey" :aria-label="QUOTA_TEXT.minimaxKey" v-model="mmKey" />
          <asn-button type="submit" :disabled="quota.busy">{{ QUOTA_TEXT.minimaxAdd }}</asn-button>
        </form>
      </template>
      <small role="status" v-if="quota.msg">{{ quota.msg }}</small>
    </div>
    <div class="set-card dv-safety" v-if="deviceFp || (known && known.signed) || (dev.self && accounts)">
      <h3 class="set-h">連線安全</h3>
      <details v-if="dev.self && deviceFp">
        <summary>{{ KNOWN.ownFpToggle }}</summary>
        <code class="pair-fp" :aria-label="KNOWN.fingerprint">{{ deviceFp }}</code>
      </details>
      <dl class="dv-kv" v-else-if="deviceFp || (known && known.signed)">
        <template v-if="deviceFp"><dt>{{ KNOWN.fingerprint }}</dt><dd><code class="pair-fp" :aria-label="KNOWN.fingerprint">{{ deviceFp }}</code></dd></template>
        <template v-else><dt>{{ KNOWN.trustKind }}</dt><dd>{{ FP_MARK_TEXT.signed }}</dd></template>
        <template v-if="known && known.firstSeen"><dt>第一次連線</dt><dd>{{ known.firstSeen }}</dd></template>
      </dl>
      <template v-if="dev.self && accounts">
        <label class="chk"><input type="checkbox" :checked="accounts.allowSwitch" @change="act('acct-allow-switch', $event.target.checked)" /><span>允許別台設備替這台切換帳號</span></label>
        <small>勾了之後，手機或別台設備可以替這台切換 Claude 帳號。</small>
        <small class="pair-warn" v-if="accounts.msg" role="status">{{ accounts.msg }}</small>
      </template>
    </div>
    <div class="set-card" v-if="known && (dev.phone || known.loginOk)">
      <h3 class="set-h">信任</h3>
      <template v-if="dev.phone || known.loginOk">
        <label class="chk"><input type="checkbox" :checked="known.loginOk" :disabled="knownSt.busy" @change="act('known-login-ok', { node: known.id, on: $event.target.checked }); $event.target.checked = known.loginOk" :aria-label="KNOWN.loginOk" /><span>{{ KNOWN.loginOk }}</span></label>
        <small v-if="known.loginOk" class="pair-warn">{{ KNOWN.loginOkWarn }}</small>
      </template>
    </div>`,
}
