import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { install, repoDir, tmp } from './_helpers.mjs'

const home = tmp()
install(home)
process.env.ASN_CLOUD_HOME = home
after(() => fs.rmSync(home, { recursive: true, force: true }))
const at = name => pathToFileURL(path.join(home, name)).href
const book = await import(at('ledger-book.mjs'))
const { Ledger, syncDir } = await import(at('ledger-files.mjs'))
const { cases } = JSON.parse(fs.readFileSync(path.join(repoDir, 'shared/test-vectors/ledger-files.json'), 'utf8'))

function onSystem(t, platform, code) {
  const was = Object.getOwnPropertyDescriptor(process, 'platform'), whole = fs.fsyncSync
  Object.defineProperty(process, 'platform', { ...was, value: platform })
  t.mock.method(fs, 'fsyncSync', fd => {
    if (!fs.fstatSync(fd).isDirectory()) return whole(fd)
    throw Object.assign(new Error(code), { code, syscall: 'fsync' })
  })
  t.after(() => Object.defineProperty(process, 'platform', was))
}

test('#9156 Windows 不能把資料夾寫進磁碟：帳本照常收信，記錄檔只寫一行', t => {
  onSystem(t, 'win32', 'EPERM')
  const ledger = new Ledger({ root: path.join(home, 'win') })
  assert.equal(ledger.openWriter(), true)
  const steps = cases[0].steps.filter(s => s.op[0] === 'sync' || s.op[0] === 'accept')
  assert.ok(steps.length >= 2)
  for (const { op: [name, room, ...rest], got } of steps) {
    const answer = (name === 'sync' ? book.ledgerSync : book.ledgerAccept)(ledger, { room }, ...rest)
    if (got.ok) assert.equal(answer.ok, true, JSON.stringify(answer))
  }
  ledger.closeWriter()
  assert.equal(fs.readFileSync(path.join(home, 'recv.log'), 'utf8').split('略過這一步').length - 1, 1)
})

test('#9156 不是 Windows、或是別種錯誤，照樣往外丟', async t => {
  for (const [platform, code] of [['linux', 'EPERM'], ['win32', 'EIO'], ['win32', 'ENOSPC']]) {
    await t.test(`${platform} ${code}`, t => {
      onSystem(t, platform, code)
      assert.throws(() => syncDir(home), { code })
    })
  }
})
