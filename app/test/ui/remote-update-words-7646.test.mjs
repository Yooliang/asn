import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PID } from '../fake-relay.mjs'
import { openPage } from '../helpers/live-page.mjs'
import { waitFor } from '../helpers/wait-for.mjs'
import { createRemoteUpdateFlow } from '../../ui/lib/update/remote-update-flow.mjs'
import { tableFor } from '../smoke/smoke-inject.mjs'
import { settingMe, storeWithMe } from '../smoke/smoke-me.mjs'

const CUT = 'error sending request for url (https://asnmessenger.web.app/latest.json)'
const ENGLISH = /error sending|latest\.json/i
const WANT = '檢查更新失敗：連不上，請檢查網路'

const base = tableFor({ state: { signedIn: true } })
const page = await openPage('pages/list/list.html', { state: { signedIn: true }, table: {
  store_load: storeWithMe(base, settingMe('devices', { tabDim: 'status', groupDim: 'device' })),
  startup_info: { ...base.startup_info, version: '0.4.19' },
  relay_list: { members: [
    { id: 'P', name: '這台', asn: [{ window_name: '測試機', version: '0.4.19', status: 'online' }], agents: [] },
    { id: 'Q', name: '辦公室', asn: [{ window_name: 'Q-ASN', version: '0.4.1', status: 'online' }], agents: [{ name: 'demo', status: 'idle', cwd_label: 'demo', partner_id: PID('Q', 'demo') }] },
  ] },
  site_releases: [{ version: '0.4.19', date: '2026-12-26', lines: ['修正'], platforms: ['官網'] }],
  update_feed: { version: '0.4.19', linux: true },
  update_check: null,
  update_remote_status: { nodes: [{ id: 'Q', update: { state: 'failed', detail: `檢查更新失敗：${CUT}`, at: '' } }] },
} })
const { doc } = page
const $ = sel => doc.querySelector(sel)
const settle = async () => { for (let i = 0; i < 4; i++) await new Promise(r => setTimeout(r)) }
const words = () => [doc.body.textContent, ...[...doc.querySelectorAll('[title],[aria-label]')].flatMap(e => [e.getAttribute('title') ?? '', e.getAttribute('aria-label') ?? ''])].join('\n')

test('#7646 真的設備頁：別台更新時斷網，失敗原因寫白話，不寫英文和網址，記錄檔有原文', async () => {
  const row = await waitFor(() => $('button[aria-label="查看「辦公室」的詳情"]'), { timeout: 8000, what: '設備清單的「辦公室」' })
  row.click()
  const why = await waitFor(() => $('.m-dv-node button[aria-label="失敗原因"]'), { timeout: 8000, what: '更新失敗旁邊的問號' })
  why.click()
  await settle()
  assert.ok(words().includes(WANT), $('.m-dv-node').textContent)
  assert.doesNotMatch(words(), ENGLISH)
  assert.ok(page.logged.some(l => l.startsWith('[ASN]') && l.includes(CUT)), '記錄檔要有原文')
})

test('#7646 真的名單頁：設備標題旁「更新失敗，重試」的說明也是白話', async () => {
  $('.rail button[title="閒置"]').click()
  const upd = await waitFor(() => $('.asn-upd'), { timeout: 8000, what: '名單上的更新鈕' })
  assert.deepEqual([upd.textContent, upd.getAttribute('title')], ['更新失敗，重試', WANT])
  assert.doesNotMatch(words(), ENGLISH)
})

test('#7646 別台更新失敗的原文：同一次失敗一直查只記一行，換了一次失敗再記一行', async () => {
  let answer = { nodes: [] }
  const mine = { value: {} }, logged = []
  const flow = createRemoteUpdateFlow({ mine, errs: {}, errorText: String, isHidden: () => false, api: { remoteStatus: async () => answer }, log: (...a) => logged.push(a.join(' ')) })
  const failed = (detail, at) => { answer = { nodes: [{ id: 'Q', update: { state: 'failed', detail, at } }] } }
  failed(`檢查更新失敗：${CUT}`, 't1')
  for (let i = 0; i < 3; i++) await flow.refresh()
  assert.equal(logged.length, 1)
  assert.ok(logged[0].startsWith('[ASN]') && logged[0].includes(CUT))
  answer = { nodes: [{ id: 'Q', update: { state: 'pending', at: 't2' } }] }
  await flow.refresh()
  failed(`檢查更新失敗：${CUT}`, 't3')
  await flow.refresh()
  assert.equal(logged.length, 2)
})
