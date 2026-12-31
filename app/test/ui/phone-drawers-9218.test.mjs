import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { assertNoEl, mountComponent } from '../helpers/render.mjs'
import { pullDown, waitSettle } from '../helpers/sheet-pull.mjs'
import { AsnLaunchNotice } from '../../ui/parts/launch-dialogs.mjs'
import { AsnProjectDlg } from '../../ui/parts/project-dialogs.mjs'
import { AsnDeviceAcct } from '../../ui/parts/account-dialogs.mjs'
import { AsnForgetConfirm } from '../../ui/parts/known-peers.mjs'
import { AsnCloudClaim } from '../../ui/parts/cloud-claim.mjs'
import { createCloudClaim } from '../../ui/lib/account/cloud-claim.mjs'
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
    flow.state.boxes = ['A', ...flow.state.boxes.slice(1)]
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
  assert.match(js, /createSheetHold\(\{ record: 'forget-device'/)
  assert.match(html, /<settings-panel v-if="narrowSet\.panel"[^>]*:forget-hold="forgetHold"/)
  assert.match(read('lib/settings/settings-panel.mjs'), /<asn-forget-confirm v-if="forgetBox" [^>]*:layout="panelLayout"/)
})

test('#9218 開新夥伴的抽屜：每一步都有「取消」；填了名字或第一句話，點外面不收，開始之後收得掉', () => {
  const html = read('pages/list/list.html')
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
