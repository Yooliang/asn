import { withoutHeldText } from '../../../supabase/functions/_shared/held_rows.ts'
import { createRoomHub } from '../../ui/lib/rooms/room-hub.mjs'
import { createMemoryLedger } from '../../ui/lib/link/ledger-memory.mjs'

export const ROOM = 'r-0123456789ab'
export const ME_KEY = '~u:11111111-1111-4111-8111-111111111111'
const AMEI = 'x:amei'
const THUMB = 'data:image/webp;base64,UklGRhIAAABXRUJQVlA4TAYAAAAvAAAAAAfQ//73v/+BiOh/AAA='
const at = n => new Date(Date.parse('2026-12-29T01:00:00Z') + n * 1000).toISOString()

export function roomBackend({ visibleFrom = 0 } = {}) {
  const rows = []
  const calls = []
  let read = 0
  const readers = new Map()
  const receipt = r => (r.relation === 'mine' && r.from_kind !== 'system'
    ? { read_count: readers.get(r.seq) ?? 0, read_total: 1, read_by: readers.has(r.seq) ? [{ key: AMEI, name: '小美' }] : [], unread_by: readers.has(r.seq) ? [] : [{ key: AMEI, name: '小美' }] }
    : {})
  const shown = r => ({ ...r, ...receipt(r) })
  const near = () => rows.filter(r => r.seq > Math.max(visibleFrom, rows.length - 40) && r.from_kind !== 'system')
  return {
    rows, calls, on: true,
    get read() { return read },
    say(body, over = {}) {
      const seq = rows.length + 1
      rows.push({ seq, from: AMEI, from_name: '小美', from_kind: 'human', relation: 'other', trust: 'member', from_label: '小美', from_display_label: '小美', from_owner_name: null, body, mentions: [], at: at(seq), is_seed: false, wake_ok: true, reply_to: null, wake_info: null, for_me: false, ...over })
      return seq
    },
    mine(body, over = {}) { return this.say(body, { from: ME_KEY, from_name: '我', relation: 'mine', trust: 'owner', from_label: '我', from_display_label: '我', ...over }) },
    photo(body) { const seq = rows.length + 1; return this.say(body, { attachments: [{ id: `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`, kind: 'image', name: `p${seq}.webp`, mime: 'image/webp', bytes: 9, width: 1, height: 1, thumb: THUMB, expires_at: at(seq + 9999), expired: false }] }) },
    system(body) { return this.say(body, { from: 'system', from_name: '系統', from_kind: 'system', relation: 'system', from_label: '系統', from_display_label: '系統' }) },
    seen(seq) { readers.set(seq, 1) },
    woke(seq, info) { rows[seq - 1].wake_info = info },
    last: () => rows.length,
    pushed: from => rows.filter(r => r.seq >= from).map(r => structuredClone(shown(r))),
    async rooms() {
      const unread = rows.filter(r => r.seq > read && r.relation !== 'mine' && r.from_kind !== 'system').length
      const top = rows.at(-1)
      return structuredClone({ rooms: [{ id: ROOM, name: '測試', last_seq: rows.length, last_at: top?.at, last_body: top?.body, mine: [{ member: ME_KEY, unread }], members: [{ key: ME_KEY, name: '我', kind: 'human' }, { key: AMEI, name: '小美', kind: 'human' }] }], signed: true, ...(this.on ? { dm_rooms: true } : {}) })
    },
    async readRoom(args) {
      calls.push(args)
      const got = rows.filter(r => r.seq > Math.max(visibleFrom, args.since)).slice(0, args.limit)
      if (args.mark && got.length) read = Math.max(read, got.at(-1).seq)
      return structuredClone({
        messages: withoutHeldText(got.map(shown), args.held_to), last_seq: rows.length,
        reads: near().filter(r => r.relation === 'mine').map(r => ({ seq: r.seq, ...receipt(r) })),
        wakes: near().filter(r => r.wake_info).map(r => ({ seq: r.seq, wake_info: r.wake_info })),
        my_cards: [], my_card_requests: [],
      })
    },
  }
}

export function hubOn(backend, { ledger = null } = {}) {
  const dm = { on: false }
  const base = { rooms: () => backend.rooms(), read: args => backend.readRoom(args), post: async () => ({}), attach: async () => ({}) }
  const hub = createRoomHub({ roomApi: base, dm, ledger, groupApi: { confirmList: async () => ({ confirms: [] }) }, selfNode: 'web1', windowName: '', photos: true, onRooms: r => { dm.on = r.dm_rooms === true } })
  return { hub, dm }
}

export const memoryLedger = createMemoryLedger
