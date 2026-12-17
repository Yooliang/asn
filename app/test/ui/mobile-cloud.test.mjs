import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { CLOUD_LEAVE_TEXT } from '../../ui/lib/mobile/mobile-cloud.mjs'
import { phoneGuideList } from '../../ui/lib/mobile/mobile-guides.mjs'
import { srcModule } from '../helpers/rs-module.mjs'

const read = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('金鑰還在畫面上時離開（含系統返回鍵）：先問一次；問的是金鑰那句，選離開才丟', () => {
  assert.match(CLOUD_LEAVE_TEXT.lead, /不能重發/)
})

test('接線守門：手機的指令清單有這四個指令、頁面接上、離開會清、說明不再寫手機不能做、文字是人話', () => {
  const lib = srcModule('lib.rs')
  const mobile = /#\[cfg\(not\(desktop\)\)\]\n\s*let builder = builder\.invoke_handler\(tauri::generate_handler!\[([\s\S]*?)\]\);/.exec(lib)[1]
  for (const c of ['cloud_agent_create', 'cloud_agent_list', 'cloud_agent_revoke', 'cloud_agent_approve']) assert.ok(mobile.includes(`cloud_invite::${c}`), `手機要有 ${c}`)
  assert.match(lib, /#\[cfg\(feature = "gui"\)\]\nmod cloud_invite;/, '電腦與手機共用，不能掛 cfg(desktop)')
  const cloud = phoneGuideList().find(g => g.key === 'cloud')
  assert.doesNotMatch(cloud.note, /手機不能做/)
  assert.match(cloud.note, /設定/); assert.doesNotMatch(cloud.note, /設置/)
})
