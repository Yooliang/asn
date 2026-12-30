import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8').replace(/\r\n/g, '\n')
test('#6469 本人驗證框名字片段：清理、32 字截斷與指紋順序鎖住，名字片段改寫不了框上的句', () => {
  const an = read('src-tauri', 'src', 'android/android.rs')
  const consent = read('src-tauri', 'src', 'device/consent.rs')
  const deviceId = read('src-tauri', 'src', 'device/device_id.rs')
  assert.ok(consent.includes('const NAME_SHOW_MAX: usize = 32;'), '框上名字最多 32 字')
  const describe = consent.slice(consent.indexOf('pub fn describe('), consent.indexOf('/// 可以收掉的舊檔'))
  assert.ok(describe.includes('crate::text_clip::clip_utf16(&crate::device_id::clean_owner_name(local_name), NAME_SHOW_MAX)'), '名字先清理再截到 32 字才進框')
  assert.ok(describe.indexOf('clean_owner_name(') < describe.indexOf('let tail'), '先處理名字、後接指紋')
  for (const line of [
    'Action::Confirm => format!("記住{name}{tail}")',
    'Action::Forget => format!("忘記{name}{tail}")',
    'Action::Input => format!("在{name}打字{tail}")',
    'Action::Screen => format!("開啟{name}的終端{tail}")',
    'Action::Restore => format!("重新記住{name}{tail}")',
  ]) {
    assert.ok(describe.includes(line), `指紋接在名字之後：${line}`)
  }
  assert.ok(describe.includes('fp_grouped.chars().filter(|c| !c.is_control()).take(9)'), '指紋只取前兩組、去掉控制字元')
  assert.ok(consent.includes('crate::device_id::owner_given_name(peer)'), '框上名字經 owner_given_name 過濾')
  const clean = deviceId.slice(deviceId.indexOf('pub fn clean_owner_name('), deviceId.indexOf('/// 答錯一次之後鎖多久'))
  assert.ok(clean.includes('c.is_control()'), '清理去掉控制字元（含換行）')
  for (const range of ["'\\u{200b}'..='\\u{200f}'", "'\\u{202a}'..='\\u{202e}'", "'\\u{2066}'..='\\u{2069}'", "'\\u{2028}'", "'\\u{2029}'", "'\\u{feff}'"]) assert.ok(clean.includes(range), `清理要擋 ${range}`)
  assert.ok(clean.includes("if bad(c) { ' ' }"), '擋下的字元換成空白，不黏成假字')
  assert.ok(clean.includes('.trim().chars().take(OWNER_NAME_MAX)'), '清理後名字長度有上限')
  assert.ok(deviceId.includes('pub const OWNER_NAME_MAX: usize = 40;'), '設備名最多 40 字')
  assert.ok(deviceId.includes('if display_name_ok(&peer.name)'), '像指紋的名字不顯示')
  assert.ok(deviceId.includes('name.contains("指紋")'), '含「指紋」的名字不顯示')
  assert.ok(deviceId.includes('p.name = clean_owner_name(name)'), '改名存進來時就先清理')
  const rename = an.slice(an.indexOf('pub async fn android_known_rename('))
  assert.ok(rename.includes('crate::consent::label_ok(window.label())'), '改名只收本人驗證過的視窗')
  assert.ok(rename.includes('rename_peer(&app.data_dir, &node, n)'), '改名結果存回本機經 rename_peer 清理')
})
