import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { attachId, inWorld, realPdf, realWebp, webpWith } from './_attach-world.mjs'

const TO = ['--to', 'W/小明', '--no-reply', '--body', 'x']
const MB = 1024 * 1024
const zip = tail => Buffer.from(`PK\x03\x04${tail}`, 'latin1')
const office = 'application/vnd.openxmlformats-officedocument.'
const KINDS = [
  ['webp', 'image/webp', realWebp(), 'RIFF0000WAVE'],
  ['pdf', 'application/pdf', realPdf('報表'), 'PK\x03\x04'],
  ['txt', 'text/plain', Buffer.from('純文字'), 'a\0b'],
  ['md', 'text/markdown', Buffer.from('# 標題'), 'a\0b'],
  ['json', 'application/json', Buffer.from('{"a":1}'), 'a\0b'],
  ['csv', 'text/csv', Buffer.from('a,b\n1,2\n'), 'a\0b'],
  ['zip', 'application/zip', zip('zip'), '%PDF-1.4'],
  ['docx', `${office}wordprocessingml.document`, zip('word/document.xml'), '%PDF-1.4'],
  ['xlsx', `${office}spreadsheetml.sheet`, zip('xl/workbook.xml'), 'PX'],
  ['pptx', `${office}presentationml.presentation`, zip('ppt/presentation.xml'), 'XK'],
]

const wrapped = (w, patch) => {
  fs.writeFileSync(path.join(w.dir, 'wrapped-send.mjs'), `import fs from 'node:fs'\n${patch}\nawait import('./send.mjs')\n`)
  return 'wrapped-send.mjs'
}

for (const [ext, mime, bytes, wrong] of KINDS) {
  test(`#6357 附件型別 .${ext}：上傳報的型別、下載存的副檔名都對，內容對不上兩邊都拒絕`, () => inWorld({
    attach_url: (hit, n, port) => [200, { url: `http://127.0.0.1:${port}/f?action=${n === 1 ? 'good' : 'bad'}`, name: '檔', mime, bytes: null }],
    good: () => [200, bytes],
    bad: () => [200, Buffer.from(wrong, 'latin1')],
  }, async w => {
    const sent = await w.run('send.mjs', ...TO, '--file', w.file(`檔.${ext}`, bytes))
    assert.equal(sent.status, 0, sent.stderr)
    const init = w.of('attach_init')[0].body
    assert.deepEqual([init.kind, init.mime, init.name], [ext === 'webp' ? 'image' : 'file', mime, `檔.${ext}`])
    assert.equal(w.of('PUT')[0].type, mime)
    const refused = await w.run('send.mjs', ...TO, '--file', w.file(`假.${ext}`, Buffer.from(wrong, 'latin1')))
    assert.equal(refused.status, 1)
    assert.ok(refused.stderr.includes(`檔案內容跟副檔名 .${ext} 對不上`), refused.stderr)
    assert.equal(w.of('attach_init').length, 1)
    const saved = await w.run('attach.mjs', '--id', attachId(1))
    assert.equal(saved.status, 0, saved.stderr)
    assert.equal(path.extname(saved.stdout.trim()), `.${ext}`)
    const bad = await w.run('attach.mjs', '--id', attachId(2))
    assert.equal(bad.status, 4)
    assert.match(bad.stderr, /檔案內容跟型別對不上/)
  }))
}

const filled = (head, size) => Buffer.concat([head, Buffer.alloc(size - head.length, head[head.length - 1] || 0x20)])
const webpOf = size => Buffer.concat([realWebp(), Buffer.alloc(size - realWebp().length)])

test('#6357 附件上限：照片剛好 5 MB、檔案剛好 25 MB 寄得出去，多一個位元組就擋；下載用同一個上限', () => inWorld({
  attach_url: (_, n, port) => [200, { url: `http://127.0.0.1:${port}/f?action=blob`, name: 'a', mime: n < 3 ? 'text/plain' : 'image/webp', bytes: null }],
  blob: (_, n) => [200, n === 1 ? filled(Buffer.from('a'), 25 * MB) : n === 2 ? filled(Buffer.from('a'), 25 * MB + 1) : webpOf(5 * MB + 1)],
}, async w => {
  const fits = await w.run('send.mjs', ...TO, '--file', w.file('a.webp', webpOf(5 * MB)), '--file', w.file('b.txt', filled(Buffer.from('a'), 25 * MB)))
  assert.equal(fits.status, 0, fits.stderr)
  assert.deepEqual(w.of('PUT').map(h => h.bytes.length), [5 * MB, 25 * MB])
  for (const [f, why] of [[w.file('c.webp', webpOf(5 * MB + 1)), /c\.webp：.*超過上限（至多 5 MB）/], [w.file('d.txt', filled(Buffer.from('a'), 25 * MB + 1)), /d\.txt：.*超過上限（至多 25 MB）/]]) {
    const r = await w.run('send.mjs', ...TO, '--file', f)
    assert.equal(r.status, 1)
    assert.match(r.stderr, why)
  }
  assert.equal(w.of('PUT').length, 2)
  assert.equal((await w.run('attach.mjs', '--id', attachId(1))).status, 0)
  for (const n of [2, 3]) {
    const r = await w.run('attach.mjs', '--id', attachId(n))
    assert.equal(r.status, 4)
    assert.match(r.stderr, /檔案超過上限，拒絕存檔/)
  }
}))

test('#6357 attach.mjs：不認得的型別拒絕存檔，不去下載', () => inWorld({ attach_url: (_, n, port) => [200, { url: `http://127.0.0.1:${port}/f?action=blob`, name: 'a.png', mime: 'image/png', bytes: null }] }, async w => {
  const r = await w.run('attach.mjs', '--id', attachId(1))
  assert.equal(r.status, 4)
  assert.match(r.stderr, /不認得的檔案型別，拒絕存檔/)
  assert.deepEqual(w.steps(), ['attach_url'])
}))

test('#6357 send.mjs --file：資料夾與具名管線不是檔案，講明原因，不連網路', { skip: process.platform === 'win32' && '這台沒有具名管線' }, () => inWorld({}, async w => {
  const dir = path.join(w.dir, '資料夾.txt'), pipe = path.join(w.dir, '管線.txt')
  fs.mkdirSync(dir)
  assert.equal(spawnSync('mkfifo', [pipe]).status, 0)
  for (const f of [dir, pipe]) {
    const r = await w.run('send.mjs', ...TO, '--file', f)
    assert.equal(r.status, 1)
    assert.ok(r.stderr.includes(`不是檔案：${f}`), r.stderr)
  }
  assert.deepEqual(w.steps(), [])
}))

test('#6357 send.mjs --file：讀到的長度跟剛量的不一樣，當成還在寫入，不寄', () => inWorld({}, async w => {
  const f = w.file('長大中.txt', 'hi')
  const r = await w.run(wrapped(w, `const real = fs.statSync\nfs.statSync = (p, ...a) => { const s = real(p, ...a); if (p === ${JSON.stringify(f)}) s.size += 1; return s }`), ...TO, '--file', f)
  assert.equal(r.status, 1)
  assert.match(r.stderr, /長大中\.txt：檔案還在寫入，等寫完再寄/)
  assert.deepEqual(w.steps(), [])
}))

test('#6357 send.mjs --file：拍攝資訊的標記大小寫都認得，前面隔著一段奇數長度的資料也找得到', () => inWorld({}, async w => {
  for (const [i, ids] of [['exif'], ['Xmp '], ['ABCD', 'EXIF'], ['ABCD', 'ABCD', 'XMP ']].entries()) {
    const r = await w.run('send.mjs', ...TO, '--file', w.file(`p${i}.webp`, webpWith(...ids)))
    assert.equal(r.status, 1, ids.join())
    assert.match(r.stderr, /照片帶著拍攝資訊/)
  }
  const clean = await w.run('send.mjs', ...TO, '--file', w.file('clean.webp', webpWith('ABCD')))
  assert.equal(clean.status, 0, clean.stderr)
}))

test('#6357 send.mjs --file：後台一直讀不到檔，確認總共試三次、隔 1 秒再隔 3 秒，然後放棄不寄；別種錯誤不重試', async () => {
  await inWorld({ attach_commit: () => [500, { error: 'storage_unavailable' }] }, async w => {
    const log = path.join(w.dir, 'waits.txt')
    const quick = wrapped(w, `const real = globalThis.setTimeout\nglobalThis.setTimeout = (f, ms, ...a) => { if (!new Error().stack.includes('/lib.mjs')) return real(f, ms, ...a); fs.appendFileSync(${JSON.stringify(log)}, ms + '\\n'); return real(f, ms / 100, ...a) }`)
    const r = await w.run(quick, ...TO, '--file', w.file('a.txt', 'hi'))
    assert.equal(r.status, 4)
    assert.match(r.stderr, /a\.txt：ASN 暫時讀不到這個附件，請再試一次/)
    assert.deepEqual(w.steps(), ['attach_init', 'PUT', 'attach_commit', 'attach_commit', 'attach_commit'])
    assert.deepEqual(fs.readFileSync(log, 'utf8').trim().split('\n'), ['1000', '3000'])
  })
  await inWorld({ attach_commit: () => [409, { error: 'not_uploaded' }] }, async w => {
    const r = await w.run('send.mjs', ...TO, '--file', w.file('a.txt', 'hi'))
    assert.equal(r.status, 4)
    assert.equal(w.of('attach_commit').length, 1)
  })
})

test('#6357 send.mjs --file：上傳卡住滿 120 秒就停，講明逾時，不確認也不寄', () => inWorld({ PUT: () => new Promise(r => setTimeout(() => r([200, {}]), 4000).unref()) }, async w => {
  const quick = wrapped(w, 'const real = AbortSignal.timeout.bind(AbortSignal)\nAbortSignal.timeout = ms => real(ms === 120_000 ? 300 : ms)')
  const r = await w.run(quick, ...TO, '--file', w.file('a.txt', 'hi'))
  assert.equal(r.status, 4, r.stderr)
  assert.match(r.stderr, /a\.txt：上傳失敗（超過 120 秒沒傳完）/)
  assert.deepEqual(w.steps(), ['attach_init', 'PUT'])
}))

test('#6357 send.mjs --file：附件編號不是 uuid 就停；大寫的編號寄信時一律轉小寫', async () => {
  await inWorld({ attach_init: (_, n, port) => [200, { id: '1', upload_url: `http://127.0.0.1:${port}/upload/1` }] }, async w => {
    const r = await w.run('send.mjs', ...TO, '--file', w.file('a.txt', 'hi'))
    assert.equal(r.status, 4)
    assert.match(r.stderr, /a\.txt：ASN 沒有給附件編號/)
    assert.deepEqual(w.steps(), ['attach_init'])
  })
  const id = 'abcdef01-0000-4000-8000-00000000000a'
  await inWorld({ attach_init: (_, n, port) => [200, { id: id.toUpperCase(), upload_url: `http://127.0.0.1:${port}/upload/1` }] }, async w => {
    const r = await w.run('send.mjs', ...TO, '--file', w.file('a.txt', 'hi'))
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(w.of('send')[0].body.attachment_ids, [id])
  })
})

test('#6357 send.mjs --file：檔名截到表情符號中間時，不留半個字', () => inWorld({}, async w => {
  const r = await w.run('send.mjs', ...TO, '--file', w.file(`${'a'.repeat(75)}😀.pdf`, realPdf('x')))
  assert.equal(r.status, 0, r.stderr)
  assert.equal(w.of('attach_init')[0].body.name, `${'a'.repeat(75)}.pdf`)
}))
