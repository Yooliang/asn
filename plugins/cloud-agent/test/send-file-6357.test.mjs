import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { attachId, inWorld, KEY, realPdf, realWebp, SIGNED, webpWith } from './_attach-world.mjs'

const TO = ['--to', 'W/小明', '--no-reply']
const quiet = (r, why) => assert.ok(!(r.stdout + r.stderr).includes(SIGNED) && !(r.stdout + r.stderr).includes(KEY), why ?? '上傳網址與金鑰不能印出來')

test('#6357 send.mjs --file：兩個檔依序 attach_init、PUT、attach_commit，全部成功才 send，內文前面每個附件一行', () => inWorld({}, async w => {
  const photo = realWebp(), pdf = realPdf('九月報表')
  const r = await w.run('send.mjs', ...TO, '--body', '請看附件', '--file', w.file('貓 1（最新）.webp', photo), '--file', w.file('報表.PDF', pdf))
  assert.equal(r.status, 0, r.stderr)
  assert.deepEqual(w.steps(), ['attach_init', 'PUT', 'attach_commit', 'attach_init', 'PUT', 'attach_commit', 'send'])
  assert.deepEqual(w.of('attach_init').map(h => h.body), [
    { kind: 'image', mime: 'image/webp', name: '貓 1 最新.webp', bytes: photo.length },
    { kind: 'file', mime: 'application/pdf', name: '報表.pdf', bytes: pdf.length },
  ])
  const [p1, p2] = w.of('PUT')
  assert.ok(p1.bytes.equals(photo) && p2.bytes.equals(pdf), '位元組原樣上傳')
  assert.deepEqual([p1.type, p2.type, p1.key, p2.key], ['image/webp', 'application/pdf', null, null], '上傳帶檔案型別、不帶節點金鑰')
  const [mail] = w.of('send').map(h => h.body)
  assert.deepEqual(mail.attachment_ids, [attachId(1), attachId(2)])
  assert.equal(mail.body, '〔照片〕貓 1 最新.webp\n〔檔案〕報表.pdf\n請看附件')
  quiet(r)
}))

test('#6357 send.mjs：沒有附件時照舊，不送 attachment_ids；只有附件沒有內文也寄得出去', () => inWorld({}, async w => {
  const plain = await w.run('send.mjs', ...TO, '--body', '你好')
  assert.equal(plain.status, 0, plain.stderr)
  assert.deepEqual(w.steps(), ['send'])
  assert.ok(!('attachment_ids' in w.of('send')[0].body))
  const only = await w.run('send.mjs', ...TO, '--file', w.file('a.webp', realWebp()))
  assert.equal(only.status, 0, only.stderr)
  assert.equal(w.of('send')[1].body.body, '〔照片〕a.webp')
  const none = await w.run('send.mjs', ...TO)
  assert.equal(none.status, 1)
  assert.match(none.stderr, /內文是空的/)
}))

test('#6357 send.mjs --file：任何一步失敗就不寄信，講白話也留原文，不印上傳網址', async () => {
  const cases = [
    [{ attach_init: () => [413, { error: 'quota_exceeded' }] }, /空間滿了.*attach_init HTTP 413 quota_exceeded/, 0],
    [{ PUT: () => [403, {}] }, /b\.pdf：上傳失敗（HTTP 403）/, 0],
    [{ attach_commit: () => [400, { error: 'has_metadata' }] }, /拍攝資訊.*attach_commit HTTP 400 has_metadata/, 1],
    [{ attach_commit: (hit, n) => n === 2 ? [409, { error: 'not_uploaded' }] : [200, { ok: true, id: hit.body.id }] }, /c\.txt：檔案還沒傳完/, 2],
  ]
  for (const [over, why, commits] of cases) {
    await inWorld(over, async w => {
      const r = await w.run('send.mjs', ...TO, '--body', 'x', '--file', w.file('b.pdf', realPdf('b')), '--file', w.file('c.txt', '文字'))
      assert.equal(r.status, 4, String(why))
      assert.match(r.stderr, why)
      assert.equal(w.of('send').length, 0, '不能寄信')
      assert.equal(w.of('attach_commit').length, commits)
      quiet(r)
    })
  }
})

test('#6357 send.mjs --file：上傳網址的主機或通訊協定跟後端不同就拒絕，不送出檔案；轉址也不跟', async () => {
  for (const make of [port => `http://localhost:${port}/upload/1?token=${SIGNED}`, port => `https://127.0.0.1:${port}/upload/1?token=${SIGNED}`, () => null]) {
    await inWorld({ attach_init: (_, n, port) => [200, { id: attachId(n), upload_url: make(port) }] }, async w => {
      const r = await w.run('send.mjs', ...TO, '--body', 'x', '--file', w.file('a.txt', 'hi'))
      assert.equal(r.status, 4)
      assert.match(r.stderr, /上傳網址不在 ASN 的主機上，拒絕上傳/)
      assert.deepEqual(w.steps(), ['attach_init'])
      quiet(r)
    })
  }
  await inWorld({ PUT: (_, n, port) => [303, {}, { location: `http://localhost:${port}/elsewhere` }] }, async w => {
    const r = await w.run('send.mjs', ...TO, '--body', 'x', '--file', w.file('a.txt', 'hi'))
    assert.equal(r.status, 4)
    assert.deepEqual(w.steps(), ['attach_init', 'PUT'], '不能跟著轉址去別的主機')
  })
})

test('#6357 send.mjs --file：後台暫時讀不到檔只重試 attach_commit，不重新上傳', () => inWorld({ attach_commit: (hit, n) => n === 1 ? [500, { error: 'storage_unavailable' }] : [200, { ok: true, id: hit.body.id }] }, async w => {
  const r = await w.run('send.mjs', ...TO, '--body', 'x', '--file', w.file('a.txt', 'hi'))
  assert.equal(r.status, 0, r.stderr)
  assert.deepEqual(w.steps(), ['attach_init', 'PUT', 'attach_commit', 'attach_commit', 'send'])
}))

test('#6357 send.mjs --file：信已寄出但附件沒附上，印出缺哪個檔、結束碼 5、只寄一次', () => inWorld({ send: () => [200, { id: attachId(9), attachments_missing: [attachId(2)] }] }, async w => {
  const r = await w.run('send.mjs', ...TO, '--body', 'x', '--file', w.file('a.txt', 'hi'), '--file', w.file('b.webp', realWebp()))
  assert.equal(r.status, 5, r.stderr)
  assert.match(r.stdout, /^sent id=/, '信照樣算寄出')
  assert.match(r.stderr, /信已寄出，但 b\.webp 沒附上。不要重寄整封信/)
  assert.equal(w.of('send').length, 1)
}))

test('#6357 send.mjs --file：長中文檔名截在 80 字內，副檔名還在', () => inWorld({}, async w => {
  const r = await w.run('send.mjs', ...TO, '--body', 'x', '--file', w.file(`${'報'.repeat(75)}.docx`, Buffer.from('PK\x03\x04docx')), '--file', w.file(`${'表'.repeat(82)}.pdf`, realPdf('x')))
  assert.equal(r.status, 0, r.stderr)
  const [doc, pdf] = w.of('attach_init').map(h => h.body.name)
  assert.equal(doc, `${'報'.repeat(75)}.docx`)
  assert.equal(pdf, `${'表'.repeat(76)}.pdf`)
}))

test('#6357 send.mjs --file：不合格的檔在本機就擋下來，沒有任何網路請求，訊息講得出原因', () => inWorld({}, async w => {
  const ok = w.file('ok.txt', 'hi')
  const cases = [
    [[w.file('exif.webp', webpWith('EXIF'))], /exif\.webp：照片帶著拍攝資訊/],
    [[w.file('xmp.webp', webpWith('XMP '))], /xmp\.webp：照片帶著拍攝資訊/],
    [[ok, ok, ok, ok, ok], /一次最多 4 個附件（給了 5 個）/],
    [[w.file('empty.txt', '')], /empty\.txt：檔案是空的/],
    [[w.file('fake.pdf', 'MZ not a pdf')], /fake\.pdf：檔案內容跟副檔名 \.pdf 對不上/],
    [[w.file('bin.txt', Buffer.from([0x41, 0, 0x42]))], /bin\.txt：檔案內容跟副檔名 \.txt 對不上/],
    [[w.file('shot.png', Buffer.from('\x89PNG', 'latin1'))], /shot\.png：這支程式不轉檔，照片只收 webp/],
    [[w.file('run.sh', 'echo')], /run\.sh：這種檔案不能寄/],
    [[w.file('.pdf', realPdf('x'))], /這種檔案不能寄/],
    [[w.file('constructor.constructor', 'x')], /這種檔案不能寄/],
    [[w.file('big.webp', Buffer.concat([realWebp(), Buffer.alloc(5 * 1024 * 1024)]))], /big\.webp：5\.\d MB，超過上限（至多 5 MB）/],
    [[`${w.dir}/沒有.pdf`], /找不到檔案：.*沒有\.pdf/],
    [[ok, w.file('bad.exe', 'MZ')], /bad\.exe：這種檔案不能寄/],
  ]
  for (const [files, why] of cases) {
    const r = await w.run('send.mjs', ...TO, '--body', 'x', ...files.flatMap(f => ['--file', f]))
    assert.equal(r.status, 1, String(why))
    assert.match(r.stderr, why)
  }
  const long = await w.run('send.mjs', ...TO, '--body', 'x'.repeat(19995), '--file', ok)
  assert.equal(long.status, 1)
  assert.match(long.stderr, /超過 20000 字/, '附件那幾行也算進內文上限')
  assert.deepEqual(w.steps(), [])
}))

test('#6357 attach.mjs：下載跟上傳用同一道主機檢查，收得到自己主機上的檔、別的主機拒絕', async () => {
  const id = attachId(1), pdf = realPdf('下載')
  const info = url => [200, { url, name: '報表.pdf', mime: 'application/pdf', bytes: null }]
  await inWorld({ attach_url: (_, n, port) => info(`http://localhost:${port}/f`) }, async w => {
    const r = await w.run('attach.mjs', '--id', id)
    assert.equal(r.status, 4)
    assert.match(r.stderr, /下載網址不在 ASN 的主機上，拒絕下載/)
    assert.deepEqual(w.steps(), ['attach_url'])
  })
  await inWorld({ attach_url: (_, n, port) => info(`http://127.0.0.1:${port}/f?action=blob`), blob: () => [200, pdf] }, async w => {
    const r = await w.run('attach.mjs', '--id', id)
    assert.equal(r.status, 0, r.stderr)
    assert.ok(fs.readFileSync(r.stdout.trim().replace(/^saved /, '')).equals(pdf))
  })
  await inWorld({ attach_url: (_, n, port) => info(`http://127.0.0.1:${port}/f?action=blob`), blob: () => [200, Buffer.from('MZ')] }, async w => {
    const r = await w.run('attach.mjs', '--id', id)
    assert.equal(r.status, 4)
    assert.match(r.stderr, /檔案內容跟型別對不上/)
  })
})

test('#6357 send.mjs --file：寄信那一步後台出錯會重試同一封，附件不重傳、編號與 client_id 不變', () => inWorld({ send: (_, n) => n === 1 ? [502, {}] : [200, { id: '99999999-9999-4999-8999-999999999999' }] }, async w => {
  const r = await w.run('send.mjs', ...TO, '--body', 'x', '--file', w.file('a.txt', 'hi'))
  assert.equal(r.status, 0, r.stderr)
  assert.deepEqual(w.steps(), ['attach_init', 'PUT', 'attach_commit', 'send', 'send'])
  const [a, b] = w.of('send').map(h => h.body)
  assert.ok(a.client_id)
  assert.deepEqual(a, b)
}))

test('#6357 send.mjs --file：開著本機帳本時，附件沒附上也照樣記成已回，信不會再催', () => inWorld({ send: () => [200, { id: '99999999-9999-4999-8999-999999999999', attachments_missing: [attachId(1)] }] }, async w => {
  const mail = '12121212-1212-4212-8212-121212121212'
  fs.mkdirSync(`${w.dir}/ledger/rooms`, { recursive: true })
  fs.writeFileSync(`${w.dir}/ledger-local.mjs`, `import fs from 'node:fs'\nexport const localMails = () => null\nexport const noteReplied = id => { fs.writeFileSync(new URL('./replied.txt', import.meta.url), id) }\n`)
  const r = await w.run('send.mjs', ...TO, '--reply-to', mail, '--body', 'x', '--file', w.file('a.txt', 'hi'))
  assert.equal(r.status, 5, r.stderr)
  assert.match(r.stderr, /a\.txt 沒附上。不要重寄整封信/)
  assert.equal(fs.readFileSync(`${w.dir}/replied.txt`, 'utf8'), mail)
}))
