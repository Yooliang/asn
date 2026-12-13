import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CloudInvitePanel } from '../../ui/lib/account/cloud-invite.mjs'
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { CLOUD_TEXT } from '../../ui/lib/mobile/mobile-cloud.mjs'
import { makeHost, setHost, host as originalHost } from '../../ui/lib/core/host.mjs'
import { mountComponent } from '../helpers/render.mjs'

const settle = async (n = 12) => { for (let i = 0; i < n; i++) await new Promise(r => setTimeout(r, 0)) }
const NODES = { nodes: [{ id: 'C1', name: '小真', last_seen_at: '2026-11-30T11:59:00Z', online: true }] }

async function shell(layout) {
  const invoke = async (cmd, args) => {
    if (cmd === 'auth_status') return { signed_in: true, email: 'me@example.com' }
    if (cmd === 'cloud_agent_list') return NODES
    if (cmd === 'cloud_agent_create') return { id: 'C9', name: args.name, key: 'TEST-KEY-0000', invite: '假的說明' }
    return null
  }
  setHost(makeHost({ core: { invoke } }))
  const m = mountComponent(SettingsPanel, { st: { version: '9.9.9' }, catKey: 'cloud', layout }, { globals: { navigator: { clipboard: { writeText: async () => {} } } } })
  await settle()
  return m
}
const finish = m => { m.unmount(); setHost(originalHost) }
const click = async (m, text) => {
  const b = m.findAll('button').find(x => x.textContent.trim() === text)
  assert.ok(b, `找不到按鈕「${text}」`)
  await m.trigger(b, 'click'); await settle()
}
const buttons = m => m.findAll('button').map(b => b.textContent.trim())
const paragraphs = m => m.findAll('p').map(p => p.textContent.trim())
const noBlank = (m, label) => {
  assert.ok(buttons(m).length > 0, `${label}：有按鈕`)
  for (const t of buttons(m)) assert.notEqual(t, '', `${label}：按鈕字不能是空的`)
  for (const t of paragraphs(m)) assert.notEqual(t, '', `${label}：段落字不能是空的`)
}

test('窄版（手機）雲端代理：清單畫面標題、邀請鈕、核准鈕、改名與撤銷鈕都有字', async () => {
  const m = await shell('stack')
  try {
    noBlank(m, '清單')
    assert.equal(m.find('.m-cloud').getAttribute('aria-label'), CLOUD_TEXT.title)
    for (const t of [CLOUD_TEXT.invite, CLOUD_TEXT.approveBtn, CLOUD_TEXT.rename, CLOUD_TEXT.revoke]) assert.ok(buttons(m).includes(t), `有按鈕「${t}」`)
    assert.ok(paragraphs(m).includes(CLOUD_TEXT.lostKey))
  } finally { finish(m) }
})

test('窄版（手機）雲端代理：建立表單與核准主機表單的標籤與按鈕都有字', async () => {
  const m = await shell('stack')
  try {
    await click(m, CLOUD_TEXT.invite)
    noBlank(m, '建立表單')
    for (const t of [CLOUD_TEXT.cancel, CLOUD_TEXT.create]) assert.ok(buttons(m).includes(t), `有按鈕「${t}」`)
    assert.ok(m.container.textContent.includes(CLOUD_TEXT.nameLabel) && m.container.textContent.includes(CLOUD_TEXT.nameHint))
    await click(m, CLOUD_TEXT.cancel)
    await click(m, CLOUD_TEXT.approveBtn)
    noBlank(m, '核准表單')
    for (const t of [CLOUD_TEXT.cancel, CLOUD_TEXT.approveGo]) assert.ok(buttons(m).includes(t), `有按鈕「${t}」`)
    for (const t of [CLOUD_TEXT.approveTitle, CLOUD_TEXT.approveCode, CLOUD_TEXT.approveName, CLOUD_TEXT.approveId]) assert.ok(m.container.textContent.includes(t), `有字「${t}」`)
  } finally { finish(m) }
})

test('窄版（手機）雲端代理：建立後的金鑰畫面步驟文字與顯示、複製按鈕都有字', async () => {
  const m = await shell('stack')
  try {
    await click(m, CLOUD_TEXT.invite)
    await click(m, CLOUD_TEXT.create)
    noBlank(m, '金鑰畫面')
    const text = m.container.textContent
    for (const t of [CLOUD_TEXT.created('雲端代理'), CLOUD_TEXT.step1, CLOUD_TEXT.step2, CLOUD_TEXT.step3, CLOUD_TEXT.clipNote, CLOUD_TEXT.waiting]) assert.ok(text.includes(t), `有字「${t}」`)
    for (const t of [CLOUD_TEXT.show, CLOUD_TEXT.copyKey, CLOUD_TEXT.copyInvite, CLOUD_TEXT.done]) assert.ok(buttons(m).includes(t), `有按鈕「${t}」`)
  } finally { finish(m) }
})

test('電腦版（split）雲端代理：畫面字維持原樣、沒有手機版面的元素', async () => {
  const m = await shell('split')
  try {
    assert.ok(m.find('.cloud-set') && !m.find('.m-cloud'))
    for (const t of ['邀請雲端代理', '輸入設備碼核准主機', '改名', '撤銷']) assert.ok(buttons(m).includes(t), `有按鈕「${t}」`)
    await click(m, '邀請雲端代理')
    await click(m, '建立')
    const text = m.container.textContent
    for (const t of ['已建立「雲端代理」', '第一步：把金鑰設到代理的平台', '第二步：把說明貼給代理', '第三步：等代理上線']) assert.ok(text.includes(t), `有字「${t}」`)
    for (const t of ['顯示', '複製金鑰', '複製給代理的說明', '完成（關掉後看不到金鑰）']) assert.ok(buttons(m).includes(t), `有按鈕「${t}」`)
  } finally { finish(m) }
})

for (const [layout, expectFilled] of [['split', false], ['stack', true]]) {
  test(`雲端代理頁收到手機的字：${layout} 版面${expectFilled ? '轉給畫面元件' : '不轉，電腦畫面字維持原樣'}`, async () => {
    const seen = []
    const Spy = { props: ['st', 'layout', 'joined', 'copyNote', 'inviteNote', 'text'], setup(p) { seen.push(p); return () => null }, template: '<i></i>' }
    const Probe = { ...CloudInvitePanel, components: { AsnCloudPanel: Spy } }
    setHost(makeHost({ core: { invoke: async cmd => (cmd === 'auth_status' ? { signed_in: true } : cmd === 'cloud_agent_list' ? NODES : null) } }))
    const m = mountComponent(Probe, { layout, text: CLOUD_TEXT }, { globals: { navigator: { clipboard: { writeText: async () => {} } } } })
    try {
      await settle()
      assert.ok(seen.length > 0, '畫面元件有被掛載')
      assert.equal(seen[0].layout, layout)
      assert.equal(Object.keys(seen[0].text).length > 0, expectFilled)
      if (expectFilled) assert.equal(seen[0].text.title, CLOUD_TEXT.title)
    } finally { finish(m) }
  })
}

test('電腦版（split）就算收到手機的字，畫面仍是電腦原本的字', async () => {
  setHost(makeHost({ core: { invoke: async cmd => (cmd === 'auth_status' ? { signed_in: true } : cmd === 'cloud_agent_list' ? NODES : null) } }))
  const m = mountComponent(CloudInvitePanel, { layout: 'split', text: { ...CLOUD_TEXT, invite: '手機的字', title: '手機標題' } }, { globals: { navigator: { clipboard: { writeText: async () => {} } } } })
  try {
    await settle()
    assert.ok(buttons(m).includes('邀請雲端代理') && !buttons(m).includes('手機的字'))
    assert.ok(!m.container.textContent.includes('手機標題') && m.find('.cloud-set'))
  } finally { finish(m) }
})
