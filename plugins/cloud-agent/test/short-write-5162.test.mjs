import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { cleanEnv, install, tmp } from './_helpers.mjs'

const skip = process.platform === 'win32' ? '檔案大小上限要靠 bash 的 ulimit' : false
const FULL = 1024

const writeWithFullDisk = (dir, call) => spawnSync('bash', ['-c', 'ulimit -f 1; exec "$0" --input-type=module -e "$1"', process.execPath, `
  import { appendDurable, writeAtomic } from ${JSON.stringify(path.join(dir, 'lib.mjs'))}
  process.on('SIGXFSZ', () => {})
  try { ${call}; process.stdout.write('written') } catch (e) { process.stdout.write(e.code) }
`], { cwd: dir, encoding: 'utf8', env: cleanEnv({ ASN_CLOUD_HOME: dir }) })

const world = t => {
  const dir = tmp()
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  install(dir)
  return dir
}

test('#5162 磁碟只寫得進半封信：要當成寫失敗，不能當成收好了', { skip }, t => {
  const dir = world(t)
  const got = writeWithFullDisk(dir, `appendDurable('mail.jsonl', 'x'.repeat(${FULL * 3}))`)
  assert.equal(fs.statSync(path.join(dir, 'mail.jsonl')).size, FULL, '前提：真的只寫進去一半')
  assert.equal(got.stdout, 'EFBIG', got.stderr)
})

test('#5162 磁碟只寫得進半份進度檔：報失敗，原本那一份還在', { skip }, t => {
  const dir = world(t)
  fs.writeFileSync(path.join(dir, 'rooms.json'), '{"old":1}')
  const got = writeWithFullDisk(dir, `writeAtomic('rooms.json', 'x'.repeat(${FULL * 3}))`)
  assert.equal(got.stdout, 'EFBIG', got.stderr)
  assert.equal(fs.readFileSync(path.join(dir, 'rooms.json'), 'utf8'), '{"old":1}')
})
