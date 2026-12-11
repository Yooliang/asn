// 手機「授權」抽屜的畫面（#2557）。狀態與流程在 lib/account/relogin-drawer.mjs（createReloginDrawer），這個元件只畫狀態、把按了什麼交回去。
// 每一步抽屜同高、最下方固定三顆等寬按鈕（取消／上一步／下一步），用不到的變灰、位置不動。樣式在 parts/relogin-drawer.css。
import { AsnButton, AsnStatus } from '../lib/core/ui-kit.mjs'
import { DRAWER_TEXT, HEALTHY_TEXT, buttonsOf, progressOf, progressTotal } from '../lib/account/relogin-drawer.mjs'

export const AsnReloginDrawer = {
  name: 'AsnReloginDrawer',
  components: { AsnButton, AsnStatus },
  props: { flow: { type: Object, required: true } },   // createReloginDrawer 回的那一份（state 要是響應式的）
  setup(props) {
    const { computed } = globalThis.Vue
    const st = computed(() => props.flow.state)
    const buttons = computed(() => buttonsOf(st.value))
    const lit = computed(() => progressOf(st.value.step, st.value.needsPair))
    const total = computed(() => progressTotal(st.value.needsPair))
    return { st, buttons, lit, total, T: DRAWER_TEXT, HEALTHY_TEXT }
  },
  template: `<div class="m-ops m-rl-mask" v-if="st.active">
    <section class="m-ops-panel m-rl" data-toast-anchor="sheet" role="dialog" aria-modal="true" :aria-label="T.title(st.label)" :data-step="st.step">
      <div class="m-rl-grip" aria-hidden="true"></div>
      <h2 class="m-ops-h">{{ T.title(st.label) }}</h2>
      <div class="m-rl-steps" aria-hidden="true"><i v-for="n in total" :key="n" :class="{ on: n <= lit, bad: st.step === 'fail' && n === total }"></i></div>
      <div class="m-rl-body" aria-live="polite">
        <template v-if="st.step === 'pair'">
          <asn-status kind="fail" v-if="st.note" :text="st.note"></asn-status>
          <p class="m-rl-main">{{ st.note ? T.rePairTitle : T.pairTitle(st.label) }}</p>
          <p class="m-rl-sub">{{ st.note ? T.rePairNote : T.pairNote }}</p>
        </template>
        <template v-else-if="st.step === 'verify'">
          <p class="m-rl-main">{{ T.verifyTitle(st.label) }}</p>
          <p class="m-rl-sub">{{ T.verifyNote }}</p>
          <asn-button class="m-rl-opt" v-for="(o, i) in st.options" :key="o" :disabled="st.picking" @click="flow.choose(i)">{{ o }}</asn-button>
          <asn-button class="m-rl-opt none" :disabled="st.picking" @click="flow.choose(-1)">{{ T.verifyNone }}</asn-button>
        </template>
        <template v-else-if="st.step === 'pairCode'">
          <label class="m-rl-field"><span class="m-rl-main">{{ T.pairCodeTitle }}</span><input class="set-input m-ops-input" type="text" v-model="st.pairCode" :placeholder="T.pairCodeHint" autocomplete="off" autocapitalize="characters" spellcheck="false" @keydown.enter.prevent="flow.press('next')"></label>
          <asn-status kind="fail" v-if="st.pairError" :text="st.pairError"></asn-status>
          <p class="m-rl-sub">{{ T.pairCodeNote }}</p>
        </template>
        <template v-else-if="st.step === 'prepare' || st.step === 'signing'">
          <span class="m-rl-spin" aria-hidden="true"></span>
          <p class="m-rl-main">{{ st.step === 'prepare' ? T.prepare(st.label) : T.signing(st.label) }}</p>
          <p class="m-rl-sub">{{ st.step === 'prepare' ? T.prepareNote : T.signingNote }}</p>
          <p class="m-rl-sub" v-if="st.step === 'prepare' && st.note">{{ st.note }}</p>
        </template>
        <template v-else-if="st.step === 'open' && st.req">
          <asn-status kind="fail" v-if="st.note" :text="st.note"></asn-status>
          <p class="m-rl-main">{{ T.openLead(st.account) }}</p>
          <asn-button class="m-rl-big" level="primary" @click="flow.openLink()">{{ T.openPage }}</asn-button>
          <asn-status kind="fail" v-if="st.openErr" :text="st.openErr"></asn-status>
          <p class="m-rl-sub">{{ T.meta(st.req.linkHost, st.req.fingerprint, st.left) }}</p>
        </template>
        <template v-else-if="st.step === 'code'">
          <label class="m-rl-field"><span class="m-rl-main">{{ T.codeLabel }}</span><input class="set-input m-ops-input" type="password" v-model="st.code" :placeholder="T.codeHint" autocomplete="off" autocapitalize="off" spellcheck="false" @keydown.enter.prevent="flow.press('next')"></label>
          <asn-button class="m-rl-paste" @click="flow.paste()">{{ T.paste }}</asn-button>
          <asn-status kind="fail" v-if="st.error" :text="st.error"></asn-status>
          <p class="m-rl-sub">{{ T.left(st.left) }}</p>
        </template>
        <template v-else-if="st.step === 'ok'">
          <span class="m-rl-mark ok" aria-hidden="true">✓</span>
          <p class="m-rl-main big">{{ st.healthy ? T.healthy : T.ok }}</p>
          <p class="m-rl-sub">{{ st.healthy ? HEALTHY_TEXT : T.okNote }}</p>
        </template>
        <template v-else-if="st.step === 'fail'">
          <span class="m-rl-mark bad" aria-hidden="true">!</span>
          <p class="m-rl-main big">{{ T.fail }}</p>
          <p class="m-rl-sub">{{ st.reason }}</p>
        </template>
      </div>
      <div class="m-rl-btns">
        <asn-button v-for="b in buttons" :key="b.key" :class="'m-rl-' + b.key" :level="b.key === 'next' && b.on ? 'primary' : 'secondary'" :disabled="!b.on" @click="flow.press(b.key)">{{ b.text }}</asn-button>
      </div>
    </section>
  </div>`,
}
