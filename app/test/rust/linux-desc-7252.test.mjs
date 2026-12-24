import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const read = p => fs.readFileSync(new URL(`../../src-tauri/${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const BUNDLER_TEMPLATE = `[Desktop Entry]
Categories={{categories}}
{{#if comment}}
Comment={{comment}}
{{/if}}
Exec={{exec}}{{exec_arg}}
StartupWMClass={{exec}}
Icon={{icon}}
Name={{name}}
Terminal=false
Type=Application
{{#if mime_type}}
MimeType={{mime_type}}
{{/if}}
`

test('#7252 Linux 套件的說明是英文；選單提示中文系統看到中文，其餘各行跟打包程式原本的一樣', () => {
  const { shortDescription, linux } = JSON.parse(read('tauri.linux.conf.json')).bundle
  const table = lang => JSON.parse(fs.readFileSync(new URL(`../../../shared/i18n/${lang}.json`, import.meta.url), 'utf8'))['tray.app']
  assert.equal(shortDescription, table('en'))
  const lines = read(linux.deb.desktopTemplate).split('\n')
  assert.equal(lines.find(l => l.startsWith('Comment[zh]=')), `Comment[zh]=${table('zh-Hant')}`)
  assert.equal(lines.filter(l => !l.startsWith('Comment[')).join('\n'), BUNDLER_TEMPLATE)
})

test('#7252 只有 Linux 用這份說明：共用與 Windows 的打包設定不寫，安裝檔的說明欄不變', () => {
  for (const f of ['tauri.conf.json', 'tauri.windows.conf.json']) assert.ok(!('shortDescription' in JSON.parse(read(f)).bundle), f)
})
