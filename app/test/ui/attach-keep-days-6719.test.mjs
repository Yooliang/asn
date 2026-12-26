import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { mountComponent } from '../helpers/render.mjs'
import { fid, startFakeRelay, U } from '../fake-relay.mjs'
import { httpTransport, memStore } from '../helpers.mjs'

const { AttPhoto } = await import('../../ui/lib/photo/att-photo.mjs')
const { ATTACH_TEXT, bytesBase64, sendAttachment } = await import('../../ui/lib/web/web-attach.mjs')
const { sendBody } = await import('../../ui/lib/web/web-requests.mjs')
const { AsnCore } = await import('../../ui/lib/core/core.mjs')
const { friendlyPhotoError } = await import('../../ui/lib/photo/photo.mjs')

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../..')

test('#6719 過期照片的框寫這張實際的到期日，不寫死 30 天', async t => {
  const now = new Date()
  const at = new Date(now.getTime() - 5 * 86400_000)
  const day = at.getFullYear() === now.getFullYear() ? `${at.getMonth() + 1}/${at.getDate()}` : `${at.getFullYear()}/${at.getMonth() + 1}/${at.getDate()}`
  const p = { id: '11111111-1111-4111-8111-111111111111', kind: 'image', name: 'a.webp', expires_at: at.toISOString(), expired: true }
  const m = mountComponent(AttPhoto, { p, state: 'expired', box: { w: 280, h: 320, known: true }, title: 'a.webp' })
  t.after(() => m.unmount())
  await m.nextTick()
  assert.equal(m.find('small').textContent, `${day} 到期，已刪除`)
})

test('#6719 空間滿了的說明還在，但不寫死天數', () => {
  for (const text of [ATTACH_TEXT.quota_exceeded, ATTACH_TEXT.quota_exceeded_agent, friendlyPhotoError('attach_init HTTP 413 quota_exceeded')]) {
    assert.match(text, /過了保存期限會自動清掉/)
    assert.doesNotMatch(text, /\d+ ?天/)
  }
})

const HARD_CODED = /保存 ?\d+ ?天後|超過 ?\d+ ?天(保存|，檔案)|保存期限（\d+ ?天）/

test('#6719 給人看的字裡沒有寫死附件保存幾天：畫面、桌面程式、命令列、雲端代理與外掛', () => {
  const walk = dir => fs.readdirSync(path.join(root, dir), { recursive: true, withFileTypes: true })
    .filter(e => e.isFile() && /\.(mjs|js|html|rs|py)$/.test(e.name))
    .map(e => path.relative(root, path.join(e.parentPath, e.name)).replaceAll('\\', '/'))
    .filter(f => !/(^|\/)(vendor|node_modules|target|test|tests)\//.test(f) && !/(^|\/)tests?\.rs$/.test(f))
  const files = ['app/ui', 'app/src-tauri/src', 'plugins'].flatMap(walk)
  for (const f of ['app/ui/lib/photo/photo.mjs', 'app/ui/lib/photo/photo-inline.mjs', 'app/ui/lib/web/web-attach.mjs', 'app/src-tauri/src/media/attach.rs', 'app/src-tauri/src/cli/upload.rs', 'plugins/muse/asn.py', 'plugins/cloud-agent/node/attach.mjs']) assert.ok(files.includes(f), f)
  assert.deepEqual(files.filter(f => HARD_CODED.test(fs.readFileSync(path.join(root, f), 'utf8'))), [])
})

test('#6719 剛寄出的附件：到期時間用後台回的那一個，不自己算；沒回就當作不知道，不寫死天數', async () => {
  const at = '2027-03-23T00:00:00Z'
  const replies = [{ expires_at: at }, {}]
  const relay = await startFakeRelay({ node: 'T', members: [{ id: 'W', name: 'W', online: true, agents: [{ name: 'W-政策' }] }] })
  const sendAttachment = async () => ({ id: U(950 - replies.length), attachment_id: U(77), name: 'cat.webp', bytes: 1234, ...replies.shift() })
  const core = new AsnCore({ transport: { ...httpTransport(relay.url, '通訊錄'), sendAttachment }, store: memStore(), selfNode: 'T', windowName: '通訊錄', isChatVisible: async () => false, pollMs: 60_000, rosterMs: 60_000 })
  const friend = fid('W', 'W-政策')
  await core.start()
  const seen = []
  for (let i = 0; i < 2; i++) {
    await core.sendAttachment(friend, { name: 'cat.webp', data: 'UklG' }, '')
    seen.push(core.logOf(friend).at(-1).photos?.[0]?.expires_at)
  }
  await core.stop(); await relay.close()
  assert.deepEqual(seen, [at, null])
})

test('#6719 網頁：檔案傳好了、信沒寄成，同一則再寄一次不重傳，到期時間還是後台給的那一個', async () => {
  const at = '2027-03-23T00:00:00Z'
  const base = 'https://relay.example.test'
  const calls = []
  let down = true
  const call = async action => {
    calls.push(action)
    if (action === 'attach_init') return { id: U(77), upload_url: `${base}/up`, expires_at: at }
    if (action === 'send' && down) throw new Error('連線失敗：連不上 ASN，請檢查網路')
    return { id: U(78) }
  }
  const go = () => sendAttachment({ backend: { call }, base, fetchFn: async () => ({ ok: true }), log: () => {} }, { to_node: 'W', to_agent: 'W-政策', kind: 'file', name: 'a.txt', data: bytesBase64(new Uint8Array([97])), client_id: U(79) }, { sendBody })
  await assert.rejects(go, /連不上/)
  down = false
  assert.equal((await go()).expires_at, at)
  assert.deepEqual(calls, ['attach_init', 'attach_commit', 'send', 'send'])
})
