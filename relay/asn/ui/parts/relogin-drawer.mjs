// 手機「重新登入」抽屜的畫面（#2557）。狀態與流程在 lib/relogin-drawer.mjs（createReloginDrawer），這個元件只畫狀態、把按了什麼交回去。
// 每一步抽屜同高、最下方固定三顆等寬按鈕（取消／上一步／下一步），用不到的變灰、位置不動。樣式在 parts/relogin-drawer.css。
import { AsnButton, AsnStatus } from '../lib/ui-kit.mjs'
import { AsnDialog } from '../lib/dialog.mjs'
import { DRAWER_TEXT, HEALTHY_TEXT, buttonsOf, progressOf } from '../lib/relogin-drawer.mjs'

// 這個抽屜在 nav.sheet 裡的名字；m.js 用它呼叫 bindSheetBack（返回鍵，lib/sheet-back.mjs），登記守門 test/sheet-back-registry.test.mjs 認這個匯出
export const SHEET_NAME = 'relogin'

export const AsnReloginDrawer = {
  name: 'AsnReloginDrawer',
  components: { AsnButton, AsnStatus, AsnDialog },
  props: { flow: { type: Object, required: true } },   // createReloginDrawer 回的那一份（state 要是響應式的）
  setup(props) {
    const { computed } = globalThis.Vue
    const st = computed(() => props.flow.state)
    const buttons = computed(() => buttonsOf(st.value))
    const lit = computed(() => progressOf(st.value.step))
    return { st, buttons, lit, T: DRAWER_TEXT, HEALTHY_TEXT }
  },
  // 外殼用共用的 AsnDialog（stack 版面，#1763 D1）：不聚焦任何東西（第 3 步有密碼框，一聚焦手機就彈鍵盤）、點遮罩與 Esc 都不關（登入進行中不該被誤觸關掉；關閉走返回鍵與按鈕）
  template: `<asn-dialog v-if="st.active" layout="stack" mask-class="m-rl-mask" panel-class="m-rl" :aria-label="T.title(st.label)" :panel-attrs="{ 'data-step': st.step }">
      <div class="m-rl-grip" aria-hidden="true"></div>
      <h2 class="m-ops-h">{{ T.title(st.label) }}</h2>
      <div class="m-rl-steps" aria-hidden="true"><i v-for="n in 4" :key="n" :class="{ on: n <= lit, bad: st.step === 'fail' && n === 4 }"></i></div>
      <div class="m-rl-body" aria-live="polite">
        <template v-if="st.step === 'prepare' || st.step === 'signing'">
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
  </asn-dialog>`,
}
