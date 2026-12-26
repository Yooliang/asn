import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { DEFAULT_TABLE, DEMO_CARD_DEFAULTS, DEMO_CARD_REQUEST, SCREENS } from '../../../site_demo/lib/screens.mjs'
import { tableAt } from '../smoke/lib/scenario-page.mjs'
import { injectSource, SMOKE_NOW } from '../smoke/smoke-lib.mjs'
import { cardSubmitView, nextCardRequest } from '../../ui/lib/rooms/card-submit.mjs'
import { emptyRowView } from '../../ui/lib/rooms/collab.mjs'
import { INVITE_MENU_LABEL } from '../../ui/lib/rooms/groups.mjs'

const cell = (screen, id) => {
  const s = SCREENS.find(x => x.id === screen)?.states.find(x => x.id === id)
  assert.ok(s, `預覽站要有 ${screen}／${id} 這一格`)
  return s
}

const backend = (screen, s) => {
  const table = { ...DEFAULT_TABLE, ...tableAt({ name: `${screen}-${s.id}`, state: s.state, page: s.page }), ...s.patch }
  const sandbox = { console, setTimeout, setInterval, clearInterval, Date, localStorage: { removeItem() {}, setItem() {}, getItem: () => null } }
  vm.runInNewContext(['globalThis.window = globalThis;', injectSource(table)].join('\n'), sandbox)
  return async (cmd, args) => JSON.parse(JSON.stringify(await sandbox.__TAURI__.core.invoke(cmd, args)))
}

const waits = s => s.steps.filter(x => x.wait).map(x => x.wait)

test('#6872 示範站群組：邀請成員那格從群組選單點「邀請成員」，假後台給得出邀請時預填的詢問卡、執行卡張數', async () => {
  const s = cell('d-group', 'invite')
  assert.ok(s.steps.some(x => x.click && x.text === INVITE_MENU_LABEL))
  assert.ok(waits(s).includes('.gs-panel .gs-askcards'))
  const invoke = backend('d-group', s)
  assert.deepEqual((await invoke('relay_group', { action: 'group_card_empty_list', body: {} })).defaults, DEMO_CARD_DEFAULTS)
})

test('#6872 示範站群組：執行卡那格，假後台讀群組時帶一張還沒過期的執行卡請求，畫面挑得到它', async () => {
  const s = cell('d-group', 'card')
  const invoke = backend('d-group', s)
  for (const cmd of ['relay_room_read', 'android_room_read']) {
    const r = await invoke(cmd, { room: 'g1' })
    const req = nextCardRequest(r.my_card_requests, new Set(), SMOKE_NOW)
    assert.deepEqual(req, DEMO_CARD_REQUEST, cmd)
    assert.ok(cardSubmitView(req).summary.includes('週報'))
    assert.ok(cardSubmitView(req).canSubmit)
  }
  assert.ok(s.steps.some(x => x.wait === '.m-card-submit .m-card-summary' && x.text === '週報'))
})

test('#6872 示範站設定：協作那格開在協作分類，假後台給得出用完的人', async () => {
  const s = cell('d-settings', 'collab')
  assert.ok(waits(s).includes('.collab-need .launch-cwd-list'))
  const r = await backend('d-settings', s)('relay_group', { action: 'group_card_empty_list', body: {} })
  const rows = r.rows.map((x, i) => emptyRowView(x, SMOKE_NOW, i))
  assert.ok(rows.length >= 1 && rows.every(row => row.line && row.state))
})
