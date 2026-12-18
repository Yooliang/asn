import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { attachToRelease, installerFiles, publishRelease } from '../../release/github_release.mjs'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-5146-'))
for (const k of ['TMPDIR', 'TEMP', 'TMP']) process.env[k] = root
after(() => fs.rmSync(root, { recursive: true, force: true }))

const V = '0.2.26'
const T = 'c'.repeat(40)
const left = () => fs.readdirSync(root).filter(n => n.startsWith('asn-gh-'))

function world({ rel = null, tamperDraft = false } = {}) {
  const dir = fs.mkdtempSync(path.join(root, 'src-'))
  const files = installerFiles(V).map(n => { const f = path.join(dir, n); fs.writeFileSync(f, `content-of-${n}`); return { name: n, file: f } })
  const state = { rel }
  const gh = args => {
    const [, sub, tag] = args
    if (sub === 'view') {
      if (!state.rel) throw new Error('release not found')
      return JSON.stringify({ tagName: tag, isDraft: state.rel.draft, assets: Object.entries(state.rel.assets).map(([name, b]) => ({ name, size: b.length })) })
    }
    if (sub === 'create') { state.rel = { draft: true, assets: {} }; return '' }
    if (sub === 'upload') { const f = args[3]; state.rel.assets[path.basename(f)] = fs.readFileSync(f); return '' }
    if (sub === 'edit') { state.rel.draft = !args.includes('--draft=false'); return '' }
    throw new Error(`沒想到的指令：${args.join(' ')}`)
  }
  const ghDownload = (version, name, d) => fs.writeFileSync(path.join(d, name), tamperDraft ? Buffer.from(`x${state.rel.assets[name]}`).subarray(0, state.rel.assets[name].length) : state.rel.assets[name])
  const fetchFn = async url => {
    const buf = state.rel && !state.rel.draft ? state.rel.assets[decodeURIComponent(url.split('/').pop())] : undefined
    if (!buf) return { ok: false, status: 404 }
    return { ok: true, status: 200, arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length) }
  }
  return { files, gh, ghDownload, fetchFn, state }
}

test('#5146 發一版沒給暫存資料夾：成功發完，自己開的 asn-gh-release-* 已刪', async () => {
  const w = world()
  const r = await publishRelease({ version: V, files: w.files, target: T, gh: w.gh, ghDownload: w.ghDownload, fetchFn: w.fetchFn })
  assert.deepEqual(r, { created: true, published: true })
  assert.deepEqual(left(), [])
})

test('#5146 發一版沒給暫存資料夾：中途丟錯也刪，錯照原樣丟出', async () => {
  const w = world({ tamperDraft: true })
  await assert.rejects(publishRelease({ version: V, files: w.files, target: T, gh: w.gh, ghDownload: w.ghDownload, fetchFn: w.fetchFn }), /下載回來的 sha256 跟本機的不一樣：不轉正式/)
  assert.equal(w.state.rel.draft, true)
  assert.deepEqual(left(), [])
})

test('#5146 呼叫的人給了暫存資料夾：不刪，裡面的東西照留', async () => {
  const w = world()
  const mine = fs.mkdtempSync(path.join(root, 'mine-'))
  try {
    await publishRelease({ version: V, files: w.files, target: T, gh: w.gh, ghDownload: w.ghDownload, fetchFn: w.fetchFn, tmp: mine })
    assert.ok(fs.readdirSync(mine).includes(`notes-${V}.md`))
    assert.deepEqual(fs.readdirSync(mine).filter(n => n.startsWith('dl-')), [])
    assert.deepEqual(left(), [])
  } finally { fs.rmSync(mine, { recursive: true, force: true }) }
})

test('#5159 呼叫的人給了暫存資料夾、草稿比對失敗：dl- 子資料夾也刪、原錯照丟、給的資料夾照留', async () => {
  const w = world({ tamperDraft: true })
  const mine = fs.mkdtempSync(path.join(root, 'mine-'))
  try {
    await assert.rejects(publishRelease({ version: V, files: w.files, target: T, gh: w.gh, ghDownload: w.ghDownload, fetchFn: w.fetchFn, tmp: mine }), /下載回來的 sha256 跟本機的不一樣：不轉正式/)
    assert.deepEqual(fs.readdirSync(mine).filter(n => n.startsWith('dl-')), [])
    assert.ok(fs.readdirSync(mine).includes(`notes-${V}.md`))
  } finally { fs.rmSync(mine, { recursive: true, force: true }) }
})

test('#5146 附加到既有 Release 不開暫存資料夾', async () => {
  const w = world({ rel: { draft: false, assets: {} } })
  const r = await attachToRelease({ version: V, files: w.files, gh: w.gh, ghDownload: () => {}, fetchFn: w.fetchFn })
  assert.deepEqual(r.attached, installerFiles(V))
  assert.deepEqual(left(), [])
})
