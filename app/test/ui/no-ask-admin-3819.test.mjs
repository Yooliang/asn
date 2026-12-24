import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const APP = fileURLToPath(new URL('../../', import.meta.url))
const ROOTS = [
  { dir: 'ui', ext: /\.(mjs|js|html)$/, skip: /^ui\/vendor\// },
  { dir: 'src-tauri/src', ext: /\.rs$/ },
  { dir: 'src-tauri/gen/android/app/src/main', ext: /\.(kt|java|xml)$/ },
]
const WORD = /管理者/

const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(d => {
  const p = path.join(dir, d.name)
  return d.isDirectory() ? walk(p) : [p]
})

const isCommentLine = line => /^\s*(\/\/|\/\*|\*|<!--)/.test(line)
const literals = line => [...line.matchAll(/(['"`])((?:\\.|(?!\1).)*)\1/g)].map(m => m[2])

export function askAdminHits(rel, text) {
  const hits = []
  for (const [i, line] of text.replace(/\r\n/g, '\n').split('\n').entries()) {
    if (isCommentLine(line)) continue
    const parts = /\.(html|xml)$/.test(rel) ? [line] : literals(line)
    for (const s of parts) if (WORD.test(s)) hits.push(`${rel}:${i + 1} ${s.trim()}`)
  }
  return hits
}

const scanned = () => ROOTS.flatMap(({ dir, ext, skip }) => {
  const abs = path.join(APP, dir)
  if (!fs.existsSync(abs)) return []
  return walk(abs).map(f => path.relative(APP, f).split(path.sep).join('/')).filter(rel => ext.test(rel) && !skip?.test(rel))
})

test('_3819_畫面與 Rust 的字串都不叫人去找管理者', () => {
  const files = scanned()
  assert.ok(files.some(f => f.startsWith('ui/lib/')) && files.some(f => f.startsWith('src-tauri/src/')), `掃描範圍是空的：${files.length}`)
  const hits = files.flatMap(rel => askAdminHits(rel, fs.readFileSync(path.join(APP, rel), 'utf8')))
  assert.deepEqual(hits, [], '看到這句話的人自己就是管理的人：說發生什麼、現在怎麼辦；沒有能做的事就只說結果，不叫他去找別人（開發紀律第四節「畫面文案」第 8 條）')
})

test('_3819_守門抓得到改掉之前的寫法_註釋與工作管理員不算', () => {
  assert.equal(askAdminHits('src-tauri/src/relay/errors.rs', 'pub const BAD_REQUEST_TEXT: &str = "這個操作這次沒辦法送出，請把 ASN 更新到最新版再試；還是不行請告訴管理者。";').length, 1)
  assert.equal(askAdminHits('ui/lib/account/acct-error.mjs', "    return '操作失敗，請稍後再試；還是不行請告訴管理者。'").length, 1)
  assert.equal(askAdminHits('ui/lib/device/known-peers.mjs', '    return `${who}的指紋和之前不一樣，已經擋下。如果你沒動過它，不要按，並告訴管理者。`').length, 1)
  assert.equal(askAdminHits('ui/index.html', '<p>請告訴管理者</p>').length, 1)
  assert.deepEqual(askAdminHits('src-tauri/src/shell/self_update.rs', '//! 腳本裝在管理者所有的位置'), [])
  assert.deepEqual(askAdminHits('src-tauri/src/bridge/core.rs', 'const X: &str = "請用工作管理員結束它，群組管理員也可以";'), [])
})

test('_3819_同一句在電腦端與畫面端各一份的_改完仍是同一個字', () => {
  const rs = fs.readFileSync(path.join(APP, 'src-tauri/src/relay/errors.rs'), 'utf8')
  const mjs = fs.readFileSync(path.join(APP, 'ui/lib/notice/plain-errors.mjs'), 'utf8')
  const bad = /BAD_REQUEST_TEXT: &str = "([^"]+)"/.exec(rs)?.[1]
  assert.ok(bad && mjs.includes(`BAD_REQUEST_TEXT = '${bad}'`), bad)
  const noId = /NO_PARTNER_ID: &str = "([^"]+)"/.exec(fs.readFileSync(path.join(APP, 'src-tauri/src/bridge/partner_ops.rs'), 'utf8'))?.[1]
  assert.ok(noId && fs.readFileSync(path.join(APP, 'ui/lib/chat/chat-note.mjs'), 'utf8').includes(`NO_PARTNER_ID_TEXT = '${noId}'`), noId)
})
