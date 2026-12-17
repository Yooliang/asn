import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { malformedSelfVerifyLines, parseSelfVerifyLog, parseSince, parseVerifyChecklist, renderTickable, stepNotes, tickableItems } from '../../../ci/self-verify.mjs'

const SINCE = '2026-12-16T00:00:00Z'
const T = '2026-12-16T11:29:22Z info [elog] '
const CHECKLIST = [
  '- [ ] #3816 無頭版那台：先開一個停在確認畫面的夥伴再遠端開同名（應被擋），關掉第一個再開同名（應開得起來）',
  '- [ ] #4216 逾時後本人在終端按 Yes，外掛補寫回報時間是否一定在 Claude 寫完 settings.json 之後',
  '- [x] #4288 Windows 電腦與手機兩台雙向（手機答看電腦窗、電腦答看手機抽屜）',
].join('\n')

test('#4653 自驗 log 只認固定格式：整行「[自驗 #單號] 項目 結果」，結果只收過／沒過／部分', () => {
  const log = [
    '[自驗 #3816] 遠端開同名被擋 過',
    '[自驗 #4216] 補寫回報時間在 settings.json 之後 沒過',
    '一般 log 行提到 [自驗 #3816] 遠端開同名被擋 過 不算',
    '[自驗 #3816] 遠端開同名被擋 成功',
    '[自驗] 沒單號 過',
    '[自驗 #3816] 過',
  ].join('\n')
  assert.deepEqual(parseSelfVerifyLog(log), [
    { issue: 3816, item: '遠端開同名被擋', result: '過' },
    { issue: 4216, item: '補寫回報時間在 settings.json 之後', result: '沒過' },
  ])
})

test('#4653 三種真實 log 出口前綴都認：elog、前端 ui.log、bridge.log 毫秒；前綴後接一般文字不認', () => {
  const log = [
    '2026-12-16T11:29:22Z info [elog] [自驗 #3816] 遠端開同名 過',
    '2026-12-16T11:29:22.123Z warn [自驗 #4216] 補寫回報時間 沒過',
    '1765884562123 [自驗 #4288] Windows 電腦與手機兩台雙向 部分',
    '2026-12-16T11:29:22Z info [elog] 一般文字中間才出現 [自驗 #3816] 遠端開同名被擋 過',
    '2026-12-16T11:29:22.123Z info 一般文字 [自驗 #4216] 補寫回報時間 過',
    '1765884562123 一般文字 [自驗 #4288] Windows 電腦與手機兩台雙向 過',
  ].join('\n')
  assert.deepEqual(parseSelfVerifyLog(log), [
    { issue: 3816, item: '遠端開同名', result: '過' },
    { issue: 4216, item: '補寫回報時間', result: '沒過' },
    { issue: 4288, item: 'Windows 電腦與手機兩台雙向', result: '部分' },
  ])
  assert.deepEqual(tickableItems(CHECKLIST, log).map(r => r.issue), [3816])
})

test('#4653 清單解析：未勾與已勾都認，單號與文字分開', () => {
  const items = parseVerifyChecklist(CHECKLIST)
  assert.equal(items.length, 3)
  assert.deepEqual(items.map(i => [i.issue, i.done]), [[3816, false], [4216, false], [4288, true]])
})

test('#4653 只有結果過、單號對上、項目文字在清單行裡的才可勾；沒過與部分不勾', () => {
  const log = [
    '[自驗 #3816] 遠端開同名 過',
    '[自驗 #4216] 補寫回報時間 部分',
    '[自驗 #9999] 不在清單上 過',
    '[自驗 #4288] Windows 電腦與手機兩台雙向 過',
  ].join('\n')
  assert.deepEqual(tickableItems(CHECKLIST, log).map(r => r.issue), [3816])
})

test('#4653 同一項後來沒過就不可勾：以最後一筆結果為準', () => {
  const log = '[自驗 #3816] 遠端開同名 過\n[自驗 #3816] 遠端開同名 沒過\n'
  assert.deepEqual(tickableItems(CHECKLIST, log), [])
})

test('#4653 項目文字對不上清單行就不勾，不會勾到同單號的別項', () => {
  const log = '[自驗 #3816] 完全不同的項目 過\n'
  assert.deepEqual(tickableItems(CHECKLIST, log), [])
})

test('#4653 命令列：讀清單與 log 印出可勾項目；檔案讀不到就失敗、不印可勾', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'self-verify-4653-'))
  const checklist = path.join(dir, 'checklist.md')
  const log = path.join(dir, 'ui.log')
  fs.writeFileSync(checklist, CHECKLIST)
  fs.writeFileSync(log, `${T}[自驗 #3816] 遠端開同名 過\n`)
  try {
    const script = fileURLToPath(new URL('../../../ci/self-verify.mjs', import.meta.url))
    const out = execFileSync(process.execPath, [script, '--since', SINCE, checklist, log], { encoding: 'utf8' })
    assert.match(out, /可以自動勾掉 1 項/)
    assert.match(out, /- \[x\] #3816/)
    const bad = spawnSync(process.execPath, [script, '--since', SINCE, checklist, path.join(dir, 'no-such.log')], { encoding: 'utf8' })
    assert.notEqual(bad.status, 0)
    assert.doesNotMatch(bad.stdout, /可以自動勾掉/)
    assert.match(bad.stderr, /讀不到檔案/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('#4653 一筆過對到同單號多行清單就不勾，寫得更明確只對到一行才勾那一行', () => {
  const checklist = [
    '- [ ] #3816 遠端開同名被擋，關掉第一個再開同名應開得起來',
    '- [ ] #3816 遠端開同名被擋時要有提示',
  ].join('\n')
  assert.deepEqual(tickableItems(checklist, '[自驗 #3816] 遠端開同名被擋 過\n'), [])
  const specific = '[自驗 #3816] 遠端開同名被擋時要有提示 過\n'
  assert.deepEqual(tickableItems(checklist, specific).map(r => r.text), ['遠端開同名被擋時要有提示'])
})

test('#4653 最後一筆以清單行為單位：後來沒過或部分覆蓋先前不同寫法的過', () => {
  const failedLater = '[自驗 #3816] 遠端開同名 過\n[自驗 #3816] 再遠端開同名 沒過\n'
  assert.deepEqual(tickableItems(CHECKLIST, failedLater), [])
  const partialLater = '[自驗 #3816] 再遠端開同名 過\n[自驗 #3816] 遠端開同名 部分\n'
  assert.deepEqual(tickableItems(CHECKLIST, partialLater), [])
  const passedLater = '[自驗 #3816] 再遠端開同名 沒過\n[自驗 #3816] 遠端開同名 過\n'
  assert.deepEqual(tickableItems(CHECKLIST, passedLater).map(r => r.issue), [3816])
})

test('#4653 ci/self-verify.mjs 不含字面 NUL 位元組，git 認得是文字檔', () => {
  const bytes = fs.readFileSync(new URL('../../../ci/self-verify.mjs', import.meta.url))
  assert.equal(bytes.includes(0), false)
})

test('#4653 空白與 tab 分隔照收：行首尾空白、欄位間多個空白或 tab 都認，項目內空白收成一個', () => {
  const log = [
    '  [自驗  #3816]\t遠端開同名被擋\t過  ',
    '[自驗 #4216]  補寫回報時間   在 settings.json 之後  沒過',
    '2026-12-16T11:29:22Z\tinfo\t[elog]\t[自驗 #4288] Windows 電腦與手機兩台雙向 部分',
  ].join('\n')
  assert.deepEqual(parseSelfVerifyLog(log), [
    { issue: 3816, item: '遠端開同名被擋', result: '過' },
    { issue: 4216, item: '補寫回報時間 在 settings.json 之後', result: '沒過' },
    { issue: 4288, item: 'Windows 電腦與手機兩台雙向', result: '部分' },
  ])
  assert.deepEqual(malformedSelfVerifyLines(log), [])
})

test('#4653 極短項目文字不勾：去空白後少於 4 個字就算只對到一行也不勾，4 個字才勾', () => {
  assert.deepEqual(tickableItems(CHECKLIST, '[自驗 #3816] 開 過\n'), [])
  assert.deepEqual(tickableItems(CHECKLIST, '[自驗 #3816] 同名 過\n'), [])
  assert.deepEqual(tickableItems(CHECKLIST, '[自驗 #3816] 開同名 過\n'), [])
  assert.deepEqual(tickableItems(CHECKLIST, '[自驗 #3816] 遠端開同 過\n').map(r => r.issue), [3816])
})

test('#4653 清單重複行先去重：同一行重複出現只勾一次，已勾過的同一行不再勾', () => {
  const duplicated = [CHECKLIST.split('\n')[0], CHECKLIST.split('\n')[0]].join('\n')
  assert.deepEqual(tickableItems(duplicated, '[自驗 #3816] 遠端開同名 過\n').map(r => r.issue), [3816])
  const alreadyDone = ['- [x] #3816 遠端開同名被擋', '- [ ] #3816 遠端開同名被擋'].join('\n')
  assert.deepEqual(tickableItems(alreadyDone, '[自驗 #3816] 遠端開同名被擋 過\n'), [])
})

test('#4653 格式不對的自驗行挑得出來：行首是自驗標記但結果或單號不對算格式錯，一般 log 提到不算', () => {
  const log = [
    '[自驗 #3816] 遠端開同名被擋 成功',
    '[自驗] 沒單號 過',
    '2026-12-16T11:29:22Z info [elog] [自驗 #4216] 補寫回報時間',
    '一般 log 行提到 [自驗 #3816] 遠端開同名被擋 成功 不算',
    '[自驗 #3816] 遠端開同名被擋 過',
  ].join('\n')
  assert.deepEqual(malformedSelfVerifyLines(log), [
    '[自驗 #3816] 遠端開同名被擋 成功',
    '[自驗] 沒單號 過',
    '2026-12-16T11:29:22Z info [elog] [自驗 #4216] 補寫回報時間',
  ])
})

test('#4653 命令列：log 一筆都解析不到或有格式錯的行就失敗、不印可勾；多個 log 照給的先後，後面覆蓋前面', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'self-verify-4653-'))
  const checklist = path.join(dir, 'checklist.md')
  const first = path.join(dir, 'first.log')
  const second = path.join(dir, 'second.log')
  const empty = path.join(dir, 'empty.log')
  const malformed = path.join(dir, 'malformed.log')
  fs.writeFileSync(checklist, CHECKLIST)
  fs.writeFileSync(first, `${T}[自驗 #3816] 遠端開同名 過\n`)
  fs.writeFileSync(second, `${T}[自驗 #3816] 遠端開同名 沒過\n`)
  fs.writeFileSync(empty, '一般 log，沒有自驗紀錄\n')
  fs.writeFileSync(malformed, `${T}[自驗 #3816] 遠端開同名 成功\n${T}[自驗 #3816] 遠端開同名 過\n`)
  try {
    const script = fileURLToPath(new URL('../../../ci/self-verify.mjs', import.meta.url))
    const laterFails = spawnSync(process.execPath, [script, '--since', SINCE, checklist, first, second], { encoding: 'utf8' })
    assert.equal(laterFails.status, 0)
    assert.match(laterFails.stdout, /沒有可以自動勾掉的項目/)
    const laterPasses = spawnSync(process.execPath, [script, '--since', SINCE, checklist, second, first], { encoding: 'utf8' })
    assert.equal(laterPasses.status, 0)
    assert.match(laterPasses.stdout, /可以自動勾掉 1 項/)
    const none = spawnSync(process.execPath, [script, '--since', SINCE, checklist, empty], { encoding: 'utf8' })
    assert.notEqual(none.status, 0)
    assert.doesNotMatch(none.stdout, /可以自動勾掉|沒有可以自動勾掉/)
    assert.match(none.stderr, /一筆自驗紀錄都解析不到/)
    const bad = spawnSync(process.execPath, [script, '--since', SINCE, checklist, malformed], { encoding: 'utf8' })
    assert.notEqual(bad.status, 0)
    assert.doesNotMatch(bad.stdout, /可以自動勾掉/)
    assert.match(bad.stderr, /格式不對/)
    assert.match(bad.stderr, /遠端開同名 成功/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('#4653 極短的後來沒過照樣擋下先前的過：寫太短不能勾，但失敗訊號不忽略', () => {
  const log = '[自驗 #3816] 遠端開同名 過\n[自驗 #3816] 同名 沒過\n'
  assert.deepEqual(tickableItems(CHECKLIST, log), [])
})

test('#4653 缺項目文字算格式錯：空白三個以上或 tab 也不靜默成功，命令列失敗且不勾', () => {
  const emptyItemLines = [
    '[自驗 #3816]   過',
    '[自驗 #3816]\t\t\t沒過',
    '[自驗 #3816] \t 部分',
    '2026-12-16T11:29:22Z info [elog] [自驗 #3816]   過',
  ]
  const log = emptyItemLines.join('\n')
  assert.deepEqual(parseSelfVerifyLog(log), [])
  assert.deepEqual(malformedSelfVerifyLines(log), emptyItemLines)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'self-verify-4653-'))
  const checklist = path.join(dir, 'checklist.md')
  const emptyItem = path.join(dir, 'empty-item.log')
  fs.writeFileSync(checklist, CHECKLIST)
  fs.writeFileSync(emptyItem, `${T}[自驗 #3816] 遠端開同名 過\n${T}[自驗 #3816]   過\n`)
  try {
    const script = fileURLToPath(new URL('../../../ci/self-verify.mjs', import.meta.url))
    const run = spawnSync(process.execPath, [script, '--since', SINCE, checklist, emptyItem], { encoding: 'utf8' })
    assert.notEqual(run.status, 0)
    assert.doesNotMatch(run.stdout, /可以自動勾掉|沒有可以自動勾掉/)
    assert.match(run.stderr, /格式不對/)
    assert.match(run.stderr, /\[自驗 #3816\] {3}過/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('#4653 起算時間：早於起算時間與沒有時間的自驗行不算，起算時間當下與之後的才算', () => {
  const since = parseSince('2026-12-16T12:00:00Z')
  assert.equal(since, Date.parse('2026-12-16T12:00:00Z'))
  const line = at => `${at} [自驗 #3816] 遠端開同名 過`
  const log = [
    line('2026-12-16T11:59:59Z info'),
    line('1765886399999'),
    line('2026-12-16T12:00:00Z info'),
    '[自驗 #4216] 補寫回報時間 過',
  ].join('\n')
  assert.equal(parseSelfVerifyLog(log).length, 4)
  assert.deepEqual(parseSelfVerifyLog(log, since).map(e => e.issue), [3816])
  assert.deepEqual(tickableItems(CHECKLIST, log, since).map(r => r.issue), [3816])
  const old = [line('2026-12-16T11:59:59Z info'), line('1765886399999')].join('\n')
  assert.deepEqual(tickableItems(CHECKLIST, old, since), [])
  assert.deepEqual(tickableItems(CHECKLIST, '[自驗 #3816] 遠端開同名 過', since), [])
})

test('#4653 起算時間：舊版留下的「過」不能蓋掉新版的結果，也不能讓新版沒寫的項目被勾', () => {
  const since = parseSince('2026-12-16T12:00:00Z')
  const oldPass = '2026-12-16T10:00:00Z info [elog] [自驗 #3816] 遠端開同名 過'
  const newFail = '2026-12-16T13:00:00Z info [elog] [自驗 #3816] 遠端開同名 沒過'
  assert.deepEqual(tickableItems(CHECKLIST, `${oldPass}\n${newFail}`, since), [])
  const newPass = '2026-12-16T13:00:00Z info [elog] [自驗 #3816] 遠端開同名 過'
  const oldFail = '2026-12-16T10:00:00Z info [elog] [自驗 #3816] 遠端開同名 沒過'
  assert.deepEqual(tickableItems(CHECKLIST, `${oldFail}\n${newPass}`, since).map(r => r.issue), [3816])
  assert.deepEqual(tickableItems(CHECKLIST, `${oldPass}\n${newPass.replace('#3816', '#4216').replace('遠端開同名', '補寫回報時間')}`, since).map(r => r.issue), [4216])
})

test('#4653 起算時間：之前的格式錯行不擋，沒有時間的格式錯行照擋', () => {
  const since = parseSince('2026-12-16T12:00:00Z')
  const oldBad = '2026-12-16T10:00:00Z info [elog] [自驗 #3816] 遠端開同名 成功'
  const undatedBad = '[自驗 #3816] 遠端開同名 成功'
  assert.deepEqual(malformedSelfVerifyLines(oldBad, since), [])
  assert.deepEqual(malformedSelfVerifyLines(undatedBad, since), [undatedBad])
  assert.equal(malformedSelfVerifyLines(oldBad).length, 1)
})

test('#4653 起算時間的格式：要有日期、時間與時區，亂寫的不收', () => {
  assert.equal(parseSince('2026-12-16T19:00:00+08:00'), Date.parse('2026-12-16T11:00:00Z'))
  for (const bad of ['', undefined, 'yesterday', '2026-12-16', '2026-12-16T11:00:00', '1765886399999', '2026-13-45T11:00:00Z']) {
    assert.equal(parseSince(bad), null, String(bad))
  }
})

test('#4653 命令列：沒給或給錯起算時間就失敗、不印可勾；給了只勾起算時間之後的', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'self-verify-4653-'))
  const checklist = path.join(dir, 'checklist.md')
  const log = path.join(dir, 'bridge.log')
  fs.writeFileSync(checklist, CHECKLIST)
  fs.writeFileSync(log, '2026-12-16T10:00:00Z info [自驗 #3816] 遠端開同名 過\n')
  try {
    const script = fileURLToPath(new URL('../../../ci/self-verify.mjs', import.meta.url))
    const run = args => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' })
    for (const args of [[checklist, log], ['--since', checklist, log], ['--since', 'yesterday', checklist, log]]) {
      const r = run(args)
      assert.notEqual(r.status, 0, args.join(' '))
      assert.doesNotMatch(r.stdout, /可以自動勾掉|沒有可以自動勾掉/)
      assert.match(r.stderr, /--since/)
    }
    const before = run(['--since', '2026-12-16T12:00:00Z', checklist, log])
    assert.notEqual(before.status, 0)
    assert.doesNotMatch(before.stdout, /可以自動勾掉/)
    assert.match(before.stderr, /一筆自驗紀錄都解析不到/)
    const after = run(['--since', '2026-12-16T09:00:00Z', checklist, log])
    assert.equal(after.status, 0)
    assert.match(after.stdout, /可以自動勾掉 1 項/)
    const placed = run([checklist, log, '--since', '2026-12-16T09:00:00Z'])
    assert.equal(placed.status, 0)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

const STEPS = [
  '- [ ] #3816 無頭版那台：先開一個停在確認畫面的夥伴再遠端開同名（應被擋）',
  '- [ ] #3816 無頭版那台：關掉第一個再開同名（應開得起來）',
  '- [ ] #4216 逾時後本人在終端按 Yes，外掛補寫回報時間是否一定在 Claude 寫完 settings.json 之後',
].join('\n')
const BLOCKED = '[自驗 #3816] 先開一個停在確認畫面的夥伴再遠端開同名（應被擋）'
const REOPEN = '[自驗 #3816] 關掉第一個再開同名（應開得起來）'

test('#4653 輸出兩段：可勾清單，以及每一項對到的最後一行 log（先前的行不當證據）', () => {
  const log = [`2026-12-16T11:00:00Z info ${BLOCKED} 沒過`, `2026-12-16T11:30:00Z info ${BLOCKED} 過`, `2026-12-16T11:45:00Z info ${REOPEN} 過`].join('\n')
  const rows = tickableItems(STEPS, log)
  assert.deepEqual(rows.map(r => r.evidence), [`${BLOCKED} 過`, `${REOPEN} 過`])
  const text = renderTickable(rows)
  assert.match(text, /可以自動勾掉 2 項/)
  assert.match(text, /證據（log 裡最後那一行，貼到單上）/)
  assert.ok(text.indexOf('證據') > text.indexOf('- [x] #3816'))
  assert.ok(text.includes(`${BLOCKED} 過`) && text.includes(`${REOPEN} 過`))
  assert.ok(!text.includes('沒過'), '被後來的過取代的舊結果不出現在證據裡')
})

test('#4653 一項有多步：每步各一行，只做完一步就說還差哪一步，全做完就說全部做完', () => {
  const half = tickableItems(STEPS, `2026-12-16T11:30:00Z info ${BLOCKED} 過`)
  const notes = stepNotes(STEPS, half)
  assert.equal(notes.length, 1)
  assert.match(notes[0], /#3816 共 2 步：已勾 0、這次可勾 1、還差 1（無頭版那台：關掉第一個再開同名（應開得起來））/)
  const both = tickableItems(STEPS, `2026-12-16T11:30:00Z info ${BLOCKED} 過\n2026-12-16T11:45:00Z info ${REOPEN} 過`)
  assert.match(stepNotes(STEPS, both)[0], /共 2 步：已勾 0、這次可勾 2、還差 0，全部做完/)
  assert.deepEqual(stepNotes(STEPS, []), [stepNotes(STEPS, [])[0]].filter(Boolean))
  assert.match(renderTickable(half, notes), /一項有多步的：\n- #3816 共 2 步/)
})

test('#4653 只有一步的單號不出多步說明；已勾的步數算進「已勾」', () => {
  const rows = tickableItems(STEPS, '2026-12-16T11:00:00Z info [自驗 #4216] 補寫回報時間 過')
  assert.deepEqual(rows.map(r => r.issue), [4216])
  assert.deepEqual(stepNotes(STEPS, rows).filter(n => n.includes('#4216')), [])
  const done = STEPS.replace('- [ ] #3816 無頭版那台：先開', '- [x] #3816 無頭版那台：先開')
  const second = tickableItems(done, `2026-12-16T11:45:00Z info ${REOPEN} 過`)
  assert.match(stepNotes(done, second)[0], /已勾 1、這次可勾 1、還差 0，全部做完/)
  assert.deepEqual(stepNotes('- [ ] #4216 補寫回報時間', []), [])
})

test('#4653 命令列：印出可勾清單、證據與多步說明', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'self-verify-4653-'))
  const checklist = path.join(dir, 'checklist.md')
  const log = path.join(dir, 'bridge.log')
  fs.writeFileSync(checklist, STEPS)
  fs.writeFileSync(log, `2026-12-16T11:30:00Z info ${BLOCKED} 過\n`)
  try {
    const script = fileURLToPath(new URL('../../../ci/self-verify.mjs', import.meta.url))
    const out = execFileSync(process.execPath, [script, '--since', SINCE, checklist, log], { encoding: 'utf8' })
    assert.match(out, /可以自動勾掉 1 項/)
    assert.match(out, /證據（log 裡最後那一行，貼到單上）：\n- #3816 [^\n]+\n {2}\[自驗 #3816\] 先開一個停在確認畫面的夥伴再遠端開同名（應被擋） 過/)
    assert.match(out, /一項有多步的：\n- #3816 共 2 步/)
    assert.doesNotMatch(out, /2026-12-16|info/, '證據不帶時間與等級前綴，貼到單上只有固定詞彙')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('#4653 可勾 0 項時多步說明照印：一步都還沒對到，更要看到還差哪幾步', () => {
  const rows = tickableItems(STEPS, `2026-12-16T11:30:00Z info ${BLOCKED} 沒過`)
  assert.deepEqual(rows, [])
  const notes = stepNotes(STEPS, rows)
  assert.match(notes[0], /#3816 共 2 步：已勾 0、這次可勾 0、還差 2/)
  const text = renderTickable(rows, notes)
  assert.ok(text.startsWith('沒有可以自動勾掉的項目。'))
  assert.match(text, /一項有多步的：\n- #3816 共 2 步：已勾 0、這次可勾 0、還差 2（/)
  assert.equal(renderTickable([], []), '沒有可以自動勾掉的項目。')
})

test('#4653 命令列：可勾 0 項時也印多步說明', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'self-verify-4653-'))
  const checklist = path.join(dir, 'checklist.md')
  const log = path.join(dir, 'bridge.log')
  fs.writeFileSync(checklist, STEPS)
  fs.writeFileSync(log, `2026-12-16T11:30:00Z info ${BLOCKED} 沒過\n`)
  try {
    const script = fileURLToPath(new URL('../../../ci/self-verify.mjs', import.meta.url))
    const out = execFileSync(process.execPath, [script, '--since', SINCE, checklist, log], { encoding: 'utf8' })
    assert.match(out, /^沒有可以自動勾掉的項目。\n\n一項有多步的：\n- #3816 共 2 步/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
