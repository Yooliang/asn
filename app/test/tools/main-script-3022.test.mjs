import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { repoRoot } from '../../../build/lib/root.mjs'

const helper = pathToFileURL(path.join(repoRoot, 'build', 'lib', 'root.mjs')).href
const TOOL = `import { isMainScript } from '${helper}'\nif (isMainScript(import.meta.url)) process.stdout.write('ran')\n`

test('#3022 經目錄聯結或符號連結執行的腳本照樣執行，被別人 import 時不執行', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'main-3022-'))
  try {
    const real = path.join(dir, 'real')
    const link = path.join(dir, 'link')
    fs.mkdirSync(real)
    fs.writeFileSync(path.join(real, 'tool.mjs'), TOOL)
    fs.writeFileSync(path.join(real, 'user.mjs'), "import './tool.mjs'\n")
    fs.symlinkSync(real, link, 'junction')
    const run = file => execFileSync(process.execPath, [file], { encoding: 'utf8' })
    assert.equal(run(path.join(real, 'tool.mjs')), 'ran')
    assert.equal(run(path.join(link, 'tool.mjs')), 'ran', '經連結執行什麼都沒做')
    assert.equal(run(path.join(link, 'user.mjs')), '')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('#3022「是不是直接執行」只有一個出口：腳本不自己比 process.argv[1]', () => {
  const files = execFileSync('git', ['ls-files', '*.mjs', '*.js'], { cwd: repoRoot, encoding: 'utf8' }).split('\n')
    .filter(f => f && !f.startsWith('app/ui/') && !f.startsWith('site_console/') && !f.endsWith('.test.mjs') && f !== 'build/lib/root.mjs')
  assert.ok(files.includes('release/auto_publish.mjs'), '清單沒抓到發版腳本')
  const own = files.filter(f => fs.readFileSync(path.join(repoRoot, f), 'utf8').includes('process.argv[1]'))
  assert.deepEqual(own, [], '改用 build/lib/root.mjs 的 isMainScript(import.meta.url)')
})
