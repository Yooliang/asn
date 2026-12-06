// 存檔後的「開啟資料夾」從對話底部那一條搬到檔案或圖片下方的小字動作列（#1912、#2731：條上沒有鈕）。
// 真的掛載 ChatPane：點檔案卡另存 → 那個檔案卡下面出現「開啟資料夾」→ 按下去呼叫 reveal；條上只有一行字、沒有按鈕。
// 文字用真的檔名與夥伴名，不是假的 foo／bar。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { jsSource } from '../helpers/js-module.mjs'

// chatpane.mjs 在載入當下就解構全域 Vue，要用 mountComponent 共用的那一份真的 Vue（做法同 bottom-bar-height.test.mjs）
const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
globalThis.Vue = probe.Vue
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
probe.unmount()
if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue

const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const NAME = 'asn西川'
const FAR = '2099-01-01T00:00:00Z'
const FILE_A = { id: '11111111-1111-4111-8111-111111111111', kind: 'file', name: '十二月電費單.pdf', mime: 'application/pdf', bytes: 120_000, expires_at: FAR }
const FILE_B = { id: '22222222-2222-4222-8222-222222222222', kind: 'file', name: '現場照片清單.xlsx', mime: 'application/octet-stream', bytes: 80_000, expires_at: FAR }
const F = (o = {}) => ({ id: 'M1/p1', node: 'M1', agent: 'a', nick: NAME, engine: 'claude', status: 'idle', partnerId: 'p_' + 'a'.repeat(20), ...o })
const SAVED_PATH = 'C:\\Users\\asn西川\\Downloads\\ASN\\十二月電費單.pdf'

const mountPane = async (photoApi) => {
  const log = [{ k: 'them', text: '', t: 1, id: 'm1', photos: [FILE_A, FILE_B] }]
  const m = mountComponent(ChatPane, V => V.reactive({ friend: F(), log, photoApi, noBar: true }))
  await settle(m)
  return m
}
const cards = m => m.findAll('.att')
const revealBtn = card => card.querySelector('[data-act="reveal"]')

test('另存好之後：「開啟資料夾」出現在剛存的那個檔案卡下面，另一個檔案沒有；按了呼叫 reveal', async () => {
  const calls = { save: [], reveal: 0 }
  const m = await mountPane({ save: async (id, name) => { calls.save.push([id, name]); return SAVED_PATH }, reveal: async () => { calls.reveal++ } })
  try {
    assert.equal(cards(m).length, 2, '兩個檔案卡')
    assert.ok(cards(m).every(c => !revealBtn(c)), '還沒存：誰都沒有「開啟資料夾」')
    await m.trigger(cards(m)[0].querySelector('.filecard'), 'click')
    await settle(m)
    assert.deepEqual(calls.save, [[FILE_A.id, FILE_A.name]])
    assert.ok(revealBtn(cards(m)[0]), '剛存的那個檔案卡下面有「開啟資料夾」')
    assert.equal(revealBtn(cards(m)[0]).textContent.trim(), '開啟資料夾')
    assert.ok(!revealBtn(cards(m)[1]), '另一個檔案卡沒有（reveal 只會開最近存的那個資料夾）')
    await m.trigger(revealBtn(cards(m)[0]), 'click')
    assert.equal(calls.reveal, 1)
  } finally { m.unmount() }
})

test('對話底部那一條：存好時寫存到哪裡，「開啟資料夾」不在條上', async () => {
  const m = await mountPane({ save: async () => SAVED_PATH, reveal: async () => {} })
  try {
    await m.trigger(cards(m)[0].querySelector('.filecard'), 'click')
    await settle(m)
    const bar = m.find('.typing')
    assert.ok(bar.textContent.includes(SAVED_PATH), '條上寫存到哪裡')
    assert.ok(!bar.textContent.includes('開啟資料夾') && !bar.querySelector('[data-act="reveal"]'), '「開啟資料夾」不在條上')
  } finally { m.unmount() }
})

test('換存另一個檔案：動作跟著搬到新存的那個；存失敗或取消：動作拿掉', async () => {
  let next = SAVED_PATH
  const m = await mountPane({ save: async () => { if (next instanceof Error) throw next; return next }, reveal: async () => {} })
  try {
    await m.trigger(cards(m)[0].querySelector('.filecard'), 'click'); await settle(m)
    assert.ok(revealBtn(cards(m)[0]))
    next = 'C:\\Users\\asn西川\\Downloads\\ASN\\現場照片清單.xlsx'
    await m.trigger(cards(m)[1].querySelector('.filecard'), 'click'); await settle(m)
    assert.ok(!revealBtn(cards(m)[0]) && revealBtn(cards(m)[1]), '動作搬到新存好的那一個')
    next = null   // 使用者在另存對話框按取消：沒有存
    await m.trigger(cards(m)[0].querySelector('.filecard'), 'click'); await settle(m)
    assert.ok(cards(m).every(c => !revealBtn(c)), '取消那次開始就清掉舊的，不留著指向沒存的檔案')
  } finally { m.unmount() }
})

test('守門：「開啟資料夾」只在附件下面的動作列（圖片與檔案卡），不在對話底部那一條的範本裡', () => {
  const pane = jsSource('ui/lib/chat/chatpane.mjs')
  const typing = pane.slice(pane.indexOf('<div class="typing"'), pane.indexOf('<teleport to="body" :disabled="!callApi">'))
  assert.ok(typing.length > 100, '找得到對話底部那一條的範本')
  assert.ok(!typing.includes('開啟資料夾') && !typing.includes('revealSaved'), '條上沒有「開啟資料夾」')
  assert.match(pane, /<att-actions v-if="photoApi && picActs\(p\) !== 'none'" :items="attItems\(p\)"/, '圖片下面的動作列會帶 reveal')
  assert.match(pane, /<att-actions v-if="photoApi && fileItems\(p\)\.length" :items="fileItems\(p\)"/, '檔案卡下面也有動作列')
  assert.ok(pane.includes("if (key === 'reveal') return revealSaved()"), '動作列的 reveal 走 revealSaved')
})

test('沒有 reveal 的外殼：不畫「開啟資料夾」', async () => {
  const m = await mountPane({ save: async () => SAVED_PATH })
  try {
    await m.trigger(cards(m)[0].querySelector('.filecard'), 'click'); await settle(m)
    assert.ok(cards(m).every(c => !revealBtn(c)))
  } finally { m.unmount() }
})
