import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { assertNoEl, mountComponent } from '../helpers/render.mjs'
import { pullDown, waitSettle } from '../helpers/sheet-pull.mjs'
import { AsnLaunchNotice } from '../../ui/parts/launch-dialogs.mjs'
import { AsnProjectDlg } from '../../ui/parts/project-dialogs.mjs'
import { AsnDeviceAcct } from '../../ui/parts/account-dialogs.mjs'
import { AsnForgetConfirm } from '../../ui/parts/known-peers.mjs'
import { buildDeviceTree } from '../../ui/lib/device/device-tree.mjs'
import { AsnCloudClaim } from '../../ui/parts/cloud-claim.mjs'
import { createCloudClaim } from '../../ui/lib/account/cloud-claim.mjs'
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { narrowPanelProps } from '../../ui/lib/roster/narrow-settings.mjs'
import { acctPage } from '../../ui/lib/mobile/mobile-fourth.mjs'
import { asSettingsView, normalizeList } from '../../ui/lib/mobile/mobile-known-peers.mjs'
import { createSheetHold } from '../../ui/lib/mobile/sheet-back.mjs'

const read = p => readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8')
const PANE = `:layout="paneOnly ? 'stack' : 'split'"`
const drawer = m => m.document.body.querySelector('.m-ops.sheet > .m-ops-panel')
const popup = m => m.document.body.querySelector('.dlg-back > .dlg')
const tapOutside = m => m.trigger(m.document.body.querySelector('.m-ops.sheet'), 'click')
const acct = { onlineText: '在線', currentText: '目前', reportedText: '剛剛', rows: [], accounts: [], list: [] }

const BOXES = [
  { kind: '開夥伴的結果', C: AsnLaunchNotice, title: '沒有開成', closed: 'close', props: { notice: { title: '沒有開成', body: '原因', logPath: '', goId: '' } } },
  { kind: '新增專案', C: AsnProjectDlg, title: '新增專案', closed: 'close', props: { dlg: { kind: 'add', name: '', error: '', count: 0 } } },
  { kind: '刪除專案', C: AsnProjectDlg, title: '刪除專案', closed: 'close', props: { dlg: { kind: 'remove', name: '甲', error: '', count: 2 } } },
  { kind: '切換這台的帳號', C: AsnDeviceAcct, title: '工作機的帳號', closed: 'close', props: { title: '工作機的帳號', view: acct } },
  { kind: '忘記這台', C: AsnForgetConfirm, title: '忘記這台？', closed: 'no', props: { box: { title: '忘記這台？', text: '內文', yes: '忘記' }, cancel: '取消' } },
]

test('#9218 手機開得到的小框：窄版是抽屜、電腦是跳出框，標題各只有一個，點外面收得掉', async () => {
  for (const { kind, C, title, closed, props } of BOXES) for (const layout of ['stack', 'split', undefined]) {
    const m = mountComponent(C, { ...props, ...(layout ? { layout } : {}) })
    const at = `${kind}／${layout ?? '沒給'}`
    try {
      const stack = layout === 'stack', box = stack ? drawer(m) : popup(m)
      assert.ok(box, `${at}：框的樣子不對`)
      assertNoEl(m.document.body, stack ? '.dlg-back' : '.m-ops', at)
      assert.deepEqual([...box.querySelectorAll('h2, h3')].map(e => e.textContent), [title], at)
      await m.trigger(m.document.body.querySelector(stack ? '.m-ops.sheet' : '.dlg-back'), stack ? 'click' : 'mousedown')
      assert.equal(m.emitted(closed).length, 1, `${at}：點外面收得掉`)
    } finally { m.unmount() }
  }
})

test('#9218 專案名字打到一半：抽屜點外面、往下拉都不收，按「取消」才收', async () => {
  const m = mountComponent(AsnProjectDlg, Vue => ({ dlg: Vue.reactive({ kind: 'add', name: '', error: '', count: 0 }), layout: 'stack' }))
  try {
    const field = drawer(m).querySelector('input')
    field.value = '新專案'
    await m.trigger(field, 'input')
    await tapOutside(m)
    await pullDown(m)
    await waitSettle()
    assert.deepEqual(m.emitted('close'), [])
    assert.equal(drawer(m).querySelector('input').value, '新專案')
    await m.trigger(drawer(m).querySelector('.partner-actions button'), 'click')
    assert.equal(m.emitted('close').length, 1)
  } finally { m.unmount() }
})

test('#9218 設備碼打了幾格：抽屜點外面不收；一格都沒打就收得掉', async () => {
  let flow
  const m = mountComponent(AsnCloudClaim, Vue => { flow = createCloudClaim({ api: {}, reactive: Vue.reactive }); flow.show({ vendor: 'claude', account: 'a@example.com' }); return { flow, layout: 'stack' } })
  try {
    Object.assign(flow.state, { page: 'code', boxes: ['A', ...flow.state.boxes.slice(1)] })
    await m.nextTick()
    await tapOutside(m)
    assert.equal(flow.state.open, true, '打了一格，點外面不收')
    flow.state.boxes = flow.state.boxes.map(() => '')
    await m.nextTick()
    await tapOutside(m)
    assert.equal(flow.state.open, false)
  } finally { m.unmount() }
})

test('#9218 接線：名單頁窄到只剩一欄就給抽屜版面，每個抽屜的返回鍵都接了', () => {
  const html = read('pages/list/list.html'), js = read('pages/list/list.js')
  for (const tag of ['asn-dialog v-if="partnerDlg.open"', 'asn-launch-notice', 'asn-project-dlg', 'asn-device-acct', 'asn-cloud-claim']) {
    const found = html.split('\n').filter(l => l.includes(`<${tag}`))
    assert.equal(found.length, 1, tag)
    assert.ok(found[0].includes(PANE), `${tag} 要照 paneOnly 給版面`)
  }
  for (const record of ['new-partner', 'launch-notice', 'project-dlg', 'device-acct']) assert.ok(js.includes(`bindNarrowBoxBack('${record}'`), `${record} 的返回鍵`)
  assert.match(read('pages/list/narrow-claim-back.mjs'), /forget: createSheetHold\(\{ record: 'forget-device'/)
  assert.match(html, /<settings-panel v-if="narrowSet\.panel"[^>]*:dialog-holds="dialogHolds"/)
  assert.match(read('lib/settings/settings-panel.mjs'), /<asn-forget-confirm v-if="forgetBox" [^>]*:layout="panelLayout"/)
})

test('#9218 開新夥伴的抽屜：每一步都有「取消」；填了名字或第一句話，點外面不收，開始之後收得掉', () => {
  const html = read('pages/list/list.html')
  assert.match(html, /<asn-dialog v-if="partnerDlg\.open" [^>]*title="開新夥伴" show-title /, '抽屜上面看得到標題')
  assert.match(html, /<asn-button v-if="paneOnly \|\| partnerDlg\.step === 1" [^>]*@click="closePartnerDlg">取消</)
  const rule = /class="partner-dlg"[^>]*:backdrop-close="([^"]+)"/.exec(html)[1]
  const closes = new Function('paneOnly', 'partnerDlg', `return ${rule}`)
  const blank = { progress: null, firstMessage: '', named: false }
  assert.equal(closes('list', blank), true)
  assert.equal(closes('list', { ...blank, named: true }), false)
  assert.equal(closes('list', { ...blank, firstMessage: '嗨' }), false)
  assert.equal(closes('list', { ...blank, firstMessage: '嗨', progress: {} }), true)
  assert.equal(closes('', { ...blank, named: true }), true, '電腦照舊只看第一句話')
  assert.equal(closes('', { ...blank, firstMessage: '嗨', progress: {} }), false)
})

test('#9218 忘記設備的確認占著返回記錄：開了占、收了放，按返回鍵走取消', async () => {
  const pushed = [], calls = []
  let hold, nav
  const m = mountComponent({ setup() {
    nav = globalThis.Vue.reactive({ sheet: '' })
    hold = createSheetHold({ record: 'forget-device', nav, push: r => { pushed.push(r); nav.sheet = r }, gate: { busy: () => false, whenSettled: async () => {} } })
    return () => null
  } })
  try {
    assert.equal(typeof hold(() => calls.push('no')), 'function')
    assert.deepEqual(pushed, ['forget-device'])
    await m.nextTick()
    nav.sheet = ''
    await m.nextTick()
    assert.deepEqual(calls, ['no'])
  } finally { m.unmount() }
})

test('#9218 沒有東西會弄丟的畫面照常收：專案新增完成、配對成功、設備碼按「上一步」回說明頁；雲端代理取名中不收', async () => {
  let dlg
  const done = mountComponent(AsnProjectDlg, Vue => { dlg = Vue.reactive({ kind: 'add', name: '', error: '', count: 0 }); return { dlg, layout: 'stack' } })
  try {
    const field = drawer(done).querySelector('input')
    field.value = '新專案'
    await done.trigger(field, 'input')
    dlg.kind = 'added'
    await done.nextTick()
    await tapOutside(done)
    assert.equal(done.emitted('close').length, 1)
  } finally { done.unmount() }
  for (const [over, stays, why] of [[{ page: 'code', stage: 'joined' }, false, '配對成功'], [{ page: 'intro' }, false, '回到說明頁'], [{ page: 'code' }, true, '還在打設備碼']]) {
    let flow
    const m = mountComponent(AsnCloudClaim, Vue => { flow = createCloudClaim({ api: {}, reactive: Vue.reactive }); flow.show({ vendor: 'claude', account: 'a@example.com' }); return { flow, layout: 'stack' } })
    try {
      Object.assign(flow.state, { boxes: ['A', ...flow.state.boxes.slice(1)], ...over })
      await m.nextTick()
      await tapOutside(m)
      assert.equal(flow.state.open, stays, why)
      flow.state.open = false
      Object.assign(flow.partners.state, { open: true, stage: 'naming', name: '小幫手' })
      await m.nextTick()
      await tapOutside(m)
      assert.equal(flow.partners.state.open, true, '取名中不收')
      flow.partners.state.stage = 'list'
      await m.nextTick()
      await tapOutside(m)
      assert.equal(flow.partners.state.open, false)
    } finally { m.unmount() }
  }
})

test('#9218 設定頁問「忘記這台」時占住返回鍵，按取消就放掉', async () => {
  const log = []
  const known = { ...asSettingsView(normalizeList({ peers: [{ node: 'Z', name: '舊電腦', confirmed: true, fp: '00112233445566778899aabbccddeeff' }] }), []), busy: false, error: '', listError: '', ownFp: '' }
  const m = mountComponent(SettingsPanel, { st: { devices: buildDeviceTree({ friends: [], nodeOrder: ['H'], selfNode: 'H', now: Date.now(), version: '1', machines: { H: { platform: 'windows' } }, asn: {}, nodeFacts: {} }), accounts: {}, version: '1', known }, meAv: '', ...narrowPanelProps(acctPage(''), {}), phone: true, dialogHolds: { forget: () => { log.push('占'); return () => log.push('放') } } })
  const settle = async () => { for (let i = 0; i < 4; i++) { await new Promise(done => setTimeout(done, 0)); await m.nextTick() } }
  try {
    await settle()
    await m.trigger([...m.container.querySelectorAll('button')].find(b => b.textContent.trim() === '忘記'), 'click')
    await settle()
    assert.ok(drawer(m), '確認框是抽屜')
    assert.deepEqual(log, ['占'])
    await m.trigger(drawer(m).querySelector('.forget-cancel'), 'click')
    await settle()
    assert.deepEqual(log, ['占', '放'])
  } finally { m.unmount() }
})
