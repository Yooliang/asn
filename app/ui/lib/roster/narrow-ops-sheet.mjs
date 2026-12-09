// 電腦窄版對話頁的「⋯」選單元件（#3179 階段 4 的 PR-1；掛上去是 PR-2）：長相、項目與順序和手機（pages/m/m.html 的 ⋯ 選單，選單那一頁）一樣——
// 底部浮層、標題是夥伴名字、用量（關掉用量列後才有）、同一個原因只寫一次的說明、管理項目（喚醒、切換模型排最前，不能按的變灰並寫原因）、
// 邀請與群組項目、取消。手機長按名單才有的「置頂」不在這裡（窄版名單的長按選單是名單自己的）。
// 項目全來自 narrowOpsView（lib/roster/narrow-chat-view.mjs，用手機同一份 buildPartnerMenu／sharedWhy／chatGroupItems）；
// 這裡只畫出來與發事件：pick（{ kind: 'usage' | 'op' | 'group', key }，按了變灰的項目不發）、close（點外面、取消）。
// 按下去做什麼（改名、切換模型、邀請…）由 PR-2 接到電腦現有的對話框，不在這裡。手機改了選單，由 narrow-phone-drift.test.mjs 逼這裡跟著改。
import { LineIcon, itemIcon, isDangerItem } from '../chat/line-icons.mjs'
import { UsageIcon } from '../usage/usage-bar.mjs'

const TEMPLATE = `
<div class="m-ops" @click.self="$emit('close')">
  <section class="m-ops-panel" data-toast-anchor="sheet" role="dialog" aria-modal="true" :aria-label="view.title">
    <h2 class="m-ops-h">{{ view.title }}</h2>
    <button v-if="view.usage" type="button" class="m-ops-item usage-menu-item" @click="$emit('pick', { kind: 'usage', key: 'usage' })"><usage-icon class="mi-ic" name="coin"></usage-icon><span class="m-opt-t">{{ view.usage.label }}</span></button>
    <p class="m-ops-shared" v-for="n in view.notes" :key="n" role="note">{{ n }}</p>
    <button v-for="i in view.rows" :key="i.key" type="button" class="m-ops-item" :class="{ off: !i.ok }" :aria-disabled="i.ok ? 'false' : 'true'" :aria-describedby="i.ok ? null : 'ops-why-' + i.key" @click="pickRow(i)"><line-icon class="mi-ic" :class="{ danger: isDangerItem(i) }" :name="itemIcon(i)"></line-icon><span class="m-opt-t">{{ i.label }}</span><small class="m-opt-why" :id="'ops-why-' + i.key" v-if="!i.ok && i.why">{{ i.why }}</small></button>
    <button v-for="g in view.groups" :key="g.key" type="button" class="m-ops-item" @click="$emit('pick', { kind: 'group', key: g.key })"><line-icon class="mi-ic" :name="itemIcon(g)"></line-icon><span class="m-opt-t">{{ g.label }}</span></button>
    <button type="button" class="m-btn m-ops-cancel" @click="$emit('close')">取消</button>
  </section>
</div>`

/**
 * <narrow-ops-sheet :view="narrowOpsView(...)" @pick="..." @close="...">
 * view 是 narrowOpsView 的結果。管理項目變灰（ok 為假）時按了不發 pick，原因（why）就寫在那一列下面。
 */
export const NarrowOpsSheet = {
  name: 'NarrowOpsSheet',
  components: { LineIcon, UsageIcon },
  props: { view: { type: Object, required: true } },
  emits: ['pick', 'close'],
  setup(props, { emit }) {
    const pickRow = row => { if (row.ok) emit('pick', { kind: 'op', key: row.key }) }
    return { itemIcon, isDangerItem, pickRow }
  },
  template: TEMPLATE,
}

// 給守門測試對照手機原始碼用：選單的範本原文
export const NARROW_OPS_TEMPLATE = TEMPLATE
