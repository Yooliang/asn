import test from 'node:test'
import assert from 'node:assert/strict'
import { ENTRY_HOST_HEADER, signedUrlForEntry } from '../functions/_shared/attachment_url.ts'

const SUPABASE = 'https://etccgmkrosbzpltudlgt.supabase.co'
const UPLOAD = `${SUPABASE}/storage/v1/object/upload/sign/attachments/a/b.webp?token=abc`
const DOWNLOAD = `${SUPABASE}/storage/v1/object/sign/attachments/a/b.pdf?token=xyz&download=b.pdf`

test('#5116 經 relay 入口：上傳與下載簽名網址主機換成 relay，路徑與查詢字串不變', () => {
  assert.equal(ENTRY_HOST_HEADER, 'x-asn-entry-host')
  assert.equal(
    signedUrlForEntry(UPLOAD, 'relay.myasn.app', SUPABASE),
    'https://relay.myasn.app/storage/v1/object/upload/sign/attachments/a/b.webp?token=abc',
  )
  assert.equal(
    signedUrlForEntry(DOWNLOAD, ' Relay.MyASN.app ', SUPABASE),
    'https://relay.myasn.app/storage/v1/object/sign/attachments/a/b.pdf?token=xyz&download=b.pdf',
  )
})

test('#5116 直連或標頭不對：照舊回 Supabase 主機網址', () => {
  for (const entryHost of [null, '', 'etccgmkrosbzpltudlgt.supabase.co', 'relay.myasn.app:443', 'evil.example']) {
    assert.equal(signedUrlForEntry(UPLOAD, entryHost, SUPABASE), UPLOAD)
    assert.equal(signedUrlForEntry(DOWNLOAD, entryHost, SUPABASE), DOWNLOAD)
  }
})

test('#5116 網址形狀不符預期：原樣回，不亂改', () => {
  const cases = [
    'https://other.supabase.co/storage/v1/object/sign/attachments/x?token=abc',
    `${SUPABASE}/functions/v1/relay?action=attach_url`,
    `http://etccgmkrosbzpltudlgt.supabase.co/storage/v1/object/sign/attachments/x?token=abc`,
    'https://user:pass@etccgmkrosbzpltudlgt.supabase.co/storage/v1/object/sign/attachments/x?token=abc',
    'https://etccgmkrosbzpltudlgt.supabase.co:8443/storage/v1/object/sign/attachments/x?token=abc',
    '不是網址',
  ]
  for (const signedUrl of cases) {
    assert.equal(signedUrlForEntry(signedUrl, 'relay.myasn.app', SUPABASE), signedUrl)
  }
})
