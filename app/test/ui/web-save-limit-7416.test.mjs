import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { makeSettingsApi, makeStore } from '../../ui/lib/core/tauri.mjs'
import { createWebHost } from '../../ui/lib/web/web-host.mjs'
import { WEB_SAVE_LIMIT } from '../../ui/lib/web/web-save-limit.mjs'
import { fitSave } from '../../ui/lib/core/fit-save.mjs'

const SAFARI_CHARS = 2_578_125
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

for (const [kind, text] of [['英文和程式碼', CODE], ['中文', '這是一段很長的中文訊息，用來把存檔撐大。'.repeat(8)], ['引號很多的設定檔', '{"a":"b","c":"d"}'.repeat(20)]]) {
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

const rows = (n, text, from = 0) => Array.from({ length: n }, (_, i) => ({ k: 'them', text, t: from + i, id: `${from + i}` }))
const fit = (logs, limit = WEB_SAVE_LIMIT) => fitSave({ base: { friends: [] }, logs: new Map(Object.entries(logs)), keepMax: 2000, keepMin: 50, limit })

test('#7416 每則都很大（照片縮圖）：最久沒聊的先不存，最近那個對話一定留得住', () => {
  const big = '圖'.repeat(12_000)
  const five = fit(Object.fromEntries([1, 2, 3, 4, 5].map(c => [`c${c}`, rows(60, big, c * 1000)])))
  assert.deepEqual(five.dropped, ['c1', 'c2'])
  assert.equal(five.data.logs.c5.length, 50)
  const one = fit({ old: rows(3, '舊'), now: rows(60, big.repeat(4), 1000) })
  assert.deepEqual(one.dropped, ['old'])
  assert.ok(one.data.logs.now.length > 1)
  assert.equal(one.data.logs.now.at(-1).id, '1059')
  assert.ok(WEB_SAVE_LIMIT.size(JSON.stringify(one.data)) <= WEB_SAVE_LIMIT.max)
})

test('#7416 對話都不長時，不用從兩千則一路試下來', () => {
  let measured = 0
  const limit = { size: t => { measured += t.length; return t.length }, max: 1_000_000 }
  const out = fit(Object.fromEntries(Array.from({ length: 40 }, (_, c) => [`c${c}`, rows(150, 'x'.repeat(400), c * 1000)])), limit)
  assert.equal(out.trimmed, true)
  assert.ok(measured <= 5_000_000, `量了 ${measured} 個字`)
  assert.equal(fit({ a: rows(150, 'x') }).trimmed, false)
})
