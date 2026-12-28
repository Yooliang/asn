import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { bellJobs } from '../../ui/lib/rooms/bell-rooms.mjs'
import { memStore } from '../helpers.mjs'
import { linkWorld, ME, settle, until } from '../helpers/web-link-rig.mjs'

const MAIL = {
  id: '6d0c5a0e-3b0f-4a52-9c1d-2f7f6b0a9e11', from_node: 'W', from_agent: '政策', to_node: ME.id, to_agent: '網頁', body: '測試都過了，可以看 PR 了',
  to_partner_id: null, from_partner_id: 'p_0123456789abcdef0123', about_partner_id: null, reply_to: null, created_at: new Date().toISOString(),
  expects_reply: false, fanout_id: null, voice: false, kind: null, from_owner: true, sender_display: null, sender_device: '工作機', sender_engine: 'claude', trust: 'member',
}

test('#8715 常駐連線開著、同一個瀏覽器開兩個分頁：一封新信只提醒一次，別頁交來的只進對話不再響', async () => {
  const box = []
  const w = linkWorld({ inbox: () => [...box] })
  try {
    for (let i = 0; i < 2; i += 1) { w.tab(); await settle() }
    await w.sockets[0].accept()
    await settle()
    for (const t of w.tabs) t.rings.length = 0
    const notes = [0, 0]
    const cores = w.tabs.map((tab, i) => {
      const core = new AsnCore({ transport: { list: async () => ({ members: [] }), inbox: async () => ({ messages: [] }), ack: async () => ({}) }, store: memStore(), selfNode: ME.id, windowName: '網頁', log: () => {}, isChatVisible: async () => false })
      core.on('notify', () => { notes[i] += 1 })
      void tab.host.listen('relay-bell', p => { if (bellJobs(p).mail) void core.pull('bell', p?.mail ?? null) })
      return core
    })
    box.push(MAIL)
    w.sockets[0].push({ v: 1, t: 'msg', seq: 1_766_542_269, kind: 'mail', fmt: 1, a: 'inbox', b: { messages: [MAIL] } })
    const shown = core => [...core.logs.values()].flat().filter(row => row.text === MAIL.body).length
    assert.ok(await until(() => cores.every(core => shown(core) === 1)), '兩個分頁都收得到這封信（這部分是對的）')
    await settle(40)
    assert.equal(notes[0] + notes[1], 1, `兩個分頁各提醒了 ${notes.join('、')} 次`)
  } finally { w.end() }
})
