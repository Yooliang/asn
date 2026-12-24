import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { loadMovedMe } from '../../ui/lib/mobile/legacy-phone-prefs.mjs'
import { EMPTY_PINS } from '../../ui/lib/chat/chat-pins.mjs'
import { CODE_UNREADABLE } from '../../ui/lib/settings/settings-save.mjs'
import { phonePrefsSaver } from '../../ui/pages/list/phone-vibrate.mjs'
import { fid } from '../fake-relay.mjs'

const POLICY = fid('W', 'W-政策'), DOCS = fid('W', 'W-文件'), LATER = fid('W', 'W-之後')
const T = 1_700_000_000_000
const oldPrefs = { vibrateMsg: true, vibrateNudge: true, push: true, skin: 'line', chatPins: { pins: [{ id: POLICY, at: T }, { id: DOCS, at: T + 1 }], unpinned: [], rev: 2 } }

function fileStore(data) {
  let file = JSON.stringify(data)
  const writes = []
  return {
    writes,
    read: () => JSON.parse(file),
    load: async () => JSON.parse(file),
    patch: async fields => { writes.push(fields); file = JSON.stringify({ ...JSON.parse(file), ...fields }) },
    save: async next => { writes.push(next); file = JSON.stringify(next) },
  }
}

test('舊手機頁升上來：外觀與本機釘選搬到清單頁讀的位置，其他手機設定留著', async () => {
  const store = fileStore({ me: { psm: '忙' }, skin: 'aero', chatPins: EMPTY_PINS, mobilePrefs: oldPrefs })
  const me = await loadMovedMe(store)
  assert.equal(me.skin, 'line')
  assert.deepEqual(me.chatPins.pins.map(p => p.id), [POLICY, DOCS])
  assert.deepEqual(me.mobilePrefs, { vibrateMsg: true, vibrateNudge: true, push: true })
  assert.deepEqual(store.read(), me)
})

test('升上來之後自己改過的不蓋掉：換過的外觀、取消的釘選、新加的釘選都照新的', async () => {
  const chatPins = { pins: [{ id: LATER, at: T + 100 }], unpinned: [{ id: DOCS, at: T + 50 }], rev: 3 }
  const me = await loadMovedMe(fileStore({ skin: 'modern', chatPins, mobilePrefs: oldPrefs }))
  assert.equal(me.skin, 'modern')
  assert.deepEqual(me.chatPins.pins.map(p => p.id), [POLICY, LATER])
})

test('只搬一次；電腦與新裝的手機沒有舊鍵，一個字都不寫', async () => {
  const store = fileStore({ skin: 'aero', mobilePrefs: oldPrefs })
  await loadMovedMe(store)
  assert.equal(store.writes.length, 1)
  await store.patch({ skin: 'aero' })
  assert.equal((await loadMovedMe(store)).skin, 'aero')
  assert.equal(store.writes.length, 2)
  for (const data of [{ skin: 'modern' }, { mobilePrefs: { vibrateMsg: true } }, null]) {
    const clean = fileStore(data)
    assert.deepEqual(await loadMovedMe(clean), data ?? {})
    assert.equal(clean.writes.length, 0)
  }
})

test('寫回失敗：畫面照樣拿到搬好的那份、原因進 log，舊鍵留著下次再搬', async () => {
  const store = fileStore({ skin: 'aero', mobilePrefs: oldPrefs })
  store.patch = async () => { throw new Error('磁碟滿了') }
  const said = []
  const me = await loadMovedMe(store, { warn: (...a) => said.push(a) })
  assert.equal(me.skin, 'line')
  assert.equal(said.length, 1)
  assert.equal(store.read().mobilePrefs.skin, 'line')
})

for (const [what, code] of [['寫入出錯', ''], ['檔案一直被占用、補存也失敗', CODE_UNREADABLE]]) {
  test(`${what}之後改震動開關：舊的外觀與釘選還在檔裡，下次開啟搬得回來`, async () => {
    const store = fileStore({ skin: 'aero', mobilePrefs: oldPrefs })
    const write = store.patch
    let broken = true
    store.patch = async fields => { if (broken) throw Object.assign(new Error(what), { code }); return write(fields) }
    const me = await loadMovedMe(store, { warn: () => {} })
    broken = false
    await phonePrefsSaver({ store, base: me, resave: () => {} })({ ...me.mobilePrefs, vibrateMsg: false })
    const again = await loadMovedMe(store)
    assert.equal(again.skin, 'line')
    assert.deepEqual(again.chatPins.pins.map(p => p.id), [POLICY, DOCS])
    assert.equal(again.mobilePrefs.vibrateMsg, false)
  })
}

test('清單頁一載入就走這條，之後讀到的都是搬好的那份', () => {
  const src = fs.readFileSync(new URL('../../ui/pages/list/startup-prefs.mjs', import.meta.url), 'utf8')
  assert.match(src, /export const savedMe = await leaveLastAccount\(\{[^\n]*saved: await loadMovedMe\(meStore\)/)
})
