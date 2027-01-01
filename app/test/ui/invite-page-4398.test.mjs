import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createGroupFlow } from '../../ui/lib/rooms/group-flow.mjs'
import { AI_NOTE_LABEL, AI_NOTE_MAX, AI_NOTE_TOO_LONG, INVITE_COPIED, INVITE_COPY, INVITE_LINE_UNAVAILABLE, INVITE_TWO_LINKS, INVITE_USED_UP, LIFF_ID_RE, LIFF_INVITE_ORIGIN, LIFF_INVITE_PATH, cleanInviteNote, createGroupApi, inviteBody, inviteView, lineInviteLink } from '../../ui/lib/rooms/groups.mjs'
import { mountComponent } from '../helpers/render.mjs'

let GroupSheet
{
  const warm = mountComponent({ render: () => null })
  try { ({ GroupSheet } = await import('../../ui/lib/rooms/group-sheet.mjs')) } finally { warm.unmount() }
}

const read = rel => fs.readFileSync(new URL(rel, import.meta.url), 'utf8')
const BACKEND = read('../../../supabase/functions/_shared/groups.ts')
const VECTORS = JSON.parse(read('../../../shared/test-vectors/invite-link.json'))
const CODE = 'AbCdEf0123456789_-xyz'
const ASN_LINK = `https://myasn.app/i/${CODE}`
const LINE_LINK = `https://liff.line.me/2007000001-AbCdEfGh/i/${CODE}`
const FRIEND = { id: 'H/財務', node: 'H', agent: '財務', nick: '財務', status: 'online', device: '家用機' }
const ROOM = { type: 'room', roomId: 'g1' }

function mountSheet(reply, { copyFails = () => false } = {}) {
  let flow
  const calls = [], copied = []
  const invoke = async (cmd, args) => { calls.push(args); return args.action === 'group_invite_create' ? reply : {} }
  const copy = async t => { if (copyFails(t)) throw new Error('剪貼簿被擋'); copied.push(t) }
  const m = mountComponent(GroupSheet, Vue => {
    flow = createGroupFlow({
      api: createGroupApi(invoke), copy, openRoom() {}, refreshRooms: async () => {},
      getFriends: () => [FRIEND], getRoom: () => undefined, logOf: () => [], reactive: Vue.reactive,
    })
    return { flow }
  })
  const find = sel => m.find(sel, m.document.body)
  const findAll = sel => m.findAll(sel, m.document.body)
  const text = sel => (find(sel)?.textContent ?? '').replace(/\s+/g, '')
  const type = async v => {
    const el = find('.gs-ainote')
    el.value = v; el.dispatchEvent(new m.window.Event('input')); await m.nextTick()
  }
  const settle = async () => { await m.nextTick(); await m.nextTick() }
  return { m, flow, calls, copied, find, findAll, text, type, settle }
}

test('#4398 身分備註上限、去字規則、LIFF 連結格式跟後台 groups.ts 與規則檔同一份', () => {
  assert.equal(Number(/export const AI_NOTE_MAX = (\d+);/.exec(BACKEND)?.[1]), AI_NOTE_MAX)
  assert.equal(/export const LIFF_INVITE_ORIGIN = "([^"]+)";/.exec(BACKEND)?.[1], LIFF_INVITE_ORIGIN)
  assert.equal(/export const LIFF_INVITE_PATH = "([^"]+)";/.exec(BACKEND)?.[1], LIFF_INVITE_PATH)
  assert.equal(/export const LIFF_ID_RE = \/(.+)\/;/.exec(BACKEND)?.[1], LIFF_ID_RE.source)
  assert.equal(/const NOT_ONE_LINE = \/(.+)\/u;/.exec(BACKEND)?.[1], '[\\p{Cc}\\p{Zl}\\p{Zp}]')
  assert.equal(VECTORS.liff.origin, LIFF_INVITE_ORIGIN)
  assert.equal(VECTORS.liff.path, LIFF_INVITE_PATH)
})

test('#4398 身分備註送出前照後台的規則去掉控制字元與分行、去頭尾空白；沒填就不帶', () => {
  assert.deepEqual(inviteBody(ROOM, 0, '  這位是\n案主\u2028  '), { kind: 'room', room: 'g1', ai_note: '這位是案主' })
  assert.deepEqual(inviteBody(ROOM, 0, ' \t '), { kind: 'room', room: 'g1' })
  assert.deepEqual(inviteBody(ROOM), { kind: 'room', room: 'g1' })
  assert.equal(cleanInviteNote('A\u0000B\u2029C'), 'ABC')
  assert.equal(inviteBody({ type: 'friend', friend: FRIEND }, 10, '甲'.repeat(AI_NOTE_MAX)).ai_note, '甲'.repeat(AI_NOTE_MAX))
})

test('#4398 LINE 連結只認後台給的、LIFF ID 合格式、結尾正好是這次邀請碼的那一條', () => {
  assert.equal(lineInviteLink(LINE_LINK, CODE), LINE_LINK)
  assert.equal(inviteView({ code: CODE, link: ASN_LINK, line_link: ` ${LINE_LINK}\n` }).lineLink, LINE_LINK)
  for (const bad of [
    `https://evil.example/i/${CODE}`,
    `http://liff.line.me/2007000001-AbCdEfGh/i/${CODE}`,
    'https://liff.line.me/2007000001-AbCdEfGh/i/AbCdEf0123456789_-xyZ',
    `https://liff.line.me.evil.example/2007000001-AbCdEfGh/i/${CODE}`,
    `https://liff.line.me/evil.example/i/${CODE}`,
    `https://liff.line.me/2007000001-AbCdEfGh/x/i/${CODE}`,
    `https://liff.line.me/2007000001-AbCdEfGh/i/${CODE}?next=x`,
    `https://liff.line.me/2007000001-AbCdEfGh/i/${CODE}/`,
    `https://liff.line.me/2007000001-AbCdEfGh/i/xx${CODE}`,
    undefined, 42,
  ]) assert.equal(inviteView({ code: CODE, link: ASN_LINK, line_link: bad }).lineLink, '', String(bad))
  assert.equal(lineInviteLink(LINE_LINK, ''), '')
})

test('#4398 邀請頁：打身分備註後建立，後台收到備註；完成頁兩條連結各自複製，完成頁顯示送出的那一句', async () => {
  const t = mountSheet({ id: 'inv1', code: CODE, link: ASN_LINK, line_link: LINE_LINK, expires_at: '2026-12-23T01:40:00Z' })
  try {
    t.flow.openInvite(ROOM); t.flow.state.consent = true; await t.m.nextTick()
    await t.type('  這位是會計師 ')
    assert.equal(t.flow.state.aiNote, '  這位是會計師 ', '打字時不改使用者打的字，免得游標跳走、注音選字被打斷')
    assert.equal(t.text('.gs-count'), `6/${AI_NOTE_MAX}`)
    await t.flow.confirmInvite(); await t.settle()
    assert.deepEqual(t.calls.at(-1), { action: 'group_invite_create', body: { kind: 'room', room: 'g1', ai_note: '這位是會計師', consent: true } })
    t.flow.state.aiNote = '後來改的字'; await t.m.nextTick()
    assert.equal(t.text('.gs-lead'), INVITE_TWO_LINKS)
    const rows = t.findAll('.gs-linkfield')
    assert.deepEqual(rows.map(r => r.querySelector('.gs-linkhead').textContent.trim()), ['對方用 ASN', '對方用 LINE'])
    assert.deepEqual(rows.map(r => r.querySelector('input').value), [ASN_LINK, LINE_LINK])
    assert.deepEqual(rows.map(r => r.querySelector('button').getAttribute('aria-label')), [`${INVITE_COPY} ASN 邀請連結`, `${INVITE_COPY} LINE 邀請連結`])
    rows[1].querySelector('button').click(); await t.settle()
    assert.deepEqual(rows.map(r => r.querySelector('button').textContent.trim()), [INVITE_COPY, INVITE_COPIED])
    rows[0].querySelector('button').click(); await t.settle()
    assert.deepEqual(rows.map(r => r.querySelector('button').textContent.trim()), [INVITE_COPIED, INVITE_COPY])
    assert.deepEqual(t.copied, [LINE_LINK, ASN_LINK])
    assert.match(t.text('.gs-body'), new RegExp(`${AI_NOTE_LABEL}：這位是會計師`))
    assert.doesNotMatch(t.text('.gs-body'), /後來改的字/)
    assert.match(t.text('.gs-body'), new RegExp(INVITE_USED_UP))
  } finally { t.m.unmount() }
})

test('#4398 複製失敗：按鈕不留「已複製」，說要長按哪一條自己複製', async () => {
  const t = mountSheet({ id: 'inv3', code: CODE, link: ASN_LINK, line_link: LINE_LINK }, { copyFails: s => s === LINE_LINK })
  const info = console.info; const logged = []
  console.info = (...a) => logged.push(a.join(' '))
  try {
    t.flow.openInvite(ROOM); t.flow.state.consent = true; await t.m.nextTick()
    await t.flow.confirmInvite(); await t.settle()
    const rows = t.findAll('.gs-linkfield')
    rows[0].querySelector('button').click(); await t.settle()
    rows[1].querySelector('button').click(); await t.settle()
    assert.deepEqual(rows.map(r => r.querySelector('button').textContent.trim()), [INVITE_COPY, INVITE_COPY])
    assert.match(t.text('.gs-body'), /複製失敗，請長按LINE連結自己複製。/)
    assert.ok(logged.some(l => l.includes('剪貼簿被擋')), '原文寫進記錄')
  } finally { console.info = info; t.m.unmount() }
})

test('#4398 身分備註超過上限：建立鈕變灰並說明，不送出；emoji 一個算一個字', async () => {
  const t = mountSheet({ id: 'inv4', code: CODE, link: ASN_LINK })
  try {
    t.flow.openInvite({ type: 'friend', friend: FRIEND }); t.flow.state.consent = true; await t.m.nextTick()
    await t.type('😀'.repeat(AI_NOTE_MAX))
    assert.equal(t.text('.gs-count'), `${AI_NOTE_MAX}/${AI_NOTE_MAX}`)
    assert.equal(t.findAll('.gs-body .asn-why:not(.gs-consent-why)').length, 0)
    await t.type('😀'.repeat(AI_NOTE_MAX + 1))
    assert.equal(t.text('.gs-count'), `${AI_NOTE_MAX + 1}/${AI_NOTE_MAX}`)
    assert.equal(t.text('.gs-body .asn-why'), AI_NOTE_TOO_LONG.replace(/\s+/g, ''))
    const confirm = t.findAll('.gs-foot button').at(-1)
    assert.equal(confirm.disabled, true)
    await t.flow.confirmInvite()
    assert.equal(t.calls.filter(c => c.action === 'group_invite_create').length, 0)
  } finally { t.m.unmount() }
})

test('#4398 後台沒給 LINE 連結：開頭只講一條，LINE 那一列說還不能邀請，不給複製', async () => {
  const t = mountSheet({ id: 'inv2', code: CODE, link: ASN_LINK, expires_at: '2026-12-23T01:40:00Z' })
  try {
    t.flow.openInvite({ type: 'friend', friend: FRIEND }); t.flow.state.consent = true; await t.m.nextTick()
    await t.flow.confirmInvite(); await t.settle()
    assert.equal(t.text('.gs-lead'), '把這個連結傳給要邀請的人：')
    const rows = t.findAll('.gs-linkfield')
    assert.equal(rows[1].querySelectorAll('input, button').length, 0, 'LINE 那一列沒有連結也沒有複製鈕')
    assert.equal(rows[1].querySelector('.asn-why').textContent.trim(), INVITE_LINE_UNAVAILABLE)
    assert.doesNotMatch(t.text('.gs-body'), new RegExp(AI_NOTE_LABEL))
  } finally { t.m.unmount() }
})
