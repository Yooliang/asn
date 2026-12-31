import { placeMenu, placeSubmenu, submenuNext } from '../roster/menu-place.mjs'
import { AsnButton } from '../core/ui-kit.mjs'
import { winSize } from '../core/win-size.mjs'
import { mentionOptions } from './mention.mjs'
import { hasMention } from './mention-match.mjs'
import { initial, plain } from './text.mjs'

export const MSG_MENU_TEXT = Object.freeze({
  menu: '訊息選單', reply: '回覆', mention: '標記別人', copy: '複製', select: '選取文字', share: '分享',
  noShare: '這裡不能直接分享，請改用「複製」', search: '搜尋成員', type: '打字找人', none: '找不到這位成員', done: '完成',
})

const ICON = Object.freeze({
  reply: '<path d="M10 9V5l-7 7 7 7v-4c5 0 8 1.5 11 5-1-6-4-11-11-11z"/>',
  mention: '<circle cx="12" cy="12" r="4"/><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8"/>',
  copy: '<path d="M9 8h11v13H9z"/><path d="M5 16V3h11"/>',
  select: '<path d="M5 4h6M8 4v16M5 20h6M14 10h6M14 14h6"/>',
  share: '<path d="M12 15V3M8 7l4-4 4 4M5 12v9h14v-9"/>',
})

export function msgMenuItems({ room = false, targets = [], canShare = false, words = true } = {}) {
  const keys = ['reply', ...(room && targets.length ? ['mention'] : []), ...(words ? ['copy', 'select', 'share'] : [])]
  return keys.map(key => ({ key, label: MSG_MENU_TEXT[key], icon: ICON[key], more: key === 'mention', why: key === 'share' && !canShare ? MSG_MENU_TEXT.noShare : '' }))
}

export function draftWithMention(draft, label, targets = []) {
  const text = String(draft ?? '')
  return hasMention(text, label, targets.map(t => t.label)) ? text : `@${label} ${text}`
}

export function liftLayout({ rect, menu, view, mine = false, gap = 8, edge = 8 }) {
  const across = (x, w) => Math.max(edge, Math.min(x, view.w - w - edge))
  const width = Math.min(rect.width, view.w - edge * 2)
  const height = Math.max(Math.min(rect.height, view.h - menu.h - gap - edge * 2), Math.min(rect.height, 48))
  const top = Math.max(edge, Math.min(rect.top, view.h - edge - menu.h - gap - height))
  return {
    bubble: { left: across(rect.left, width), top, width, maxHeight: height },
    menu: { left: across(mine ? rect.left + rect.width - menu.w : rect.left, menu.w), top: Math.max(edge, Math.min(top + height + gap, view.h - edge - menu.h)) },
  }
}

const bare = v => String(v).replace(/\s+/g, '')

export function selectedIn(el, win = globalThis.window) {
  const s = win?.getSelection?.()
  if (!s || s.isCollapsed || !s.rangeCount) return ''
  const all = s.getRangeAt(0), own = all.cloneRange()
  if (!el.contains(all.startContainer)) own.setStart(el, 0)
  if (!el.contains(all.endContainer)) own.setEnd(el, el.childNodes.length)
  return own.toString() === all.toString() || bare(own) === bare(s) ? String(s).replace(/\n+$/, '') : ''
}

export const selectAll = (el, win = globalThis.window) => { if (el) win?.getSelection?.()?.selectAllChildren(el) }

const px = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, `${v}px`]))

const MsgMembers = {
  name: 'MsgMembers',
  props: { targets: { type: Array, default: () => [] }, placeholder: { type: String, default: '' }, focus: { type: Boolean, default: false } },
  emits: ['tag'],
  setup(props, { emit }) {
    const { ref, computed, onMounted } = globalThis.Vue
    const query = ref(''), box = ref(null)
    const list = computed(() => mentionOptions(props.targets, query.value))
    const first = e => { if (!e.isComposing && list.value[0]) emit('tag', list.value[0].label) }
    onMounted(() => { if (props.focus) box.value?.focus({ preventScroll: true }) })
    return { query, box, list, first, initial, plain, TEXT: MSG_MENU_TEXT }
  },
  template: `<input ref="box" v-model="query" class="msg-menu-search" type="text" :placeholder="placeholder" :aria-label="placeholder" @keydown.enter.prevent="first">
<div class="msg-menu-list" role="group">
  <button v-for="t in list" :key="t.label" type="button" role="menuitem" class="msg-menu-item msg-menu-member" @click="$emit('tag', t.label)"><span class="spk-av" :class="'is-' + t.kind" aria-hidden="true">{{ initial(plain(t.label)) }}</span><span class="msg-menu-label">{{ t.label }}</span><small class="who-badge" :class="'is-' + t.kind" v-if="t.badge">{{ t.badge }}</small></button>
  <p class="msg-menu-none" v-if="!list.length">{{ TEXT.none }}</p>
</div>`,
}

export const MsgMenu = {
  name: 'MsgMenu',
  components: { AsnButton, MsgMembers },
  props: { state: { type: Object, required: true }, items: { type: Array, required: true }, targets: { type: Array, default: () => [] } },
  emits: ['pick', 'tag', 'close', 'body'],
  setup(props, { emit }) {
    const { ref, reactive, watch, nextTick, onMounted, onBeforeUnmount } = globalThis.Vue
    const panelEl = ref(null), subEl = ref(null), bubbleEl = ref(null)
    const page = ref('main'), sub = ref({ open: false })
    const { left, top, width } = props.state.rect
    const pos = reactive({ bubble: px({ left, top, width }), menu: { visibility: 'hidden' }, sub: { visibility: 'hidden' } })

    async function layout() {
      await nextTick()
      const el = panelEl.value, s = props.state
      if (!el) return
      const size = { w: el.offsetWidth, h: el.offsetHeight }
      if (s.mode === 'mouse') { const p = placeMenu(s.at, size, winSize()); pos.menu = px({ left: p.x, top: p.y }); return }
      const l = liftLayout({ rect: s.rect, menu: size, view: winSize(), mine: s.mine })
      pos.bubble = px(l.bubble)
      pos.menu = px(l.menu)
    }
    async function placeSub(anchor) {
      await nextTick()
      const el = subEl.value
      if (!el) return
      const p = placeSubmenu(anchor, { w: el.offsetWidth, h: el.offsetHeight }, winSize())
      pos.sub = px({ left: p.x, top: p.y })
    }
    function step(what, anchor) {
      const next = submenuNext(sub.value, what)
      const opened = next.open && !sub.value.open
      sub.value = { open: next.open }
      if (opened) { pos.sub = { visibility: 'hidden' }; void placeSub(anchor) }
      return next.consumed
    }
    function choose(item, e) {
      if (item.why) return
      if (!item.more) { emit('pick', item.key); return }
      if (props.state.mode === 'touch') { page.value = 'members'; void layout(); return }
      step('hover', e.currentTarget.getBoundingClientRect())
    }
    const enter = (item, e) => { if (props.state.mode === 'mouse') step(item.more ? 'hover' : 'leave', e.currentTarget.getBoundingClientRect()) }
    const toMain = () => { page.value = 'main'; void layout() }
    function onKey(e) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const items = [...(panelEl.value?.querySelectorAll('.msg-menu-item:not([aria-disabled])') ?? [])]
        if (!items.length || !panelEl.value?.contains(e.target)) return
        e.preventDefault()
        const at = items.indexOf(e.target.closest('.msg-menu-item'))
        const next = at < 0 ? (e.key === 'ArrowDown' ? 0 : items.length - 1) : (at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
        items[next].focus({ preventScroll: true })
        return
      }
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopImmediatePropagation()
      if (step('escape')) return
      if (page.value === 'members') toMain()
      else emit('close')
    }
    let seenWidth = winSize().w
    const onResize = () => { if (winSize().w !== seenWidth) emit('close'); else void layout() }
    watch(() => props.state.selecting, async on => { if (!on) return; await nextTick(); selectAll(bubbleEl.value) })
    onMounted(() => {
      window.addEventListener('keydown', onKey, true)
      window.addEventListener('resize', onResize)
      void layout().then(() => { if (props.state.mode === 'mouse') panelEl.value?.focus({ preventScroll: true }) })
    })
    onBeforeUnmount(() => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('resize', onResize)
    })
    return { panelEl, subEl, bubbleEl, page, sub, pos, choose, enter, toMain, TEXT: MSG_MENU_TEXT }
  },
  template: `<div class="msg-menu-layer" :class="['is-' + state.mode, { 'asn-frost': state.mode === 'touch' }]" @click.self="$emit('close')" @contextmenu.self.prevent="$emit('close')" @touchstart.stop @touchmove.stop>
  <div class="msgs msg-lift-ctx" v-if="state.mode === 'touch'">
    <div class="msg msg-lift-ctx" :class="[state.align, { mine: state.mine, 'l-cont': state.cont }]">
      <div class="m-main msg-lift-ctx">
        <div class="msg-lift-ctx" :class="{ 'l-line': state.line }">
          <div ref="bubbleEl" class="m-body md-on msg-lift" :class="[state.tone, { 'asn-selectable': state.selecting }]" :style="pos.bubble" v-html="state.html" @click="$emit('body', $event)" @contextmenu.stop></div>
        </div>
      </div>
    </div>
  </div>
  <div ref="panelEl" class="msg-menu" role="menu" tabindex="-1" :aria-label="TEXT.menu" :style="pos.menu" v-if="!state.selecting">
    <template v-if="page === 'main'">
      <button v-for="it in items" :key="it.key" type="button" role="menuitem" class="msg-menu-item" :data-key="it.key" :class="{ on: it.more && sub.open }" :aria-disabled="it.why ? 'true' : null" :aria-haspopup="it.more ? 'menu' : null" @click="choose(it, $event)" @pointerenter="enter(it, $event)" @keydown.right.prevent="it.more && choose(it, $event)">
        <span class="msg-menu-label">{{ it.label }}<small class="asn-why" v-if="it.why">{{ it.why }}</small></span>
        <span class="msg-menu-more" v-if="it.more" aria-hidden="true">›</span>
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" v-html="it.icon"></svg>
      </button>
    </template>
    <template v-else>
      <button type="button" class="msg-menu-item msg-menu-back" @click="toMain"><span aria-hidden="true">‹</span><span class="msg-menu-label">{{ TEXT.mention }}</span></button>
      <msg-members :targets="targets" :placeholder="TEXT.search" @tag="label => $emit('tag', label)"></msg-members>
    </template>
  </div>
  <div ref="subEl" class="msg-menu msg-menu-sub" role="menu" :style="pos.sub" v-if="sub.open">
    <msg-members focus :targets="targets" :placeholder="TEXT.type" @tag="label => $emit('tag', label)"></msg-members>
  </div>
  <asn-button level="primary" class="msg-menu-done" v-if="state.selecting" @click="$emit('close')">{{ TEXT.done }}</asn-button>
</div>`,
}
