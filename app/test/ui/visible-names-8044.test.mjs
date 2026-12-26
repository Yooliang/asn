import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { visibleName } from '../../ui/lib/partner/partner-name.mjs'
import { buildCreate, createError, previewView, safeLabel, speakerLabels } from '../../ui/lib/rooms/groups.mjs'
import { createGroupFlow } from '../../ui/lib/rooms/group-flow.mjs'
import { roomItems } from '../../ui/lib/mobile/mobile-rooms.mjs'
import { emptyRowView } from '../../ui/lib/rooms/collab.mjs'
import { checkName } from '../../ui/lib/onboard/onboard.mjs'
import { mentionTargets } from '../../ui/lib/chat/mention.mjs'

const RL = '\u202e', Z = '\u200b', PROBES = JSON.parse(fs.readFileSync(new URL('../../../supabase/functions/_shared/visible_name_cases.json', import.meta.url), 'utf8')), BLANK = PROBES.blank

test('#8044：看不見的字先拿掉，拿掉後是空的就當沒有名字', () => {
  assert.equal(visibleName(`王小明${RL}abc`), '王小明abc')
  assert.equal(visibleName(`${Z} 王小明 ${Z}`), '王小明')
  for (const n of BLANK) assert.equal(visibleName(n), '', JSON.stringify(n))
  for (const n of [null, undefined, 5, {}]) assert.equal(visibleName(n), '')
})

test('#8044：表情、阿拉伯文、希伯來文、一個字的名字都照原樣', () => {
  for (const n of PROBES.same) assert.equal(visibleName(n), n)
  for (const [raw, want] of PROBES.cleaned) assert.equal(visibleName(raw), want)
})

test('#8044：群組名字和自己的名字：打看不見的字等於沒填，夾在裡面的拿掉', () => {
  for (const n of BLANK) {
    assert.equal(createError(n, []), '請先幫群組取個名字。')
    assert.equal(checkName(n).error, '名字不能是空的')
  }
  assert.equal(buildCreate(`財務${RL}小組`, []).name, '財務小組')
  assert.deepEqual(checkName(`王${Z}小明`), { ok: true, name: '王小明', error: '' })
})

test('#8044：改群組名字：送出去的是拿掉之後的；只差看不見的字不算有改', async () => {
  const sent = []
  const flow = createGroupFlow({ api: { rename: async (...a) => { sent.push(a) } }, copy: async () => {}, openRoom() {}, refreshRooms: async () => {}, getFriends: () => [], getRoom: () => ({ id: 'g1', name: '財務', is_host: true, role: 'owner', members: [] }), logOf: () => [] })
  flow.openManage('g1')
  flow.state.host = true
  for (const n of [Z, `財務${Z}`]) { flow.state.newName = n; await flow.rename() }
  assert.deepEqual(sent, [])
  flow.state.newName = `會計${RL}`
  await flow.rename()
  assert.deepEqual(sent, [['g1', '會計']])
})

test('#8044：以前存進去的名字，名單、發言者、邀請、協作頁都不會空白或倒過來', () => {
  const room = name => ({ id: 'g1', name, members: [], mine: [], last_body: '嗨', last_from_name: Z, last_from_kind: 'human' })
  assert.equal(roomItems([room(Z)])[0].name, '未命名的群組')
  assert.equal(roomItems([room(`財務${RL}小組`)])[0].name, '財務小組')
  assert.equal(roomItems([room('財務')])[0].last, '成員：嗨')
  assert.equal(safeLabel(`王小明${RL}abc`), '王小明abc')
  const members = [{ key: '~u:a', name: '王小明' }, { key: '~u:b', name: `王小明${Z}` }, { key: '~u:c', name: Z }]
  assert.deepEqual([...speakerLabels([], members)], [['~u:a', '王小明'], ['~u:b', '王小明（2）']])
  assert.deepEqual(mentionTargets([{ key: '~u:b', name: `小華${RL}` }]).map(t => t.label), ['小華'])
  const p = previewView({ kind: 'room', room_name: Z, inviter_name: `王${RL}` })
  assert.deepEqual([p.title, p.inviter], ['群組', '王'])
  assert.match(p.lead, /^王 邀請你加入群組「群組」。/)
  assert.equal(emptyRowView({ name: Z, ai_name: '小幫手', empty: ['ask'] }).name, '朋友')
})

test('#8044：訊息裡的網址自成一段，前後的方向控制字翻不到它', () => {
  const css = fs.readFileSync(new URL('../../ui/themes/base/style.css', import.meta.url), 'utf8')
  assert.match(css, /\.m-body\.md-on a\{unicode-bidi:isolate\}/)
})

test('#8044：畫面、後台、電腦程式三份規則一樣', () => {
  const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8')
  const js = read('../../ui/lib/partner/partner-name.mjs'), ts = read('../../../supabase/functions/_shared/visible_name.ts')
  const one = (s, re) => re.exec(s)?.[1]
  assert.equal(one(ts, /HIDDEN = (\/.*\/g);/), one(js, /LABEL_HIDDEN_MARKS = (\/.*\/g)/))
  assert.equal(one(ts, /SEEN = (\/.*\/u);/), one(js, /SEEN = (\/.*\/u)/))
  const names = read('../../src-tauri/src/mailroom/names.rs')
  const slashU = t => t.replace(/\\u\{([0-9a-f]+)\}/g, '\\u$1')
  assert.equal(`/${slashU(one(names, /SEEN\.get_or_init\(\|\| regex::Regex::new\(r"(.*?)"\)/))}/u`, one(js, /SEEN = (\/.*\/u)/))
  const rust = one(names, /fn label_drops[\s\S]*?matches!\(c, (.*)\)/)
  const list = rust.replace(/'\\u\{([0-9A-F]+)\}'/g, (_, h) => `\\u${h.toLowerCase()}`).replaceAll('..=', '-').replaceAll(' | ', '')
  assert.equal(`/[${list}]/g`, one(js, /LABEL_HIDDEN_MARKS = (\/.*\/g)/))
})
