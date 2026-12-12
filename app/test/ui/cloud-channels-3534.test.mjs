import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { CHANNEL_TEXT, SKILL_URL, cloudChannelRows, cleanPartnerName, createCloudChannels, channelPartnerName, joinText } from '../../ui/lib/account/cloud-channels.mjs'
import { CLOUD_SLOT_TEXT } from '../../ui/lib/account/account-roster.mjs'
import { createCloudClaim } from '../../ui/lib/account/cloud-claim.mjs'
import { AsnCloudClaim } from '../../ui/parts/cloud-claim.mjs'
import { AsnAccountCard } from '../../ui/parts/account-card.mjs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const SLOT = { node: 't5-cloud1', label: 'Claude 雲端-AB12' }
const tick = async (n = 4) => { for (let i = 0; i < n; i++) await new Promise(r => setTimeout(r, 0)) }
const LIST = {
  channels: [
    { key: 'main', name: 'Claude', self: false, joined: null },
    { key: 'asn-dev', name: 'asn開發', self: true, joined: null },
    { key: 'trip', name: '旅行', self: false, joined: { node: 't5-b', name: '小美', state: 'joined' } },
    { key: 'note', name: '筆記', self: false, joined: { node: 't5-c', name: '小記', state: 'waiting' } },
  ],
}

const fakeApi = ({ list = LIST, invite } = {}) => {
  const calls = []
  return {
    calls,
    channels: async node => { calls.push(['channels', node]); if (list instanceof Error) throw list; return list },
    invite: async (node, channel, name) => { calls.push(['invite', node, channel, name]); if (invite instanceof Error) throw invite; return invite ?? { id: 't5-new', name, join_code: 'JOIN-CODE-1', expires_in: 600 } },
  }
}

test('#3534 帳號卡雲端欄配對好之後的按鈕叫「加入夥伴」', () => {
  assert.equal(CLOUD_SLOT_TEXT.partners, '加入夥伴')
  assert.equal(CHANNEL_TEXT.title, '加入夥伴')
  const card = read('../../ui/parts/account-card.mjs')
  assert.match(card, /class="asn-acct-cloudpartners" v-if="cloud && pairable"/)
  assert.match(card, /\$emit\('partners', \{ node: cloud\.node, label: cloud\.label \}\)/)
  for (const t of Object.values(CHANNEL_TEXT)) if (typeof t === 'string') assert.doesNotMatch(t, /代理人|代理程式/)
})

test('#3534 頻道清單：自己所在的頻道不能帶入，已加入的顯示夥伴名字，等待中的可以重新產生', () => {
  const rows = cloudChannelRows(LIST)
  assert.deepEqual(rows.map(r => [r.key, r.state]), [['main', 'open'], ['asn-dev', 'self'], ['trip', 'joined'], ['note', 'waiting']])
  assert.equal(rows[1].note, '代理所在')
  assert.equal(rows[2].note, '已加入：小美')
  assert.equal(rows[3].note, '等待加入：小記')
  assert.deepEqual(cloudChannelRows({ channels: [{ key: 'x' }, null, 'y'] }), [])
  assert.deepEqual(cloudChannelRows(null), [])
})

test('#3534 預設夥伴名字＝頻道名字（最多 40 字）；名字要 1 到 40 字、不含控制字元', () => {
  assert.equal(channelPartnerName(' asn開發 '), 'asn開發')
  assert.equal(Array.from(channelPartnerName('字'.repeat(60))).length, 40)
  assert.equal(cleanPartnerName(' 小明 '), '小明')
  assert.equal(cleanPartnerName('   '), '')
  assert.equal(cleanPartnerName('x'.repeat(41)), '')
  assert.equal(cleanPartnerName('a\u0007b'), '')
})

test('#3534 貼給頻道的說明：有技能說明網址與加入指令，名字用單引號包好', () => {
  const t = joinText('CODE123', "小明's")
  assert.ok(t.includes(SKILL_URL))
  assert.ok(t.includes(`node claim.mjs --join CODE123 --name '小明'\\''s'`))
  assert.ok(t.includes('不要寫進檔案'))
  assert.equal(SKILL_URL, 'https://asnmessenger.web.app/skill/asn-cloud-agent.md')
})

test('#3534 流程：打開就讀清單；選頻道帶入、預設名字是頻道名、改名後按加入拿到要貼的說明；複製', async () => {
  const api = fakeApi()
  const copied = []
  const f = createCloudChannels({ api, clipboard: async t => { copied.push(t) } })
  f.show(SLOT)
  assert.equal(f.state.stage, 'loading')
  await tick()
  assert.equal(f.state.stage, 'list')
  assert.deepEqual(api.calls[0], ['channels', 't5-cloud1'])
  f.choose('asn-dev')
  assert.equal(f.state.stage, 'list', '代理所在的頻道不能帶入')
  f.choose('trip')
  assert.equal(f.state.stage, 'list', '已加入的不能再帶入')
  f.choose('main')
  assert.equal(f.state.stage, 'naming')
  assert.equal(f.state.name, 'Claude')
  f.state.name = '   '
  await f.join()
  assert.equal(f.state.msg, CHANNEL_TEXT.nameBad)
  assert.equal(api.calls.length, 1, '名字不合格不送出')
  f.state.name = ' 小華 '
  await f.join()
  assert.deepEqual(api.calls[1], ['invite', 't5-cloud1', 'main', '小華'])
  assert.equal(f.state.stage, 'code')
  assert.equal(f.state.invite.name, '小華')
  assert.equal(f.state.invite.channel, 'Claude')
  assert.ok(f.state.invite.text.includes('--join JOIN-CODE-1'))
  await f.copy()
  assert.deepEqual(copied, [f.state.invite.text])
  assert.equal(f.state.copied, true)
  f.back()
  await tick()
  assert.equal(f.state.stage, 'list')
  assert.equal(f.state.invite, null, '回到清單就不留加入碼')
  f.hide()
  assert.equal(f.state.open, false)
})

test('#3534 流程：後台拒絕就停在取名那一步、顯示原因；讀清單失敗顯示原因；沒有加入碼不算成功', async () => {
  const f = createCloudChannels({ api: fakeApi({ invite: new Error('這個頻道已經加入 ASN 了') }) })
  f.show(SLOT); await tick()
  f.choose('main')
  await f.join()
  assert.equal(f.state.stage, 'naming')
  assert.equal(f.state.msg, '這個頻道已經加入 ASN 了')
  const g = createCloudChannels({ api: fakeApi({ list: new Error('找不到這個雲端代理') }) })
  g.show(SLOT); await tick()
  assert.equal(g.state.stage, 'list')
  assert.equal(g.state.msg, '找不到這個雲端代理')
  const h = createCloudChannels({ api: fakeApi({ invite: { id: 't5-x', name: '小華' } }) })
  h.show(SLOT); await tick()
  h.choose('main')
  await h.join()
  assert.equal(h.state.stage, 'naming')
  assert.equal(h.state.invite, null)
})

test('#3534 接線：配對流程帶著加入夥伴的子流程；電腦設定頁與手機帳號頁都把「加入夥伴」接到它；桌面指令接到後台動作', () => {
  assert.match(read('../../ui/lib/account/cloud-claim.mjs'), /partners: createCloudChannels\(\{ api, reactive \}\)/)
  assert.match(read('../../ui/lib/settings/settings-panel.mjs'), /@partners="b => cloudClaim\.partners\.show\(b\)"/)
  assert.match(read('../../ui/pages/m/m.html'), /@partners="openPartners"/)
  const parts = read('../../ui/parts/cloud-claim.mjs')
  assert.match(parts, /<template v-if="ps\.open">/)
  assert.match(parts, /<asn-dialog v-else layout="stack" class="cc-sheet" :title="C\.title"/, '手機的加入夥伴抽屜用共用外殼（外殼自己掛 sheet 錨點）')
  const tauri = read('../../ui/lib/core/tauri.mjs')
  assert.match(tauri, /channels: node => invoke\('cloud_channel_list', \{ node \}\)/)
  assert.match(tauri, /invite: \(node, channel, label\) => invoke\('cloud_channel_invite', \{ node, channel, label \}\)/)
  const lib = read('../../src-tauri/src/lib.rs')
  assert.equal((lib.match(/cloud_invite::cloud_channel_list, cloud_invite::cloud_channel_invite/g) || []).length, 2, '電腦版與手機版的指令清單都要登記')
})

test('#3534 畫面：電腦開對話框、手機開底部抽屜，列出頻道與按鈕', async () => {
  for (const layout of ['split', 'stack']) {
    const api = { ...fakeApi(), peek: async () => ({}), claim: async () => ({}) }
    const m = mountComponent(AsnCloudClaim, Vue => {
      const flow = createCloudClaim({ api, reactive: Vue.reactive })
      flow.partners.show(SLOT)
      return { flow, layout }
    })
    try {
      for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() }
      const doc = m.document
      if (layout === 'split') { assert.ok(doc.querySelector('.dlg .cch-list')); assertNoEl(doc.body, '.m-ops .cch-list') }
      else { assert.ok(doc.querySelector('.m-ops .cc-sheet[data-toast-anchor="sheet"] .cch-list')); assertNoEl(doc.body, '.dlg .cch-list') }
      const rows = doc.querySelectorAll('.cch-row')
      assert.equal(rows.length, 4)
      assert.equal(rows[0].querySelector('.cch-bring').textContent.trim(), '帶入')
      assert.ok(!rows[1].querySelector('.cch-bring'), '代理所在沒有帶入鈕')
      assert.ok(!rows[2].querySelector('.cch-bring'), '已加入沒有帶入鈕')
      assert.equal(rows[3].querySelector('.cch-bring').textContent.trim(), '重新產生')
      await m.trigger(rows[0].querySelector('.cch-bring'), 'click')
      await m.nextTick()
      assert.equal(doc.querySelector('.cch-input').value, 'Claude')
      await m.trigger(doc.querySelector('.cch-join'), 'click')
      for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() }
      assert.match(doc.querySelector('.cch-paste').textContent, /--join JOIN-CODE-1/)
    } finally { m.unmount() }
  }
})

test('#3534 帳號卡：已配對的雲端欄有「加入夥伴」，按了交出那台雲端的代號；沒配對時沒有', async () => {
  const acct = { account: 'me@example.test', plan: 'max', quota: {} }
  for (const layout of ['split', 'stack']) {
    const on = mountComponent(AsnAccountCard, { vendor: 'claude', acct, rows: [], layout, pairable: true, cloud: { node: 'C', label: '小真', online: false, text: '已配對，目前離線' } })
    try {
      const btn = on.container.querySelector('.asn-acct-cloud .asn-acct-cloudpartners')
      assert.ok(btn, `${layout}：離線也能加入夥伴`)
      assert.equal(btn.textContent.trim(), '加入夥伴')
      await on.trigger(btn, 'click')
      assert.deepEqual(on.emitted('partners')?.[0], [{ node: 'C', label: '小真' }])
    } finally { on.unmount() }
    const empty = mountComponent(AsnAccountCard, { vendor: 'claude', acct, rows: [], layout, pairable: true })
    try { assertNoEl(empty.container, '.asn-acct-cloudpartners', '還沒配對沒有加入夥伴') } finally { empty.unmount() }
  }
})
