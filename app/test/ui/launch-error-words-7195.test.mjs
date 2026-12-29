import test from 'node:test'
import assert from 'node:assert/strict'
import { jsSource } from '../helpers/js-module.mjs'
import { sendLaunch } from '../../ui/lib/core/client-id.mjs'
import { CODE_TEXT, FAIL_PREFIX, launchErrorText } from '../../ui/lib/mobile/mobile-launch.mjs'
import { OFFLINE_TEXT, plainMessage } from '../../ui/lib/notice/plain-errors.mjs'

function submitWith({ node = 'pc', fail, showing = false }) {
  const src = jsSource('ui/pages/list/ads-terms.mjs')
  const at = src.indexOf('export async function submitPartnerDlg() {')
  const body = src.slice(at, src.indexOf('\n}\n', at) + 2).replace('export ', '')
  const partnerDlg = { open: true, node, name: '小幫手', cwd: 'D:/work', firstMessage: '哈囉', profile: 'claude', deviceLabel: '辦公室', progress: null }
  const reject = async () => { if (showing) partnerDlg.progress = { vphase: 'sending' }; throw fail }
  const known = {
    partnerDlg, launchErrorText, plainMessage, FAIL_PREFIX, info: { node: 'me' }, paintSeq: 0, MODEL_CATALOG: [], core: { friends: new Map() },
    partnerCanRun: { value: true }, dlgAuto: { value: {} }, dlgRow: { value: null }, dlgRemoteLauncher: { value: null }, launchModelPick: { value: '' }, partnerInTermService: { value: false },
    launchPending: { value: [] }, pendingFriend: () => ({ id: 'x' }), foregroundOnlyProfile: () => false,
    sendLaunch, launchApi: { launch: reject }, launchSetupApi: { partnerLaunchLocal: reject }, remoteLaunchRequest: () => ({}), localLaunchRequest: () => ({}),
    launchProgressView: () => ({}), showPartnerProgress: v => { if (v.phase === 'failed') partnerDlg.progress = v },
  }
  return new Function('known', `with (known) { ${body}; return submitPartnerDlg }`)(known)().then(() => partnerDlg)
}

test('#7195 替別台開失敗：後台的每一種代碼都換成中文，填過的留著', async () => {
  for (const [code, words] of Object.entries(CODE_TEXT)) {
    const d = await submitWith({ fail: new Error(`launch HTTP 409 ${code}`) })
    assert.equal(d.error, words, code)
    assert.deepEqual([d.open, d.name, d.cwd, d.firstMessage, d.busy], [true, '小幫手', 'D:/work', '哈囉', false])
  }
  assert.equal((await submitWith({ fail: new Error('launch HTTP 500 weird') })).error, '送出失敗，請稍後再試')
  assert.equal((await submitWith({ fail: 'launch 連線失敗：error sending request' })).error, OFFLINE_TEXT)
  assert.equal((await submitWith({ showing: true, fail: new Error('launch HTTP 409 name_taken') })).progress.text, FAIL_PREFIX + CODE_TEXT.name_taken)
})

test('#7195 電腦端已經換好的中文、本機開的錯誤：原樣顯示', async () => {
  const done = '那台電腦已經有同名的夥伴（或剛開過），請換個名字'
  assert.equal((await submitWith({ fail: new Error(done) })).error, done)
  assert.equal((await submitWith({ node: 'me', fail: new Error('spawn ENOENT') })).error, 'spawn ENOENT')
})
