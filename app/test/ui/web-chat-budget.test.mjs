import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { setHost } from '../../ui/lib/core/host.mjs'
import { store } from '../../ui/lib/core/tauri.mjs'
import { createWebHost } from '../../ui/lib/web/web-host.mjs'

const SAFARI = 2_600_000
const T0 = 1_770_000_000_000

function limited(max) {
  const m = new Map()
  return {
    getItem: k => m.get(k) ?? null,
    setItem(k, v) { let n = k.length + String(v).length; for (const [a, b] of m) if (a !== k) n += a.length + b.length; if (n > max) throw new DOMException('full', 'QuotaExceededError'); m.set(k, String(v)) },
    removeItem: k => { m.delete(k) },
  }
}

const heavy = line => {
  const logs = []
  const core = new AsnCore({ transport: {}, store: store('chats'), selfNode: 'T', windowName: '網頁', log: m => logs.push(m) })
  for (const c of ['甲', '乙', '丙']) {
    core.friends.set(`W/${c}`, { id: `W/${c}`, node: 'W', agent: c, nick: c, status: 'online' })
    core.logs.set(`W/${c}`, Array.from({ length: 2000 }, (_, i) => ({ k: 'them', text: line, t: T0 + i, id: `${c}-${i}` })))
  }
  return { core, logs }
}

for (const [what, line] of [['程式碼', '  const reply = await send("hello", { retry: true })\n'.repeat(20)], ['中文', '「這一段是夥伴寫的說明」\n'.repeat(60)]]) {
  test(`#7696 網頁版聊天記錄很多（${what}）：縮到瀏覽器放得下，最新的留著，設定也還存得進去`, async () => {
    setHost(createWebHost({ storage: limited(SAFARI) }))
    const { core, logs } = heavy(line)
    await core.flush()
    assert.ok(!logs.some(m => /save failed/.test(m)), logs.join('\n'))
    const kept = (await store('chats').load()).logs['W/甲']
    assert.equal(kept.at(-1).id, '甲-1999')
    await store('ui').patch({ skin: 'line' })
    assert.equal((await store('ui').load()).skin, 'line')
    setHost(null)
  })
}
