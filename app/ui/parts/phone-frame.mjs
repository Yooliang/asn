import { LineIcon, itemIcon, isDangerItem } from '../lib/chat/line-icons.mjs'
import { emo } from '../lib/chat/text.mjs'
import { UsageIcon } from '../lib/usage/usage-bar.mjs'
import { AsnButton, AsnNote } from '../lib/core/ui-kit.mjs'
import { AsnDialog } from '../lib/core/dialog.mjs'
import { PROJECT_NEW_LABEL } from '../lib/roster/project-menu.mjs'
import { focusMenu, leaveMenu, menuKeydown, openedByKey } from '../lib/core/menu-keys.mjs'

export const AsnPhoneTabs = {
  name: 'AsnPhoneTabs',
  components: { 'line-icon': LineIcon },
  props: {
    tabs: { type: Array, required: true },
    cur: { type: String, default: '' },
    indicator: { type: Number, default: 0 },
    dragging: { type: Boolean, default: false },
    labelOf: { type: Function, default: t => t },
    iconOf: { type: Function, default: () => '' },
    dotOf: { type: Function, default: () => false },
  },
  emits: ['pick'],
  template: `<nav class="m-tabs" :class="{ dragging }" role="tablist" aria-label="大分頁">
    <i class="m-ind" :style="{ transform: 'translateX(' + indicator * 100 + '%)' }" aria-hidden="true"></i>
    <button v-for="t in tabs" :key="t" type="button" role="tab" :data-tab="t" :title="labelOf(t)" :class="{ on: cur === t }" :aria-selected="cur === t" @click="$emit('pick', t)"><line-icon class="m-tab-ic" :name="iconOf(t)" :size="18"></line-icon><span>{{ labelOf(t) }}</span><i class="red" v-if="dotOf(t)"></i></button>
  </nav>`,
}

export const AsnPhoneHead = {
  name: 'AsnPhoneHead',
  props: {
    chat: { type: Boolean, default: false },
    back: { type: Boolean, default: false },
    avatar: { type: String, default: '' },
    avatarClass: { type: String, default: '' },
    title: { type: String, default: '' },
    sub: { type: String, default: '' },
  },
  emits: ['back', 'avatar'],
  template: `<header class="m-head" :class="{ 'm-chathead': chat }">
    <button v-if="back" class="m-icon-btn" type="button" aria-label="返回" @click="$emit('back')"><svg class="m-ic" viewBox="0 0 24 24" width="28" height="28" aria-hidden="true"><path d="M15 4.5L7.5 12 15 19.5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
    <button v-else-if="avatar" class="m-me" type="button" aria-label="設定" @click="$emit('avatar')"><img class="m-pic" :class="avatarClass" :src="avatar" alt="" width="44" height="44"></button>
    <slot v-if="$slots.default"></slot>
    <div v-else class="m-head-tx">
      <div class="m-title">{{ title }}</div>
      <slot name="sub"><div class="m-conn" v-if="sub"><span class="m-conn-tx">{{ sub }}</span></div></slot>
    </div>
    <slot name="right"></slot>
  </header>`,
}

export const AsnPhonePlus = {
  name: 'AsnPhonePlus',
  props: {
    open: { type: Boolean, default: false },
    badge: { type: Number, default: 0 },
  },
  emits: ['toggle', 'close', 'pick'],
  setup(props, { emit }) {
    const { nextTick, ref, watch } = globalThis.Vue
    const btn = ref(null), menu = ref(null)
    let byKey = false
    const toggle = e => { byKey = openedByKey(e); emit('toggle') }
    const onKey = e => { if (props.open) menuKeydown(e, { menu: menu.value, opener: btn.value, shut: () => emit('close') }) }
    watch(() => props.open, async on => {
      if (!on) { leaveMenu(menu.value, btn.value); return }
      if (!byKey) return
      await nextTick()
      focusMenu(menu.value)
    })
    return { btn, menu, toggle, onKey, PROJECT_NEW_LABEL }
  },
  template: `<div class="m-plus-wrap" @keydown="onKey">
    <button class="m-icon-btn" type="button" ref="btn" :aria-label="badge ? '新增，' + badge + ' 個終端等你回答' : '新增'" :title="badge ? '新增（' + badge + ' 個終端等你回答）' : null" aria-haspopup="menu" :aria-expanded="open" @click="toggle"><svg class="m-ic" viewBox="0 0 24 24" width="28" height="28" aria-hidden="true"><path d="M12 4.5v15M4.5 12h15" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/></svg><span class="term-badge" v-if="badge" aria-hidden="true">{{ badge }}</span></button>
    <div class="m-plus-back" v-if="open" @click="$emit('close')"></div>
    <div class="m-plus-menu" v-if="open" ref="menu" role="menu">
      <button type="button" role="menuitem" @click="$emit('pick', 'create')">建立群組</button>
      <button type="button" role="menuitem" @click="$emit('pick', 'join')">加入群組／貼邀請碼</button>
      <button type="button" role="menuitem" @click="$emit('pick', 'launch')">開新夥伴</button>
      <button type="button" role="menuitem" @click="$emit('pick', 'project')">{{ PROJECT_NEW_LABEL }}</button>
    </div>
  </div>`,
}

export const PHONE_CHAT_HEAD_TEMPLATE = `
<header class="m-head m-chathead" :class="view.rootClass">
  <button class="m-icon-btn m-back" type="button" :aria-label="BACK_ARIA" :title="BACK_ARIA" @click="$emit('back')"><svg class="m-ic" viewBox="0 0 24 24" width="28" height="28" aria-hidden="true"><path d="M15 4.5L7.5 12 15 19.5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
  <button class="m-plate" type="button" :class="{ 'is-offline': view.plate.offline }" :aria-label="view.plate.aria" :disabled="view.plate.disabled" @click="$emit('more')"><img class="m-plate-pic" :class="'st-' + friend.status" :src="avatar" alt="" width="28" height="28"><b class="m-plate-name" v-html="emo(view.plate.name)"></b><small class="m-plate-sub" v-if="view.plate.sub"><template v-if="view.plate.busyTag">{{ view.plate.machine }}{{ view.plate.machine ? '・' : '' }}<span class="l-busy">{{ view.plate.state }}</span></template><template v-else>{{ view.plate.sub }}</template></small><small class="m-plate-count" v-if="view.plate.count">{{ view.plate.count }}</small></button>
  <button class="m-icon-btn m-head-term" type="button" v-if="view.term" :class="{ on: view.term.on }" :aria-disabled="view.term.off ? 'true' : null" :aria-label="view.term.label" :title="view.term.label" @click="$emit('term')"><line-icon :name="view.term.line"></line-icon></button>
  <div class="m-head-offline" v-if="view.offline">
    <button class="m-offline-btn" :class="{ 'is-multi': (view.offline.lines || []).length > 1 }" type="button" aria-haspopup="true" :aria-expanded="offlineOpen" :aria-label="view.offline.aria" :title="view.offline.title" @click="$emit('offline')"><template v-if="(view.offline.lines || []).length > 1"><span v-for="(l, i) in view.offline.lines" :key="i" class="m-offline-line">{{ l }}</span></template><template v-else>{{ view.offline.label }}</template></button>
    <div class="m-plus-back" v-if="offlineOpen" @click="$emit('offline')"></div>
    <ul class="m-plus-menu m-offline-menu" v-if="offlineOpen" role="group" :aria-label="view.offline.menu"><li v-for="it in view.offline.items" :key="it.key || it.label" :class="{ 'mem-pick': it.key }" :role="it.key ? 'button' : null" :tabindex="it.key ? 0 : null" :aria-label="it.key ? '開啟和 ' + it.label + ' 的對話' : null" @click="$emit('pick-offline', it)" @keydown.enter.prevent="$emit('pick-offline', it)" @keydown.space.prevent="$emit('pick-offline', it)">{{ it.label }}</li></ul>
  </div>
  <button class="m-icon-btn m-head-call" type="button" v-if="view.call" :disabled="view.call.disabled" aria-label="通話" title="通話" @click="$emit('call')"><line-icon name="call" :size="22"></line-icon></button>
  <button class="m-icon-btn m-head-call m-head-wake" type="button" v-if="view.wake" aria-label="喚醒" title="喚醒" @click="$emit('wake')"><line-icon name="wake" :size="22"></line-icon></button>
  <img class="m-pic" :class="'st-' + friend.status" :src="avatar" alt="" width="44" height="44">
  <div class="m-head-tx">
    <div class="m-title"><span v-html="emo(friend.nick)"></span><template v-if="friend.twinDevice">（{{ friend.twinDevice }}）</template></div>
    <div class="m-conn" v-if="view.status.kind !== 'friend'"><span class="m-conn-tx">{{ view.status.text }}</span></div>
    <div class="m-conn" v-else><span class="m-conn-tx">{{ view.status.text }}<template v-if="view.status.psm"> · <span v-html="emo(view.status.psm)"></span></template></span></div>
  </div>
  <button class="m-icon-btn m-head-more" type="button" :aria-label="MORE_ARIA" v-if="view.more" @click="$emit('more')"><svg class="m-ic" viewBox="0 0 24 24" width="28" height="28" aria-hidden="true"><circle cx="5" cy="12" r="2.4" fill="currentColor"/><circle cx="12" cy="12" r="2.4" fill="currentColor"/><circle cx="19" cy="12" r="2.4" fill="currentColor"/></svg></button>
</header>`

export const AsnPhoneChatHead = {
  name: 'AsnPhoneChatHead',
  components: { LineIcon },
  props: {
    view: { type: Object, required: true },
    friend: { type: Object, required: true },
    avatar: { type: String, default: '' },
    offlineOpen: { type: Boolean, default: false },
  },
  emits: ['back', 'more', 'term', 'offline', 'pick-offline', 'call', 'wake'],
  setup() { return { emo, BACK_ARIA: '回夥伴', MORE_ARIA: '更多操作' } },
  template: PHONE_CHAT_HEAD_TEMPLATE,
}

export const PHONE_OPS_TEMPLATE = `
<asn-dialog layout="stack" class="m-body" :title="view.title" @close="$emit('close')">
    <h2 class="m-ops-h">{{ view.title }}</h2>
    <template v-if="menu">
    <button v-if="view.usage" type="button" class="m-ops-item usage-menu-item" @click="$emit('pick', { kind: 'usage', key: 'usage' })"><usage-icon class="mi-ic" name="coin"></usage-icon><span class="m-opt-t">{{ view.usage.label }}</span></button>
    <button v-if="pin" type="button" class="m-ops-item" @click="$emit('pin')"><line-icon class="mi-ic" name="pin"></line-icon><span class="m-opt-t">{{ pin.label }}</span></button>
    <asn-note v-for="n in view.notes" :key="n">{{ n }}</asn-note>
    <template v-for="i in view.rows" :key="i.key"><div class="ab-sep" v-if="i.sep" role="separator"></div><button type="button" class="m-ops-item" :class="{ off: !i.ok }" :aria-disabled="i.ok ? 'false' : 'true'" :aria-describedby="i.ok ? null : 'ops-why-' + i.key" @click="pickRow(i)"><line-icon class="mi-ic" :class="{ danger: isDangerItem(i) }" :name="itemIcon(i)"></line-icon><span class="m-opt-t">{{ i.label }}</span><small class="asn-why" :id="'ops-why-' + i.key" v-if="!i.ok && i.why">{{ i.why }}</small></button></template>
    <div class="ab-sep" v-if="view.rows.length && view.groups.length" role="separator"></div>
    <button v-for="g in view.groups" :key="g.key" type="button" class="m-ops-item" :class="{ off: g.ok === false }" :aria-disabled="g.ok === false ? 'true' : 'false'" :aria-describedby="g.ok === false ? 'ops-why-' + g.key : null" @click="g.ok === false || $emit('pick', { kind: 'group', key: g.key })"><line-icon class="mi-ic" :name="itemIcon(g)"></line-icon><span class="m-opt-t">{{ g.label }}</span><small class="asn-why" :id="'ops-why-' + g.key" v-if="g.ok === false">{{ g.reason }}</small><small class="m-opt-desc" v-else-if="g.note">{{ g.note }}</small></button>
    <asn-button class="m-ops-cancel" @click="$emit('close')">取消</asn-button>
    </template>
    <slot v-else></slot>
</asn-dialog>`

export const AsnPhoneOpsSheet = {
  name: 'AsnPhoneOpsSheet',
  components: { LineIcon, UsageIcon, AsnButton, AsnNote, AsnDialog },
  props: {
    view: { type: Object, required: true },
    pin: { type: Object, default: null },
    menu: { type: Boolean, default: true },
  },
  emits: ['pick', 'close', 'pin'],
  setup(props, { emit }) {
    const pickRow = row => { if (row.ok) emit('pick', { kind: 'op', key: row.key }) }
    return { itemIcon, isDangerItem, pickRow }
  },
  template: PHONE_OPS_TEMPLATE,
}
