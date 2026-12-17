// 「重新認這台」「忘記」在電腦設定頁的效果紀錄（#1763 C7b-2a，R12）：只掛 SettingsPanel、只看畫面與送出的事件，不引用新元件，
// 所以搬家前（origin/main）和搬家後各跑一次，結果必須一模一樣（兩邊都綠＝每一步叫到的函式與參數逐步驟一致）。
// 每一步都記「畫面上看到什麼、殼送出什麼 act」：點「重新認這台」（先問、不送）→ 取消（不送）→ 再點 → 確認（才送 known-forget，參數是那台的 id）；Esc 與點遮罩都等於取消。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { withIdentity } from '../helpers/with-identity.mjs'
import { mountComponent } from '../helpers/render.mjs'

const settle = async (m, n = 4) => { for (let i = 0; i < n; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const dev = (key, label, o = {}) => withIdentity({ key, label, self: false, kind: '電腦', online: true, onlineText: '在線', hidden: false, removed: false, reportedText: '', empty: '', vendors: [], ...o })
const ACCT = { list: [], current: null, codexLine: '', busy: false, confirmDel: '', msg: '', allowSwitch: true, remote: { node: '', devices: [], list: [], loading: false, busy: false, msg: '' } }
const peer = (node, o = {}) => ({ node, label: node, name: node, fingerprint: '0123456789abcdef', firstSeen: '', firstSeenMs: 0, loginOk: false, ...o })
const KNOWN = (peers = [], o = {}) => ({ ownFp: 'AABBCCDDEEFF00112233', qr: null, busy: false, peers, error: '', renameError: '', ...o })
const mountBlocked = (busy = false) => mountComponent(SettingsPanel, { st: { devices: [dev('H', '家用機', { self: true }), dev('W', '工作機')], accounts: ACCT, known: KNOWN([peer('W', { blocked: true })], { busy }) }, meAv: '', catKey: 'devices', dev: 'W' })
const dlg = () => document.body.querySelector('.dlg')
const text = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '')

test('電腦「重新認這台」：先問、取消不送、確認才送 known-forget（逐步驟：畫面與送出的事件）', async () => {
  const m = mountBlocked()
  const log = []
  const step = name => log.push([name, { dialog: !!dlg(), title: text(dlg()?.querySelector('h3')), body: text(dlg()?.querySelector('.keep-lines .asn-note-text')), buttons: [...(dlg()?.querySelectorAll('.partner-actions button') ?? [])].map(b => `${text(b)}${b.classList.contains('forget-cancel') ? '*取消' : ''}${b.className.includes('st-danger') ? '*危險' : ''}`), acts: m.emitted('act').map(a => JSON.stringify(a)) }])
  try {
    await settle(m)
    const block = m.find('.dv-block')
    assert.equal(!!block, true, '被擋下的提示在')
    assert.equal(block.getAttribute('role'), 'alert')
    assert.equal(text(block.querySelector('p.asn-status.k-fail')), '「工作機」的指紋和之前不一樣，已經擋下。只有你剛重灌或換掉它時才按「重新認這台」。如果你沒動過它，不要按。')
    step('開始')
    await m.trigger(m.find('.dv-block button.dv-reaccept'), 'click'); await settle(m)
    step('按「重新認這台」')
    assert.equal(!!dlg(), true, '先開確認框')
    assert.deepEqual(m.emitted('act'), [], '還沒確認，什麼都不送')
    assert.equal(text(dlg().querySelector('h3')), '重新認這台設備？')
    await m.trigger(dlg().querySelector('.forget-cancel'), 'click'); await settle(m)
    step('取消')
    assert.equal(!!dlg(), false, '取消就關')
    assert.deepEqual(m.emitted('act'), [], '取消不送')
    await m.trigger(m.find('.dv-block button.dv-reaccept'), 'click'); await settle(m)
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); await settle(m)
    step('再按、Esc')
    assert.equal(!!dlg(), false, 'Esc 等於取消')
    assert.deepEqual(m.emitted('act'), [])
    await m.trigger(m.find('.dv-block button.dv-reaccept'), 'click'); await settle(m)
    const yes = [...dlg().querySelectorAll('.partner-actions button')].find(b => text(b) === '重新認')
    assert.ok(yes && yes.className.includes('st-danger'), '確認鈕寫「重新認」、是危險鈕')
    await m.trigger(yes, 'click'); await settle(m)
    step('確認')
    assert.equal(!!dlg(), false)
    assert.deepEqual(m.emitted('act'), [['known-forget', 'W']], '確認才送 known-forget，參數是那台的 id')
    // 紀錄本身也守：整串逐步驟的樣子固定下來，搬家前後同一份
    assert.deepEqual(log.map(([n, s]) => [n, s.dialog, s.title, s.buttons.join('|'), s.acts.join(',')]), [
      ['開始', false, '', '', ''],
      ['按「重新認這台」', true, '重新認這台設備？', '取消*取消|重新認*危險', ''],
      ['取消', false, '', '', ''],
      ['再按、Esc', false, '', '', ''],
      ['確認', false, '', '', '["known-forget","W"]'],
    ])
    assert.match(log[1][1].body, /^重新認「W」？/)
  } finally { m.unmount() }
})

test('電腦「重新認這台」：處理中（st.known.busy）時鈕不能按', async () => {
  const m = mountBlocked(true)
  try {
    await settle(m)
    assert.equal(m.find('.dv-block button.dv-reaccept').disabled, true)
    await m.trigger(m.find('.dv-block button.dv-reaccept'), 'click'); await settle(m)
    assert.equal(!!dlg(), false, '不能按就不開確認框')
    assert.deepEqual(m.emitted('act'), [])
  } finally { m.unmount() }
})
