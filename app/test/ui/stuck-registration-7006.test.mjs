import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8')
const json = p => JSON.parse(read(p))

test('#7006 stuck 登記不再寫等已收掉的 #7101／#7107 進主線', () => {
  const contract = json('shared/vendors/contract.json')
  const stuck = contract.items.find(i => i.id === 'stuck')
  assert.ok(stuck, 'contract 要有 stuck')
  assert.doesNotMatch(stuck.note ?? '', /#7101|#7107/)
  assert.match(stuck.note ?? '', /擁有者 2026-12-30 決定/)
  assert.doesNotMatch(read('docs/design/VENDOR-CONTRACT.md'), /等 #7107、#7101 進主線|progress_at/)
  assert.doesNotMatch(stuck.note ?? '', /progress_at/)
})

test('#7006 Claude 的 stuck 照擁有者決定登記，不再寫等名單畫面', () => {
  const claude = json('shared/vendors/claude.json')
  const stuck = claude.routes.local.items.stuck
  assert.equal(stuck.status, 'cannot')
  assert.match(stuck.why, /擁有者 2026-12-30 決定/)
  assert.deepEqual(stuck.issues, [7006])
})

test('#7006 雲端路線的 stuck 照擁有者決定登記，不再寫寫好了還沒進主線', () => {
  const cloud = json('shared/vendors/routes/cloud.json')
  const stuck = cloud.items.stuck
  assert.equal(stuck.status, 'cannot')
  assert.match(stuck.why, /擁有者 2026-12-30 決定/)
})
