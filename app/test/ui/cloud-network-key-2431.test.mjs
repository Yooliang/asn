import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { ADD_TEXT, PASSWORD_PASTE, createAddDevice } from '../../ui/lib/account/add-device.mjs'
import { NETWORK_KEY_NOTE } from '../../ui/lib/account/cloud-invite.mjs'
import { guideByKey } from '../../ui/lib/settings/guides.mjs'
import { AsnAddDevice } from '../../ui/parts/add-device.mjs'
import { mountComponent } from '../helpers/render.mjs'

const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const guideLine = () => guideByKey('cloud').blocks.filter(b => b.k === 'li' && b.t.includes('「手動密碼」')).map(b => b.t)

test('#2431 密碼下方那行與使用指引都教兩種放法：秘密環境變數、平台的網路密鑰', () => {
  const lines = guideLine()
  assert.equal(lines.length, 1, '指引裡講手動密碼的只有一條')
  for (const [where, text] of [['設備頁', ADD_TEXT.onceNote], ['使用指引', lines[0]]]) {
    assert.match(text, /秘密環境變數/, `${where}：原本的放法還在`)
    assert.match(text, /ASN_RELAY_KEY/, `${where}：環境變數名稱還在`)
    assert.match(text, /網路密鑰/, `${where}：網路密鑰的放法`)
    assert.match(text, /x-relay-key/, `${where}：標頭名`)
    assert.ok(text.includes(NETWORK_KEY_NOTE), `${where}：兩處是同一句`)
    assert.match(text, /不要貼進聊天/, where)
  }
})

test('#2431 實際走「＋雲端代理」→「手動密碼」→「建立密碼」：密碼下方看得到兩種放法', async () => {
  let flow
  const api = { list: async () => ({ nodes: [] }), create: async () => ({ id: 'C3', name: '雲端代理', key: 'FAKE-VALUE' }) }
  const m = mountComponent(AsnAddDevice, Vue => {
    flow = createAddDevice({ api, reactive: Vue.reactive, status: async () => ({ signed_in: true }), copy: async () => {}, read: async () => '' })
    flow.start('agent')
    return { flow }
  })
  try {
    for (const sel of ['.ad-way-password', '.ad-make']) { await m.trigger(m.find(sel), 'click'); await settle(m) }
    const step = m.find('.ad-secret').closest('.ad-step').textContent
    assert.match(step, /秘密環境變數/)
    assert.ok(step.includes(NETWORK_KEY_NOTE), step)
  } finally { m.unmount() }
})

test('#6361 貼給代理的說明也講兩種放法，跟技能文件裡引的那句一字不差', () => {
  const line = PASSWORD_PASTE.split('\n').at(-1)
  assert.match(line, /ASN_RELAY_KEY/)
  assert.match(line, /網路密鑰/)
  assert.match(line, /不要印出或寫進任何檔案/)
  const skill = fs.readFileSync(new URL('../../../site_official/public/skill/asn-cloud-agent.md', import.meta.url), 'utf8')
  assert.ok(skill.split('\n').includes(line), line)
})
