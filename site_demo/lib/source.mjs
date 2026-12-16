// 把建置要用的來源放進暫存資料夾：只拿 git 追蹤的檔，加上 release/prep.mjs 產的第三方程式
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { relayUrlSource } from '../../build/lib/relay-url.mjs'
import { RELAY_URL_FILE, VENDOR_FILES } from '../../build/lib/vendor-files.mjs'

// 畫面本身，加上產假後台要用到的冒煙零件與它讀的檔
const NEEDED = ['app/ui', 'app/test', 'app/src-tauri/tests', 'app/package.json', 'build/lib']
export const PREVIEW_RELAY_URL = 'https://example.com/relay'

const git = (repo, args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })

const copyInto = (from, to) => {
  fs.mkdirSync(path.dirname(to), { recursive: true })
  fs.copyFileSync(from, to)
}

const stageWorktree = (repo, into) => {
  const files = git(repo, ['ls-files', '-z', '--', ...NEEDED]).split('\0').filter(Boolean)
  for (const f of files.filter(x => fs.existsSync(path.join(repo, x)))) copyInto(path.join(repo, f), path.join(into, f))
}

// 目前分支的最新提交＋另一支分支，只在 git 物件庫裡合併：工作樹與索引都不動
const stageMerged = (repo, ref, into) => {
  let tree
  try {
    tree = git(repo, ['merge-tree', '--write-tree', 'HEAD', ref]).split('\n')[0].trim()
  } catch (e) {
    throw new Error(`目前分支和 ${ref} 合不起來（有衝突，或找不到那支分支）：${String(e.stdout || e.message).slice(0, 400)}`)
  }
  git(repo, ['archive', '--format=tar', '-o', path.join(into, 'source.tar'), tree, '--', ...NEEDED])
  execFileSync('tar', ['-xf', 'source.tar'], { cwd: into })   // 相對路徑：有些 tar 把「C:」當成遠端主機
  fs.rmSync(path.join(into, 'source.tar'))
}

export const runPrep = repo => execFileSync(process.execPath, [path.join(repo, 'release', 'prep.mjs')], { cwd: repo, stdio: 'inherit' })

export const stageSource = ({ repo, ref, into }) => {
  if (ref) stageMerged(repo, ref, into)
  else stageWorktree(repo, into)
  for (const name of VENDOR_FILES.filter(n => n !== RELAY_URL_FILE)) {
    const from = path.join(repo, 'app', 'ui', 'vendor', name)
    if (!fs.existsSync(from)) throw new Error(`缺 ${name}：先在 app 執行 npm install，再建一次`)
    copyInto(from, path.join(into, 'app', 'ui', 'vendor', name))
  }
  fs.writeFileSync(path.join(into, 'app', 'ui', 'vendor', RELAY_URL_FILE), relayUrlSource(PREVIEW_RELAY_URL))
}
