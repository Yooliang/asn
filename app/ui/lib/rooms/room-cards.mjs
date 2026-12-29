import { AsnButton } from '../core/ui-kit.mjs'
import { givenLabel, isAiMember, safeLabel } from './groups.mjs'
import { COLLAB_TEXT } from './collab.mjs'
import { memberMentionLabel } from '../chat/mention.mjs'
import { mentionedIn } from '../chat/mention-match.mjs'

export const ROOM_CARDS_TEXT = Object.freeze({
  button: '可用額度',
  list: '你對這個群組裡每個 AI 的可用額度',
  left: (kind, n) => `${kind} 剩 ${n}`,
  short: (ask, exec) => `詢問 ${ask}・執行 ${exec}`,
  out: '沒額度',
  unlimited: '不限',
  none: '這個群組裡還沒有要用卡片的 AI',
  hint: '輸入訊息，打 @ 點名 AI 才會回',
  warn: (ai, owner) => `${ai}沒額度了，可以請主人${owner || ''}補；照樣能跟大家聊天`,
})

const count = v => (Number.isInteger(v) && v >= 0 ? v : null)

export function roomCardRows(myCards, members) {
  if (!Array.isArray(myCards)) return null
  const list = (Array.isArray(members) ? members : []).filter(m => m && typeof m === 'object')
  const rows = [], seen = new Set()
  for (const c of myCards) {
    if (!c || typeof c !== 'object') continue
    const m = typeof c.ai === 'string' && c.ai ? list.find(x => x.key === c.ai) : null
    const label = m ? memberMentionLabel(m) : safeLabel(c.name)
    if (!label || seen.has(label)) continue
    seen.add(label)
    const ask = count(c.ask), exec = count(c.exec)
    rows.push({ key: `ai:${label}`, label, ask, exec, out: ask === 0, unlimited: false, owner: givenLabel(m?.owner_name) })
  }
  for (const m of list) {
    if (!isAiMember(m) || m.mine !== true) continue
    const label = memberMentionLabel(m)
    if (!label || seen.has(label)) continue
    seen.add(label)
    rows.push({ key: `own:${label}`, label, ask: null, exec: null, out: false, unlimited: true, owner: '' })
  }
  return rows
}

export function cardNote(row) {
  if (!row) return ''
  if (row.unlimited) return ROOM_CARDS_TEXT.unlimited
  if (row.out) return ROOM_CARDS_TEXT.out
  return row.ask === null || row.exec === null ? '' : ROOM_CARDS_TEXT.short(row.ask, row.exec)
}

export function withCardNotes(targets, rows) {
  const list = Array.isArray(targets) ? targets : []
  if (!Array.isArray(rows)) return list
  const by = new Map(rows.map(r => [r.label, r]))
  return list.map(t => {
    const row = t?.kind === 'ai' ? by.get(t.label) : null
    if (!row) return t
    const cards = cardNote(row)
    return { ...t, ...(cards ? { cards } : {}), ...(row.out ? { off: true } : {}) }
  })
}

export function cardWarn(draft, rows) {
  const outs = (Array.isArray(rows) ? rows : []).filter(r => r?.out)
  if (!outs.length) return ''
  const hit = mentionedIn(draft, outs.map(r => r.label))
  const row = hit.length ? outs.find(r => r.label === hit[0]) : null
  return row ? ROOM_CARDS_TEXT.warn(row.label, row.owner) : ''
}

export const AsnRoomCards = {
  name: 'AsnRoomCards',
  components: { AsnButton },
  props: {
    rows: { type: Array, default: () => [] },
    warn: { type: String, default: '' },
  },
  setup(props) {
    const { ref, computed, watch, onBeforeUnmount } = globalThis.Vue
    const open = ref(false), root = ref(null)
    const items = computed(() => props.rows.map(r => ({ ...r, ask: r.unlimited ? '' : ROOM_CARDS_TEXT.left(COLLAB_TEXT.ask, r.ask ?? '?'), exec: r.unlimited ? '' : ROOM_CARDS_TEXT.left(COLLAB_TEXT.exec, r.exec ?? '?') })))
    const onOutside = e => { if (!root.value?.contains(e.target)) open.value = false }
    const onKey = e => { if (e.key === 'Escape') open.value = false }
    const unhook = () => { window.removeEventListener('pointerdown', onOutside, true); window.removeEventListener('keydown', onKey) }
    watch(open, on => { unhook(); if (on) { window.addEventListener('pointerdown', onOutside, true); window.addEventListener('keydown', onKey) } })
    onBeforeUnmount(unhook)
    return { open, root, items, T: ROOM_CARDS_TEXT }
  },
  template: `<div class="room-cards" ref="root">
    <p class="room-cards-warn" role="status" v-if="warn">{{ warn }}</p>
    <asn-button class="room-cards-btn" :aria-expanded="open ? 'true' : 'false'" @click="open = !open">{{ T.button }}</asn-button>
    <ul class="room-cards-list" v-if="open" :aria-label="T.list">
      <li v-if="!items.length" class="room-cards-none">{{ T.none }}</li>
      <li v-for="r in items" :key="r.key" class="room-cards-row" :class="{ off: r.out }">
        <span class="room-cards-ai">{{ r.label }}</span>
        <span class="room-cards-n" v-if="r.unlimited">{{ T.unlimited }}</span>
        <template v-else><span class="room-cards-n">{{ r.ask }}</span><span class="room-cards-n">{{ r.exec }}</span></template>
        <small class="room-cards-out" v-if="r.out">{{ T.out }}</small>
      </li>
    </ul>
  </div>`,
}
