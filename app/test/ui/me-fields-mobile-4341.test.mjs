import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ME_FIELDS_MOBILE } from '../../ui/lib/core/storage-keys.mjs'

const uiDir = fileURLToPath(new URL('../../ui/', import.meta.url))
const skip = new Set(['vendor'])
const lists = new Set(['lib/core/storage-keys.mjs', 'lib/settings/setting-needs.mjs'])

const sources = (dir = uiDir, out = []) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) { if (!skip.has(e.name)) sources(p, out); continue }
    if (!/\.(mjs|js|html)$/.test(e.name)) continue
    const rel = path.relative(uiDir, p).split(path.sep).join('/')
    if (!lists.has(rel)) out.push([rel, fs.readFileSync(p, 'utf8')])
  }
  return out
}

const readers = (all, field) => {
  const re = new RegExp(`[.]${field}\\b|[{,] *${field}\\b *[:,}]|\\b${field}: `)
  return all.filter(([, src]) => re.test(src)).map(([rel]) => rel)
}

test('#4341 第 11 項：手機存檔欄位每一欄都有畫面在讀或寫', () => {
  const all = sources()
  const dead = ME_FIELDS_MOBILE.filter(f => readers(all, f).length === 0)
  assert.deepEqual(dead, [], `這些欄位登記在 ME_FIELDS_MOBILE，但 ui 裡沒有地方讀寫：${dead.join('、')}`)
})

test('#4341 第 11 項：舊手機頁留下的 navChat、ownerName 不再登記，navTab 留著且窄版在讀', () => {
  assert.equal(ME_FIELDS_MOBILE.includes('navChat'), false)
  assert.equal(ME_FIELDS_MOBILE.includes('ownerName'), false)
  assert.equal(ME_FIELDS_MOBILE.includes('navTab'), true)
  assert.ok(readers(sources(), 'navTab').includes('pages/list/use-devices-voice.mjs'))
})
