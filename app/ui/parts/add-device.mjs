import { AsnActions, AsnButton, AsnNote, AsnStatus } from '../lib/core/ui-kit.mjs'
import { ADD_TEXT, DOWNLOAD_URL, INSTALL_COMMAND, PASSWORD_PASTE, accountValue } from '../lib/account/add-device.mjs'
import { CLAIM_TEXT, typedOf } from '../lib/account/cloud-claim.mjs'
import { CLAIM_PLATFORM } from '../lib/account/host-approve.mjs'
import { CLOUD_PAIR_VENDORS } from '../lib/account/account-roster.mjs'

export function addAccountOptions(myAccounts, picked) {
  const out = []
  for (const v of myAccounts?.vendors ?? []) {
    if (!CLOUD_PAIR_VENDORS.includes(v.key)) continue
    for (const a of v.accounts ?? []) {
      const account = String(a?.account ?? '').trim().toLowerCase()
      if (account) out.push({ vendor: v.key, account })
    }
  }
  if (picked && !out.some(o => accountValue(o) === accountValue(picked))) out.unshift(picked)
  return out.map(o => ({ ...o, value: accountValue(o), label: `${CLAIM_PLATFORM[o.vendor] ?? o.vendor}・${o.account}` }))
}

export const AsnAddDevice = {
  name: 'AsnAddDevice',
  components: { AsnActions, AsnButton, AsnNote, AsnStatus },
  props: {
    flow: { type: Object, required: true },
    accounts: { type: Object, default: null },
  },
  emits: ['cancel'],
  setup(props, { emit }) {
    const { computed, ref, watch, nextTick, onMounted, onBeforeUnmount } = globalThis.Vue
    const st = computed(() => props.flow.state)
    const boxes = ref([])
    const focusBox = i => nextTick(() => { const el = boxes.value[i]; if (el && document.activeElement !== el) el.focus(); el?.select?.() })
    watch(() => st.value.focus, i => focusBox(i))
    watch(() => st.value.page, page => { if (page === 'code') focusBox(st.value.focus) })
    onMounted(() => { if (st.value.page === 'code') focusBox(st.value.focus) })
    const onVis = () => { if (document.visibilityState === 'visible') props.flow.onVisible() }
    onMounted(() => document.addEventListener('visibilitychange', onVis))
    onBeforeUnmount(() => document.removeEventListener('visibilitychange', onVis))
    const setRef = i => el => { if (el) boxes.value[i] = el }
    const onInput = (i, e) => { const old = st.value.boxes[i] || '', v = typedOf(old, e.target.value); e.target.value = old; props.flow.input(i, v); nextTick(() => { e.target.value = st.value.boxes[i] || '' }) }
    const onPaste = (i, e) => { e.preventDefault(); props.flow.input(i, e.clipboardData?.getData('text') ?? '') }
    const onKey = (i, e) => {
      if (e.key === 'Backspace' || e.key === 'Delete') { e.preventDefault(); props.flow.back(i) }
      else if (e.key === 'ArrowLeft' && i > 0) { e.preventDefault(); focusBox(i - 1) }
      else if (e.key === 'ArrowRight' && i < st.value.boxes.length - 1) { e.preventDefault(); focusBox(i + 1) }
      else if (e.key === 'Enter') { e.preventDefault(); void props.flow.check() }
    }
    const options = computed(() => addAccountOptions(props.accounts, st.value.account))
    const pickAccount = e => { const o = options.value.find(x => x.value === e.target.value); props.flow.state.account = o ? { vendor: o.vendor, account: o.account } : null }
    const cancel = () => { const bind = st.value.bind, vendor = st.value.vendor; props.flow.close(); emit('cancel', bind, vendor) }
    const fromAccounts = computed(() => Boolean(st.value.bind || st.value.vendor))
    const finish = () => cancel()
    const signedOut = computed(() => st.value.signedIn === false)
    const joinedName = computed(() => props.flow.secretJoined())
    const desc = computed(() => props.flow.description())
    const elsewhere = computed(() => props.flow.elsewhere?.() ?? '')
    return { st, setRef, onInput, onPaste, onKey, options, pickAccount, accountValue, cancel, finish, fromAccounts, signedOut, joinedName, desc, elsewhere, T: ADD_TEXT, C: CLAIM_TEXT, DOWNLOAD_URL, INSTALL_COMMAND, PASSWORD_PASTE }
  },
  template: `<section class="ad-page" :data-add="st.page" :aria-label="T.titles[st.page]">
    <asn-button level="text" class="ad-back" v-if="!st.secret" :disabled="st.busy" @click="finish">{{ fromAccounts ? T.backAccounts : T.back }}</asn-button>
    <h3 class="ad-title">{{ T.titles[st.page] }}</h3>

    <template v-if="st.page === 'pc'">
      <p class="cc-lead">{{ T.pcLead }}</p>
      <p class="cc-lead">{{ T.pcSupport }}</p>
      <input class="cch-input ad-url" type="text" readonly :value="DOWNLOAD_URL" :aria-label="T.urlLabel" @focus="$event.target.select()">
      <asn-status v-if="st.note" kind="fail" :text="st.note"></asn-status>
      <asn-actions><asn-button class="ad-cancel" @click="cancel">{{ T.cancel }}</asn-button><asn-button class="ad-download" @click="flow.download()">{{ T.download }}</asn-button><asn-button level="primary" class="ad-done" @click="finish">{{ T.done }}</asn-button></asn-actions>
    </template>

    <template v-else-if="elsewhere">
      <p class="cc-lead ad-elsewhere" role="status">{{ elsewhere }}</p>
      <asn-actions><asn-button level="primary" class="ad-done" @click="finish">{{ T.done }}</asn-button></asn-actions>
    </template>

    <template v-else-if="st.page === 'agent'">
      <p class="cc-lead" v-if="st.bind">{{ T.pairTo }}<b>{{ st.bind.account }}</b></p>
      <asn-status v-if="st.again" kind="warn" :text="T.againNote"></asn-status>
      <div class="ad-ways" role="group">
        <asn-button :level="st.way === 'code' ? 'primary' : 'secondary'" class="ad-way-code" :aria-pressed="String(st.way === 'code')" :disabled="st.busy" @click="flow.setWay('code')">{{ T.ways.code }}</asn-button>
        <asn-button :level="st.way === 'password' ? 'primary' : 'secondary'" class="ad-way-password" :aria-pressed="String(st.way === 'password')" :disabled="st.busy" @click="flow.setWay('password')">{{ T.ways.password }}</asn-button>
      </div>
      <asn-status v-if="signedOut" kind="fail" :text="T.needLogin"></asn-status>
      <div class="ad-legend"><span><i class="ad-dot ad-you" aria-hidden="true"></i>{{ T.you }}</span><span><i class="ad-dot" aria-hidden="true"></i>{{ T.agentDoes }}</span></div>
      <ol class="ad-steps">
        <li class="ad-step ad-you">
          <b>{{ T.talk }}</b>
          <p class="cc-paste">{{ st.way === 'password' ? PASSWORD_PASTE : C.paste }}</p>
          <div class="ad-act"><asn-button class="ad-copy-talk" @click="flow.copyTalk()">{{ st.copied === 'talk' ? T.copiedTalk : T.copyTalk }}</asn-button></div>
        </li>
        <template v-if="st.way === 'code'">
          <li class="ad-step"><span>{{ T.agentAsks }}</span></li>
          <li class="ad-step ad-you"><b>{{ T.enterCode }}</b></li>
          <li class="ad-step"><span>{{ T.agentOnline }}</span></li>
        </template>
        <template v-else>
          <li class="ad-step ad-you" v-if="!st.secret"><b>{{ T.makePassword }}</b></li>
          <li class="ad-step ad-you" v-else>
            <b>{{ T.setPassword }}</b>
            <input class="cch-input ad-secret" readonly :type="st.reveal ? 'text' : 'password'" :value="st.secret.key" :aria-label="T.password" autocomplete="off" spellcheck="false">
            <asn-actions><asn-button class="ad-reveal" @click="st.reveal = !st.reveal">{{ st.reveal ? T.hide : T.show }}</asn-button><asn-button class="ad-copy-password" @click="flow.copyPassword()">{{ st.copied === 'password' ? T.copiedPassword : T.copyPassword }}</asn-button></asn-actions>
            <asn-note>{{ T.onceNote }}</asn-note>
            <asn-note>{{ T.clipNote }}</asn-note>
            <asn-status v-if="st.clipNote" :kind="st.clipKind || 'ok'" :text="st.clipNote"></asn-status>
          </li>
          <li class="ad-step"><span>{{ T.agentOnline }}</span><asn-status v-if="joinedName" kind="ok" :text="T.joined(joinedName)"></asn-status></li>
        </template>
      </ol>
      <asn-status v-if="st.note" kind="fail" :text="st.note"></asn-status>
      <asn-status v-if="st.msg" kind="fail" :text="st.msg"></asn-status>
      <asn-actions v-if="st.way === 'code'"><asn-button class="ad-cancel" @click="cancel">{{ T.cancel }}</asn-button><asn-button level="primary" class="ad-next" :disabled="signedOut" @click="flow.toCode()">{{ T.next }}</asn-button></asn-actions>
      <asn-actions v-else-if="!st.secret"><asn-button class="ad-cancel" :disabled="st.busy" @click="cancel">{{ T.cancel }}</asn-button><asn-button level="primary" class="ad-make" :disabled="st.busy || signedOut" @click="flow.makePassword()">{{ T.make }}</asn-button></asn-actions>
      <asn-actions v-else><asn-button level="primary" class="ad-done" @click="finish">{{ T.doneSecret }}</asn-button></asn-actions>
    </template>

    <template v-else-if="st.page === 'host'">
      <asn-status v-if="signedOut" kind="fail" :text="T.needLogin"></asn-status>
      <div class="ad-legend"><span><i class="ad-dot ad-you" aria-hidden="true"></i>{{ T.you }}</span><span><i class="ad-dot" aria-hidden="true"></i>{{ T.hostDoes }}</span></div>
      <ol class="ad-steps">
        <li class="ad-step ad-you">
          <b>{{ T.runCommand }}</b>
          <p class="cc-paste ad-command">{{ INSTALL_COMMAND }}</p>
          <div class="ad-act"><asn-button class="ad-copy-command" @click="flow.copyCommand()">{{ st.copied === 'command' ? T.copiedTalk : T.copyCommand }}</asn-button></div>
        </li>
        <li class="ad-step"><span>{{ T.hostInstalls }}</span></li>
        <li class="ad-step ad-you"><b>{{ T.enterCode }}</b></li>
        <li class="ad-step"><span>{{ T.hostRuns }}</span></li>
      </ol>
      <asn-status v-if="st.note" kind="fail" :text="st.note"></asn-status>
      <asn-actions><asn-button class="ad-cancel" @click="cancel">{{ T.cancel }}</asn-button><asn-button level="primary" class="ad-next" :disabled="signedOut" @click="flow.toCode()">{{ T.next }}</asn-button></asn-actions>
    </template>

    <template v-else-if="st.page === 'code'">
      <p class="cc-lead" v-if="st.req">{{ desc }}</p>
      <p class="cc-lead" v-else>{{ T.codeLead[st.from] }}</p>
      <div class="cc-boxes" role="group" :aria-label="C.boxes">
        <template v-for="(c, i) in st.boxes" :key="i">
          <span class="cc-dash" v-if="i === 4" aria-hidden="true">-</span>
          <input :ref="setRef(i)" class="cc-box" type="text" inputmode="text" maxlength="9" :value="c" :aria-label="C.box(i)" :disabled="st.busy" :autocomplete="i === 0 ? 'one-time-code' : 'off'" autocapitalize="characters" autocorrect="off" spellcheck="false"
            @input="onInput(i, $event)" @paste="onPaste(i, $event)" @keydown="onKey(i, $event)" @focus="$event.target.select()">
        </template>
      </div>
      <template v-if="st.req">
        <asn-note v-if="flow.bindNote()">{{ flow.bindNote() }}</asn-note>
        <asn-status v-if="flow.warning()" kind="fail" :text="flow.warning()"></asn-status>
        <template v-if="!st.req.bind">
          <label class="cch-field"><span class="cch-label">{{ T.nameLabel }}</span><input class="cch-input ad-name" type="text" maxlength="40" v-model="st.name" :disabled="st.busy" @keydown.enter.prevent></label>
          <asn-note v-if="st.req.cloud">{{ T.nameNote }}</asn-note>
          <label class="cch-field" v-if="st.req.cloud"><span class="cch-label">{{ T.accountLabel }}</span>
            <select class="cch-input ad-account" :value="accountValue(st.account)" :disabled="st.busy" @change="pickAccount">
              <option value="">{{ T.noAccount }}</option>
              <option v-for="o in options" :key="o.value" :value="o.value">{{ o.label }}</option>
            </select>
          </label>
          <label class="cch-field"><span class="cch-label">{{ T.idLabel }}</span><input class="cch-input ad-node" type="text" maxlength="32" autocomplete="off" spellcheck="false" v-model="st.nodeId" :disabled="st.busy" @keydown.enter.prevent></label>
        </template>
      </template>
      <asn-status v-if="st.checking || st.busy" kind="busy" :text="st.busy ? T.joining : T.checking"></asn-status>
      <asn-status v-if="st.msg" kind="fail" :text="st.msg"></asn-status>
      <asn-note v-if="!st.req">{{ T.safety }}</asn-note>
      <asn-actions><asn-button class="ad-prev" :disabled="st.busy" @click="flow.fromCode()">{{ T.prev }}</asn-button><asn-button class="ad-read" :disabled="st.busy || Boolean(st.req)" @click="flow.paste()">{{ T.paste }}</asn-button><asn-button level="primary" class="ad-submit" :disabled="!st.req || st.busy" @click="flow.confirm()">{{ flow.confirmLabel() }}</asn-button></asn-actions>
    </template>

    <template v-else-if="st.page === 'joined'">
      <asn-status kind="ok" :text="st.joinedText"></asn-status>
      <asn-actions><asn-button level="primary" class="ad-done" @click="flow.close()">{{ T.done }}</asn-button></asn-actions>
    </template>
  </section>`,
}
