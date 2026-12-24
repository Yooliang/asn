import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { makeSettingsApi, makeStore } from '../../ui/lib/core/tauri.mjs'
import { createWebHost } from '../../ui/lib/web/web-host.mjs'
import { WEB_SAVE_LIMIT } from '../../ui/lib/web/web-save-limit.mjs'

const SAFARI_CHARS = 2_570_000
function safariStorage() {
  const map = new Map()
  return {
    getItem: k => map.get(k) ?? null,
    removeItem: k => map.delete(k),
    setItem(k, v) {
      const used = [...map].reduce((n, [key, val]) => n + (key === k ? 0 : key.length + val.length), 0)
      if (used + k.length + v.length > SAFARI_CHARS) throw new DOMException('quota', 'QuotaExceededError')
      map.set(k, v)
    },
  }
}
function openWeb(text, perChat, saveLimit) {
  const storage = safariStorage()
  const host = createWebHost({ storage })
  const api = makeSettingsApi((cmd, args) => host.invoke(cmd, args))
  const logs = []
  const core = new AsnCore({ transport: {}, store: makeStore(`chats-${Math.random()}`, api), selfNode: 'H', windowName: '@web', log: m => logs.push(m), ...(saveLimit ? { saveLimit } : {}) })
  for (let c = 0; c < 12; c++) {
    const id = `H/夥伴${c}`
    core.friends.set(id, { id, node: 'H', agent: `夥伴${c}`, nick: `夥伴${c}`, status: 'online' })
    core.logs.set(id, Array.from({ length: perChat }, (_, i) => ({ k: 'them', text, t: 1_790_000_000_000 + i, id: `m-${c}-${i}` })))
  }
  return { core, api, logs, saved: () => { const all = JSON.parse(storage.getItem('asnWebStore') ?? '{}'); return Object.entries(all).filter(([k]) => k.startsWith('chats')).map(([, v]) => JSON.parse(v))[0] } }
}
const CODE = '```js\nconst a = "x"\n```\nThe build passed, see "build.log".\n'.repeat(6)

for (const [kind, text] of [['英文和程式碼', CODE], ['中文', '這是一段很長的中文訊息，用來把存檔撐大。'.repeat(8)]]) {
  test(`#7416 網頁版對話很多（${kind}）：在 Safari 的容量內仍然存得進去，留最新的，設定也還能存`, async () => {
    const { core, api, logs, saved } = openWeb(text, 1200, WEB_SAVE_LIMIT)
    await core.flush()
    assert.deepEqual(logs.filter(m => /save failed/.test(m)), [])
    assert.equal(saved().logs['H/夥伴3'].at(-1).id, 'm-3-1199')
    assert.ok(saved().logs['H/夥伴3'].length >= 50)
    await api.save('settings', JSON.stringify({ skin: 'line', x: 'x'.repeat(20_000) }))
    assert.equal(JSON.parse(await api.load('settings')).skin, 'line')
  })
}

test('#7416 前提：照電腦的上限存，Safari 會整份存不進去', async () => {
  const { core, logs, saved } = openWeb(CODE, 1200)
  await core.flush()
  assert.match(logs.join('\n'), /save failed: 瀏覽器存不進設定/)
  assert.equal(saved(), undefined)
})

test('#7416 對話不多：網頁版照舊每位存最近 2000 則', async () => {
  const { core, saved } = openWeb('短', 2500, WEB_SAVE_LIMIT)
  await core.flush()
  assert.equal(saved().logs['H/夥伴1'].length, 2000)
})

test('#7416 只有網頁版換上限，電腦與手機不變', () => {
  const src = fs.readFileSync(new URL('../../ui/pages/list/core-roster.mjs', import.meta.url), 'utf8')
  assert.match(src, /\.\.\.\(isWeb \? \{ saveLimit: WEB_SAVE_LIMIT \} : \{\}\)/)
})
