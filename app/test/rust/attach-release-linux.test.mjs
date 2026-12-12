// release/github_release.mjs 的 attachToRelease：Linux 版附加到既有 Release（從 local-sign-publish-linux.test.mjs 分出來，檔案長度上限）。
// 注入假 gh 與假 fetch，不連網。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { attachToRelease, releaseState, reuseReleaseSig } from '../../../release/github_release.mjs'

const V = '0.2.38'
const APP = `ASN_${V}_amd64.AppImage`
const DEB = `ASN_${V}_amd64.deb`

// ---- Release 附加（真的 attachToRelease，注入 gh 與 fetch）
function attachWorld(release, { tamper = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lin-att-'))
  const files = [DEB, APP, `${APP}.sig`].map(n => { const f = path.join(dir, n); fs.writeFileSync(f, `content-of-${n}`); return { name: n, file: f } })
  const calls = []
  const gh = a => {
    calls.push(a)
    if (a[1] === 'view') { if (!release) throw new Error('release not found'); return JSON.stringify({ tagName: `v${V}`, isDraft: release.isDraft, assets: release.assets }) }
    return ''
  }
  const fetchFn = async url => {
    const n = decodeURIComponent(url.split('/').pop())
    const body = Buffer.from(tamper ? 'WRONG' : `content-of-${n}`)
    return { ok: true, status: 200, arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.length) }
  }
  return { files, calls, gh, fetchFn, tmp: dir }
}
test('附加：Release 已公開仍可附加三個檔，不建、不轉正式、不改 Latest', async () => {
  const a = attachWorld({ isDraft: false, assets: [{ name: `ASN_${V}_x64-setup.exe`, size: 1 }] })
  const r = await attachToRelease({ version: V, files: a.files, gh: a.gh, ghDownload: () => {}, fetchFn: a.fetchFn, tmp: a.tmp })
  assert.deepEqual(r.attached, [DEB, APP, `${APP}.sig`])
  assert.deepEqual(a.calls.filter(c => c[1] === 'upload').map(c => path.basename(c[3])), [DEB, APP, `${APP}.sig`])
  assert.ok(!a.calls.some(c => ['create', 'edit', 'delete', 'delete-asset'].includes(c[1])))
})
test('附加：同名檔已存在就停，什麼都不上傳（不覆蓋）；Release 不存在也停', async () => {
  const a = attachWorld({ isDraft: false, assets: [{ name: APP, size: 3 }] })
  await assert.rejects(attachToRelease({ version: V, files: a.files, gh: a.gh, ghDownload: () => {}, fetchFn: a.fetchFn, tmp: a.tmp }), /已經有 .*AppImage.*不覆蓋/)
  assert.ok(!a.calls.some(c => c[1] === 'upload'))
  const b = attachWorld(null)
  await assert.rejects(attachToRelease({ version: V, files: b.files, gh: b.gh, ghDownload: () => {}, fetchFn: b.fetchFn, tmp: b.tmp }), /Release 不存在/)
})
test('附加：重跑——同名檔已在且內容一致就不再上傳，只補缺的', async () => {
  const a = attachWorld({ isDraft: false, assets: [{ name: APP, size: Buffer.byteLength(`content-of-${APP}`) }] })
  const r = await attachToRelease({ version: V, files: a.files, gh: a.gh, ghDownload: () => {}, fetchFn: a.fetchFn, tmp: a.tmp })
  assert.deepEqual(r.attached, [DEB, APP, `${APP}.sig`])
  assert.deepEqual(a.calls.filter(c => c[1] === 'upload').map(c => path.basename(c[3])), [DEB, `${APP}.sig`])
})
test('附加：同名檔同大小但內容不同→上傳前就拒，upload 次數 0', async () => {
  const a = attachWorld({ isDraft: false, assets: [{ name: APP, size: Buffer.byteLength(`content-of-${APP}`) }] }, { tamper: true })
  await assert.rejects(attachToRelease({ version: V, files: a.files, gh: a.gh, ghDownload: () => {}, fetchFn: a.fetchFn, tmp: a.tmp }), /已經有 .*AppImage.*不覆蓋/)
  assert.equal(a.calls.filter(c => c[1] === 'upload').length, 0)
})
test('沿用 Release 上已公開的 .sig：公開且有檔才沿用；草稿、沒有該檔回 null（照常重簽）；查不到狀態、下載失敗或是空的就報錯停下，不重簽', async () => {
  const sigName = `${APP}.sig`
  const fetchFn = async () => ({ ok: true, status: 200, arrayBuffer: async () => Buffer.from('SIG-ON-RELEASE') })
  const gh = rel => () => JSON.stringify({ tagName: `v${V}`, isDraft: rel.isDraft, assets: rel.assets })
  assert.equal(await reuseReleaseSig({ gh: gh({ isDraft: false, assets: [{ name: sigName, size: 14 }] }), fetchFn, version: V, name: sigName }), 'SIG-ON-RELEASE')
  assert.equal(await reuseReleaseSig({ gh: gh({ isDraft: true, assets: [{ name: sigName, size: 14 }] }), fetchFn, version: V, name: sigName }), null)
  assert.equal(await reuseReleaseSig({ gh: gh({ isDraft: false, assets: [] }), fetchFn, version: V, name: sigName }), null)
  await assert.rejects(reuseReleaseSig({ gh: gh({ isDraft: false, assets: [{ name: sigName, size: 1 }] }), fetchFn: async () => ({ ok: false, status: 404 }), version: V, name: sigName }), /下載失敗.*不重簽/)
  await assert.rejects(reuseReleaseSig({ gh: gh({ isDraft: false, assets: [{ name: sigName, size: 1 }] }), fetchFn: async () => ({ ok: true, status: 200, arrayBuffer: async () => Buffer.from('  ') }), version: V, name: sigName }), /是空的/)
  assert.equal(await reuseReleaseSig({ gh: () => { throw new Error('release not found') }, fetchFn, version: V, name: sigName }), null)
  await assert.rejects(reuseReleaseSig({ gh: () => { throw new Error('HTTP 502') }, fetchFn, version: V, name: sigName }), /查不到.*不重簽/)
})
test('Release 狀態：只有「release not found」算沒有；認證、權限造成的 404 等其他錯誤一律丟出、不重簽', async () => {
  const fail = message => () => { throw new Error(message) }
  assert.equal(releaseState(fail('release not found\n'), V), null)
  for (const message of ['HTTP 404: Not Found (https://api.github.com/repos/o/r/releases/tags/v0.2.38)', 'gh: Not Found (HTTP 404)', 'HTTP 401: Bad credentials', 'GraphQL: Could not resolve to a Repository with the name \'o/r\'.']) {
    assert.throws(() => releaseState(fail(message), V), e => e.message === message, message)
    await assert.rejects(reuseReleaseSig({ gh: fail(message), version: V, name: `${APP}.sig` }), /查不到.*不重簽/, message)
  }
})
test('附加：上傳後下載比對不一致→報錯且不自動刪檔', async () => {
  const a = attachWorld({ isDraft: false, assets: [] }, { tamper: true })
  await assert.rejects(attachToRelease({ version: V, files: a.files, gh: a.gh, ghDownload: () => {}, fetchFn: a.fetchFn, tmp: a.tmp }), /sha256 跟本機的不一樣/)
  assert.ok(!a.calls.some(c => c[1].startsWith('delete')))
})
test('附加：目標 Release 是草稿就停，什麼都不上傳（官網連結會指到草稿、匿名 404）', async () => {
  const a = attachWorld({ isDraft: true, assets: [] })
  await assert.rejects(attachToRelease({ version: V, files: a.files, gh: a.gh, ghDownload: () => {}, fetchFn: a.fetchFn, tmp: a.tmp }), /還是草稿/)
  assert.ok(!a.calls.some(c => c[1] === 'upload'))
})
