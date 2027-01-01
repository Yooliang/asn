import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { carriesFrame, MAIL_FORMAT, readFrame } from '../../../plugins/claude-mod/hooks/frame.ts'
import { asnBlocks, isForwarded, ownerMailFromText, parseRelayHead, startNotice, trackFromText, unwrapDelivery } from '../../../plugins/claude-mod/hooks/lib.ts'
import { createOutbox, createTurns } from '../../../plugins/claude-mod/hooks/turns.ts'

const read = rel => fs.readFileSync(new URL(`../../../${rel}`, import.meta.url), 'utf8')
const vector = JSON.parse(read('shared/test-vectors/mail-frame.json'))
const ID = '11111111-2222-3333-4444-555555555555'
const ID2 = '22222222-2222-3333-4444-555555555555'
const caseOf = name => vector.cases.find(c => c.name.startsWith(name)).text
const OWNER = 'u:3cda66252c34'
const wrap = text => `<cross-session-message from="x" from-name="H-收發室">\n${text}\n</cross-session-message>`

test('#9005 外掛讀新格式和共用樣本一致；讀不成的不當來信', () => {
  assert.equal(MAIL_FORMAT, vector.read_version)
  for (const { name, text, read: want } of vector.cases) {
    const got = readFrame(text)
    if (!want) {
      assert.equal(got, undefined, name)
      continue
    }
    const { room, trust, address, id, reply, sender, body, pair_room: pairRoom = '', pair_seq: pairSeq = 0 } = want
    assert.deepEqual(got, { room, trust, address, pairRoom, pairSeq, id, reply, sender, body }, name)
    const head = parseRelayHead(text)
    if (room) assert.equal(head, undefined, `${name}：群組的不當個人信追`)
    else assert.deepEqual(head, { trust, from: address, id, reply, sender, body }, name)
  }
})

test('#9005 新格式的信記得住要回誰；不用回的、群組的不記', () => {
  assert.deepEqual(trackFromText(caseOf('本人的信'), 't1'), { turnId: 't1', from: OWNER, id: ID })
  assert.deepEqual(ownerMailFromText(caseOf('本人的信')), { from: OWNER, id: ID })
  assert.deepEqual(trackFromText(caseOf('行尾是 CRLF'), 't1'), { turnId: 't1', from: 'W/my partner', id: ID })
  for (const name of ['夥伴的信', '舊後台沒說', '群組來信', '信任等級不是']) assert.equal(trackFromText(caseOf(name), 't1'), undefined, name)
  assert.equal(ownerMailFromText(caseOf('夥伴的信')), undefined)
})

test('#9408 多了房間編號和序號，照樣當個人信追，回的還是信上的回信位址', () => {
  const letter = caseOf('在一對一房間寄的信，本人寫的')
  assert.deepEqual([readFrame(letter).pairRoom, readFrame(letter).pairSeq], ['dm-0a1b2c3d4e5f60718293', 8])
  assert.deepEqual(trackFromText(letter, 't1'), { turnId: 't1', from: OWNER, id: ID })
  assert.equal(carriesFrame(letter), true)
  assert.equal(readFrame(letter.replace('房間序號：8', '房間序號：#x')).pairSeq, 0)
})

test('#9005 收發室代送的新格式認得出來；別人代送的照舊不拆', () => {
  const letter = caseOf('本人的信')
  assert.equal(isForwarded(wrap(letter)), true)
  assert.equal(parseRelayHead(unwrapDelivery(wrap(letter), 'H-收發室')).from, OWNER)
  assert.equal(parseRelayHead(unwrapDelivery(wrap(letter), 'H2-收發室')), undefined)
  assert.equal(parseRelayHead(`<pasted_content id="a1b2">\n${letter}\n</pasted_content id="a1b2">`)?.from, OWNER, '貼進來的外框先拆')
})

test('#9005 忙的時候插進新格式的信會提醒逐封回；群組的不算', () => {
  const insert = text => {
    const turns = createTurns()
    turns.start('t1', caseOf('本人的信'), trackFromText(caseOf('本人的信'), 't1'))
    const row = `The user sent the following message while you were working:\n${wrap(text)}\n\nPlease address it.`
    return turns.appended(row, true, trackFromText(text, ''))
  }
  const second = caseOf('行尾是 CRLF').replaceAll('\r\n', '\n').replaceAll(ID, ID2)
  assert.deepEqual(insert(second), [{ from: OWNER, id: ID }, { from: 'W/my partner', id: ID2 }])
  assert.equal(insert(caseOf('群組來信')), undefined)
  assert.equal(carriesFrame('先說 [ASN_HEAD] 是什麼'), false)
})

test('#9005 [ASN_REPLY 編號] 到 [ASN_REPLY_END] 包住的字認得出來，舊的 asn 區段照收', () => {
  const blocks = text => asnBlocks(text)
  assert.deepEqual(blocks(`前言\n[ASN_REPLY ${ID.toUpperCase()}]\n第一行\n\n第二行\n[ASN_REPLY_END]\n後話`), [{ id: ID, body: '第一行\n\n第二行', closed: true }])
  assert.deepEqual(blocks('[ASN_REPLY]\n好\n[ASN_REPLY_END]'), [{ body: '好', closed: true }])
  assert.deepEqual(blocks(`[ASN_REPLY ${ID}] 好了 [ASN_REPLY_END]`), [{ id: ID, body: '好了', closed: true }])
  assert.deepEqual(blocks(`[ASN_REPLY ${ID}]\n貼指令：\n\`\`\`sh\nls\n\`\`\`\n[ASN_REPLY_END]`), [{ id: ID, body: '貼指令：\n```sh\nls\n```', closed: true }])
  for (const mark of ['```', '````', '~~~']) {
    const sample = `前\n${mark}text\n[ASN_REPLY ${ID2}]\n範例\n[ASN_REPLY_END]\n${mark}\n後`
    assert.deepEqual(blocks(`[ASN_REPLY ${ID}]\n${sample}\n[ASN_REPLY_END]`), [{ id: ID, body: sample, closed: true }], '回覆裡放格式範例，整封一起寄')
  }
  assert.deepEqual(blocks(`[ASN_REPLY ${ID}] \`\`\`\n[ASN_REPLY_END]\n\`\`\`\n[ASN_REPLY_END]`), [{ id: ID, body: '```\n[ASN_REPLY_END]\n```', closed: true }])
  assert.deepEqual(blocks(`[ASN_REPLY ${ID}]\n\`\`\`\n沒收尾的程式碼\n[ASN_REPLY_END]\n[ASN_REPLY ${ID2}]\n乙\n[ASN_REPLY_END]`), [{ id: ID, body: '```\n沒收尾的程式碼', closed: true }, { id: ID2, body: '乙', closed: true }])
  assert.deepEqual(blocks(`   [asn_reply ${ID}]\n好\n[asn_reply_end]  `), [{ id: ID, body: '好', closed: true }])
  assert.deepEqual(blocks('[ASN_REPLY AAAAAAAA-2222-3333-4444-55555555BBBB]\n好\n[ASN_REPLY_END]'), [{ id: 'aaaaaaaa-2222-3333-4444-55555555bbbb', body: '好', closed: true }])
  const nested = `\`\`\`\`\n\`\`\`\n[ASN_REPLY_END]\n\`\`\`\`\n後`
  assert.deepEqual(blocks(`[ASN_REPLY ${ID}]\n${nested}\n[ASN_REPLY_END]`), [{ id: ID, body: nested, closed: true }], '收尾要跟開頭一樣長')
  assert.deepEqual(blocks(`    [ASN_REPLY ${ID}]\n縮排四格是範例\n[ASN_REPLY_END]`), [])
  assert.deepEqual(blocks(`[ASN_REPLY ${ID}]\n甲\n[ASN_REPLY ${ID2}]\n乙\n[ASN_REPLY_END]`), [{ id: ID, body: '甲', closed: true }, { id: ID2, body: '乙', closed: true }])
  assert.deepEqual(blocks(`[ASN_REPLY ${ID}]\n忘了收尾`), [{ id: ID, body: '忘了收尾', closed: false }])
  assert.deepEqual(blocks(`\`\`\`asn ${ID}\n舊寫法\n\`\`\`\n[ASN_REPLY ${ID2}]\n新寫法\n[ASN_REPLY_END]`), [{ id: ID, body: '舊寫法', closed: true }, { id: ID2, body: '新寫法', closed: true }])
  for (const text of [`把回覆寫在 [ASN_REPLY ${ID}] 和 [ASN_REPLY_END] 中間`, `\`\`\`\n[ASN_REPLY ${ID}]\n範例\n[ASN_REPLY_END]\n\`\`\``, '[ASN_REPLY]\n\n[ASN_REPLY_END]', '〔ASN_REPLY〕\n假的\n〔ASN_REPLY_END〕']) assert.deepEqual(blocks(text), [], text)
})

test('#9005 新寫法的回覆寄到信上的回信位址，帶那封的編號', async () => {
  const sent = []
  const turns = createTurns()
  const outbox = createOutbox(turns)
  const io = { send: async input => { sent.push(input) }, sid: async () => 's', load: async () => undefined, save: async () => undefined, log: () => {} }
  turns.start('t1', caseOf('本人的信'), trackFromText(caseOf('本人的信'), 't1'))
  outbox.begin('t1', caseOf('本人的信'))
  await outbox.row(io, 'row-1', `[ASN_REPLY ${ID}]\n收到\n[ASN_REPLY_END]`)
  assert.deepEqual(sent, [{ to: OWNER, body: '收到', expects_reply: false, reply_to: ID }])
  const closed = turns.close('t1')
  assert.deepEqual(turns.settle(closed, 'answer', false, { answers: new Map([[ID, 'replied']]) }).remind, [])
})

test('#9005 外掛用到的檔都包進安裝檔，漏一個外掛就載不起來', () => {
  const hooks = new URL('../../../plugins/claude-mod/hooks/', import.meta.url)
  const packed = Object.values(JSON.parse(read('app/src-tauri/tauri.conf.json')).bundle.resources)
  const used = fs.readdirSync(hooks).filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts')).flatMap(f => [...fs.readFileSync(new URL(f, hooks), 'utf8').matchAll(/from '\.\/([^']+)'/g)].map(m => `${m[1].replace(/\.ts$/, '')}.ts`))
  assert.ok(used.includes('frame.ts'))
  assert.deepEqual([...new Set(used)].filter(f => !packed.includes(`claude-mod/hooks/${f}`)), [])
})

test('#9005 外掛回報看得懂哪一種來信格式，開場說明兩種開頭都講', () => {
  assert.match(read('plugins/claude-mod/hooks/status.ts'), /mailFormat: MAIL_FORMAT/)
  assert.match(startNotice('1.0.0'), /「\[ASN_HEAD\]」或「\[RELAY 來信\]」/)
})
