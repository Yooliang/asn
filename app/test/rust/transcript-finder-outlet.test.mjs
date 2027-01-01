// asn#2712：用對話編號找 Claude 對話記錄檔只有一個寫法 `launch/resume.rs` 的 `transcript_files`（docs/唯一出口.md）。
// 正式碼裡別的檔不准自己用編號組 `.jsonl` 檔名；要找檔的三個地方都叫這個出口。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { rustProd, isRustTestFile } from '../helpers/rust-source-scan.mjs'

const SRC = fileURLToPath(new URL('../../src-tauri/src/', import.meta.url))
const OUTLET = 'launch/resume.rs'
const CALLERS = ['bridge/partner_ops/transcripts.rs', 'vendors/claude/claude_resume_name.rs', 'launch/subagents.rs']
// 檔名整個由一個變數決定＝拿編號找檔：`format!("{sid}.jsonl")`、`format!("{}.jsonl", sid)`、`.with_extension("jsonl")`
const BY_ID = /format!\(\s*"\{[^{}"]*\}\.jsonl"|with_extension\(\s*"jsonl"\s*\)/

const rustFiles = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
  const p = path.join(dir, e.name)
  if (e.isDirectory()) return e.name === 'tests' ? [] : rustFiles(p)
  return e.name.endsWith('.rs') && !isRustTestFile(e.name) ? [p] : []
})
const rel = p => path.relative(SRC, p).split(path.sep).join('/')
const prod = file => rustProd(fs.readFileSync(path.join(SRC, file), 'utf8').replace(/\r\n/g, '\n'))

test('掃描抓得到自己組檔名的寫法，不會把別的副檔名組法算進去', () => {
  assert.match('let file = format!("{session_id}.jsonl");', BY_ID)
  assert.match('dir.join(format!("{}.jsonl", sid))', BY_ID)
  assert.match('dir.join(sid).with_extension("jsonl")', BY_ID)
  assert.doesNotMatch('work.join(format!("{stem}.{ext}"))', BY_ID)
  assert.doesNotMatch('home.join("session_index.jsonl")', BY_ID)
})

test('正式碼裡只有出口那一個檔用對話編號組記錄檔檔名', () => {
  const files = rustFiles(SRC).map(rel)
  assert.ok(files.length > 100, `只掃到 ${files.length} 個檔，掃描是不是壞了？`)
  assert.deepEqual(files.filter(f => BY_ID.test(prod(f))), [OUTLET])
})

test('要用編號找檔的三個地方都叫出口 transcript_files', () => {
  for (const f of CALLERS) assert.match(prod(f), /resume::transcript_files\(/, f)
})
