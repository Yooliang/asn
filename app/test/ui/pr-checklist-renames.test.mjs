import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { changedFiles, evaluate } from '../../../ci/pr-checklist.mjs'

test('#3280 改名搬移：舊路徑也在改動清單裡，把程式搬進 docs 貼「免檢查表」過不了', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prck-mv-'))
  const g = (...a) => { const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { cwd: dir, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr) }
  try {
    g('init', '-q', '-b', 'main')
    g('config', 'diff.renames', 'true')
    fs.mkdirSync(path.join(dir, 'app', 'ui'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'app', 'ui', 'x.mjs'), 'export const x = 1\n'.repeat(5))
    g('add', '-A')
    g('commit', '-q', '-m', 'base')
    g('checkout', '-q', '-b', 'move-x')
    fs.mkdirSync(path.join(dir, 'docs'))
    g('mv', 'app/ui/x.mjs', 'docs/x.mjs')
    g('commit', '-q', '-m', 'move')
    const { files, added } = changedFiles('main', dir)
    assert.deepEqual([...files].sort(), ['app/ui/x.mjs', 'docs/x.mjs'])
    assert.equal(evaluate({ title: 'docs', body: '', headRef: 'move-x', labels: ['免檢查表'], files, added }).pass, false)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})
