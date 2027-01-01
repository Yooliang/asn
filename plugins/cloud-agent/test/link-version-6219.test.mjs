import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LINK_VERSION_NOTES } from '../../../app/ui/lib/link/link-core.mjs'
import { U } from '../../../supabase/test/_skill_fake_relay.mjs'
import { asnVersion } from '../build.mjs'
import { linkWorld, mailFrame } from './_link-world.mjs'

const SEQ = 1_766_542_269
const ON = { ASN_CLOUD_LINK: '1' }
const NO_POLL = { ASN_RECV_POLL_MS: '600000' }
const LINK_CODE = ['link.mjs', 'link-core.mjs', 'link-line.mjs']
const HELLO = { v: 1, t: 'hello', kind: 'cloud-agent-node', ver: asnVersion() }
const speak = v => ({ 'link-core.mjs': text => text.replace('export const LINK_VERSION = 1\n', `export const LINK_VERSION = ${v}\n`) })
const times = (text, part) => text.split(part).length - 1
const run = (name, options, fn) => test(name, async () => {
  const w = await linkWorld(options)
  try { await fn(w) } finally { await w.close() }
})
const rung = async (w, n) => {
  await w.until(() => w.bells.length > 0, '門鈴接上')
  await w.quiet()
  w.st.mail(n)
  w.ring({})
  await w.until(() => w.st.acks.flat().includes(U(n)), '門鈴響了去拉信')
}

run('#6219 只會 HTTPS 加門鈴的舊代理：常駐層開著、也在推，照樣靠門鈴收得到信', { env: NO_POLL, omit: LINK_CODE, bell: true, layer: true }, async w => {
  assert.equal(w.push(mailFrame(SEQ, { id: U(1), body: '推給常駐連線的' })), 0)
  await rung(w, 1)
  assert.deepEqual(w.rows().map(r => r.id), [U(1)])
  assert.equal(w.conns.length, 0)
})

run('#6219 新代理遇到舊後台（常駐層不理會版本）：照樣連、照樣直接收信，紀錄沒有錯誤也不提版本', { env: { ...ON, ...NO_POLL } }, async w => {
  const conn = await w.linked(1)
  assert.deepEqual(conn.got.slice(0, 2), [HELLO, { v: 1, t: 'resume', cursor: 0 }])
  conn.push(mailFrame(SEQ, w.st.mail(1)))
  await w.until(() => w.st.acks.flat().includes(U(1)), '第一封')
  await w.quiet()
  const pulls = w.count('inbox')
  conn.push(mailFrame(SEQ + 1, w.st.mail(2)))
  await w.until(() => w.st.acks.flat().includes(U(2)), '直接送到')
  assert.equal(w.count('inbox'), pulls)
  assert.doesNotMatch(w.log(), /即時連線：.*(版本|失敗|拒絕)|uncaught|unhandled/)
})

run('#6219 新代理遇到還沒有常駐層的後台：連不上也靠門鈴收得到信，沒有未處理的錯誤', { env: { ...ON, ...NO_POLL }, bell: true, upgrade: false }, async w => {
  await w.until(() => w.count('link_token') > 0, '試過要連')
  await rung(w, 1)
  assert.equal(w.conns.length, 0)
  assert.doesNotMatch(w.log(), /uncaught|unhandled/)
})

run('#6219 新代理接新常駐層：報了就談好，內文直接收，用不到的指令只當門鈴', { env: { ...ON, ...NO_POLL }, layer: true }, async w => {
  const conn = await w.linked(1)
  assert.deepEqual(conn.got[0], HELLO)
  assert.equal(w.push(mailFrame(SEQ, w.st.mail(1))), 1)
  await w.until(() => w.st.acks.flat().includes(U(1)), '直接送到')
  await w.quiet()
  const pulls = w.count('inbox')
  w.push({ v: 1, t: 'cmd', kind: 'perm_req' })
  await w.until(() => w.count('inbox') > pulls, '指令換成門鈴')
  assert.doesNotMatch(w.log(), /雲端代理沒有本機指令/)
})

for (const [v, why] of [[2, 'too_new'], [0, 'too_old']]) {
  run(`#6219 協定版本不合（代理說 ${v}）：記一行白話、不一直重連，照樣靠門鈴收得到信`, { env: { ...ON, ...NO_POLL }, edit: speak(v), bell: true, layer: true }, async w => {
    await w.until(() => w.log().includes(LINK_VERSION_NOTES[why]), '版本不合的說明')
    assert.equal(w.conns[0].closedWith, 4426)
    await rung(w, 1)
    await rung(w, 2)
    assert.equal(w.conns.length, 1)
    assert.equal(times(w.log(), LINK_VERSION_NOTES[why]), 1)
    assert.equal(w.push(mailFrame(SEQ, w.st.mails[0])), 0)
  })
}
