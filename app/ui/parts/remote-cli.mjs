import { AsnButton } from '../lib/core/ui-kit.mjs'
import { AsnAccountAction } from './account-action.mjs'
import { NewGuideCard } from '../lib/device/new-computer-guide-view.mjs'
import { remoteDeviceActs, remoteLoginTargets } from '../lib/mobile/remote-cli.mjs'

const loginAction = (node, label) => `<asn-account-action v-if="loginOn(${node})" layout="stack" :stage="lg.stage" :ok="lg.ok" :title="lg.stage === 'show' ? T.forWhom(lg.name || ${label}, V[lg.vendor]) : T.confirmTitle(${label}, V[lg.vendor])" :body="lg.stage === 'show' ? T.howTo : T.confirmBody(V[lg.vendor])" :need="T.confirmNeed" :yes="T.yes" :no="T.no" :text="lg.text" :close="T.close" :open="T.open" :error="lg.openErr" :code="lg.code" :left="T.left(lg.left)" @yes="flow.login.yes()" @no="flow.login.no()" @close="flow.login.close()" @open="flow.login.openPage()"></asn-account-action>`

const shared = flow => ({ lg: flow.login.st, T: flow.LOGIN_TEXT, V: flow.LOGIN_VENDORS, loginOn: (node, vendor = flow.login.st.vendor) => Boolean(flow.LOGIN_VENDORS[flow.login.st.vendor]) && flow.login.st.vendor === vendor && flow.login.st.node === node && flow.login.st.stage !== 'idle' })

export const AsnRemoteCliBox = {
  name: 'AsnRemoteCliBox',
  components: { AsnButton, AsnAccountAction, NewGuideCard },
  props: { flow: { type: Object, required: true }, dev: { type: Object, required: true }, installUi: { type: Boolean, default: false }, guide: { type: Object, default: null }, reloginBox: { type: Object, default: null } },
  emits: ['relogin-yes', 'relogin-no', 'relogin-close'],
  setup(props) {
    const { computed, watch, onBeforeUnmount } = globalThis.Vue
    const acts = computed(() => remoteDeviceActs(props.dev, props.installUi))
    const node = computed(() => props.dev.key)
    const label = computed(() => props.dev.label)
    const su = props.flow.setup.st
    const setupOn = computed(() => su.node === node.value && su.stage !== 'idle')
    watch(node, (now, was) => { if (was && now !== was) props.flow.leave(was) })
    onBeforeUnmount(() => props.flow.leave(node.value))
    return { ...shared(props.flow), acts, node, label, su, setupOn, S: props.flow.SETUP_TEXT }
  },
  template: `<new-guide-card v-if="guide && guide.on" :rows="guide.rows" :hint="guide.hint" @act="guide.press" @site="guide.site" @hide="guide.hide"></new-guide-card>
    <div class="ng-reshow-wrap" v-else-if="guide && guide.reshow"><button type="button" class="ng-reshow" @click="guide.show">{{ guide.showText }}</button></div>
    <asn-account-action v-if="reloginBox" v-bind="reloginBox" @yes="$emit('relogin-yes')" @no="$emit('relogin-no')" @close="$emit('relogin-close')"></asn-account-action>
    <div class="m-dv-remote" v-if="acts.install || acts.login.length || setupOn || loginOn(node)">
      <div class="m-dv-sbtns" v-if="acts.install || acts.login.length">
        <asn-button class="m-dv-install" v-if="acts.install" @click="flow.setup.ask(node)">{{ S.button }}</asn-button>
        <asn-button class="m-dv-codex" v-for="k in acts.login" :key="k" @click="flow.login.ask(node, k)">{{ T.button(V[k]) }}</asn-button>
      </div>
      <asn-account-action v-if="setupOn" layout="stack" alert-on-fail :stage="su.stage" :ok="su.ok" :title="S.confirmTitle(label)" :body="S.confirmBody" :need="S.confirmNeed" :yes="S.yes" :no="S.no" :lead="su.lead" :text="su.text" :note="su.note ? S.replaced + '：' + su.note : ''" :close="S.close" @yes="flow.setup.yes()" @no="flow.setup.no()" @close="flow.setup.close()"></asn-account-action>
      ${loginAction('node', 'label')}
    </div>`,
}

export const AsnRemoteLoginRows = {
  name: 'AsnRemoteLoginRows',
  components: { AsnButton, AsnAccountAction },
  props: { flow: { type: Object, required: true }, devs: { type: Array, default: () => [] } },
  setup(props) {
    const { computed, watch, onBeforeUnmount } = globalThis.Vue
    const targets = computed(() => remoteLoginTargets(props.devs))
    const lg = props.flow.login.st
    const here = computed(() => targets.value.some(t => t.node === lg.node && t.vendor === lg.vendor))
    watch(here, (now, was) => { if (was && !now) props.flow.login.reset() })
    onBeforeUnmount(() => props.flow.login.reset())
    return { ...shared(props.flow), targets }
  },
  template: `<ul class="m-dv-logins" v-if="targets.length">
      <li class="m-dv-loginrow" v-for="t in targets" :key="t.node + t.vendor" :data-login="t.node + '|' + t.vendor">
        <span class="m-dv-devname"><span class="m-dv-devn">{{ t.label }}</span><small class="m-fine">{{ T.pending(V[t.vendor]) }}</small></span>
        <asn-button @click="flow.login.ask(t.node, t.vendor)">{{ T.button(V[t.vendor]) }}</asn-button>
        ${loginAction("t.node, t.vendor", "t.label")}
      </li>
    </ul>`,
}
