import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { AccountLink } from '../../../cloudflare/relay-proxy/worker.js'
import { accept, fakeState, inner } from '../../../supabase/test/_link_object.mjs'
import { LINK_CLOSE_VERSION, LINK_DEFAULTS, LINK_VERSION_NOTES } from '../../ui/lib/link/link-core.mjs'
import { linkWorld, ME, settle, until } from '../helpers/web-link-rig.mjs'

const mail = seq => ({ v: 1, t: 'msg', seq, kind: 'mail', fmt: 1, a: 'inbox', b: { messages: [] } })
const said = (w, text) => w.logs.filter(l => l.includes(text)).length

async function opened(w, n = 1) {
  assert.ok(await until(() => w.sockets.length === n), `第 ${n} 條連線`)
  assert.equal(await w.sockets[n - 1].accept(), 204)
  return w.sockets[n - 1]
}

const run = (name, fn) => test(name, async () => {
  const w = linkWorld()
  try { w.tab(); await fn(w) } finally { w.end(); await settle() }
})

run('#6219 網頁連上先報自己的種類與版本，真的常駐層認得就只推內文、指令換成門鈴', async w => {
  const s = await opened(w)
  assert.deepEqual(s.sent[0], { v: 1, t: 'hello', kind: 'web', ver: '0.4.1', news: 1 })
  await settle()
  const layer = new AccountLink(fakeState(), { ASN_LINK_ENABLED: '1' })
  const { server } = await accept(layer, inner({ 'x-asn-link-node': ME.id }))
  server.send = text => s.push(text)
  for (const frame of s.sent) await layer.webSocketMessage(server, JSON.stringify(frame))
  const [{ rings }] = w.tabs
  const woken = async frame => { rings.length = 0; layer.push([ME.id], frame); await settle(); return rings }
  assert.deepEqual(await woken(mail(1)), [{ kind: 'mail' }])
  assert.deepEqual(await woken({ v: 1, t: 'cmd', kind: 'perm_req' }), [{ kind: 'perm_req' }])
  assert.match(fs.readFileSync(new URL('../../ui/lib/notice/desk-ask.mjs', import.meta.url), 'utf8'), /if \(!p\?\.kind \|\| p\.kind === 'perm_req'\) probe\?\.bell\(\)/, '權限框的門鈴帶了種類，名單上的大手照樣再問')
  assert.equal(said(w, '網頁沒有本機指令'), 0)
  assert.deepEqual(w.logs, [])
})

run('#6219 版本不合：記一行白話、門鈴照連，等滿十分鐘才再試；談好了再記一行', async w => {
  const s = await opened(w)
  const [{ time, services }] = w.tabs
  s.push({ v: 1, t: 'fallback', reason: 'version', why: 'too_old' })
  s.drop(LINK_CLOSE_VERSION)
  assert.equal(said(w, LINK_VERSION_NOTES.too_old), 1)
  assert.equal(services.link.state(), 'fallback')
  assert.ok(!w.bells[0].closed)
  await time.pass(LINK_DEFAULTS.versionMs - 1)
  assert.equal(w.sockets.length, 1)
  await time.pass(1)
  const again = await opened(w, 2)
  again.push({ v: 1, t: 'fallback', reason: 'version', why: 'too_old' })
  await time.pass(LINK_DEFAULTS.versionMs)
  const third = await opened(w, 3)
  assert.equal(said(w, LINK_VERSION_NOTES.too_old), 1)
  third.push({ v: 1, t: 'hello' })
  third.push({ v: 1, t: 'hello' })
  assert.equal(said(w, '版本對上了，恢復即時連線'), 1)
  assert.equal(services.link.state(), 'connected')
})
