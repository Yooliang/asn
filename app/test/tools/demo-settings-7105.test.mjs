import test from 'node:test'
import assert from 'node:assert/strict'
import { createCollab, newCollabState } from '../../ui/lib/rooms/collab.mjs'
import { makeGroupActApi } from '../../ui/lib/core/tauri.mjs'
import { demoInvoke } from '../helpers/demo-home.mjs'

const collab = () => {
  const state = newCollabState()
  return { state, page: createCollab({ state, api: makeGroupActApi(demoInvoke()), log: () => {} }) }
}

test('#7105 示範站協作頁：讀得到預設額度和兩位卡用完的人，改預設會記住', async () => {
  const { state, page } = collab()
  await page.load()
  assert.equal(state.error, '')
  assert.deepEqual([state.ask, state.exec], [10, 3])
  assert.deepEqual(state.rows.map(r => [r.name, r.kind]), [['王小姐', 'exec'], ['林經理', 'ask']])
  page.setDefault('ask', '20')
  assert.equal(await page.saveDefaults(), true)
  await page.load()
  assert.deepEqual([state.ask, state.exec], [20, 3])
})

test('#7105 示範站協作頁：補卡之後從用完清單消失，搜尋看得到補完的張數', async () => {
  const { state, page } = collab()
  await page.load()
  await page.find('王')
  page.openGrant(state.rows[0])
  assert.equal(await page.submitGrant(), true)
  assert.deepEqual(state.rows.map(r => r.name), ['林經理'])
  assert.equal(state.found.length, 1)
  assert.match(state.found[0].state, /3 張$/)
})

test('#7105 示範站更新頁查得到結果；個人頁的台數和設備頁一樣', async () => {
  const invoke = demoInvoke()
  assert.equal(await invoke('update_check'), null)
  assert.equal((await invoke('auth_account_info')).node_count, (await invoke('relay_list')).members.length)
})

test('#7105 示範站網頁版情境用的開夥伴指令，答得跟電腦版那一組一樣', async () => {
  const invoke = demoInvoke()
  assert.deepEqual(await invoke('android_launchers', {}), await invoke('relay_launchers', { ids: null }))
  const { id } = await invoke('android_launch', { body: { node: 'Q', name: '小幫手', cwd: 'D:/work', first_message: null, profile: 'claude' } })
  assert.deepEqual((await invoke('android_launchers', { ids: [id] })).launches, [{ id, status: 'ok' }])
})
