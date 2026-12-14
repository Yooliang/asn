// 安卓發版腳本邏輯：沒有 google-services.json 時的推播警告。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { GOOGLE_SERVICES_REL, pushConfigWarning } from '../../../release/release-android-lib.mjs'

test('沒有 google-services.json 時發版要警告「這次沒有推播」：腳本建置前後各印一次、Gradle 也印一行；有檔就不警告', () => {
  assert.equal(pushConfigWarning(true), null)
  const w = pushConfigWarning(false)
  assert.ok(w.includes(GOOGLE_SERVICES_REL) && w.includes('不含推播'), w)
  const read = f => fs.readFileSync(new URL(f, import.meta.url), 'utf8')
  const src = read('../../../release/release-play.mjs')
  assert.ok(src.includes('makePushWarner(root)'), 'release-play.mjs 要檢查 google-services.json')
  assert.equal(src.split('warnPush()').length - 1, 2, 'release-play.mjs 建置前後各警告一次')
  assert.ok(read('../../../release/release-android-lib.mjs').includes('pushConfigWarning(fs.existsSync(path.join(root, GOOGLE_SERVICES_REL)))'), 'makePushWarner 要檢查 google-services.json')
  const gradle = read('../../src-tauri/gen/android/app/build.gradle.kts')
  const elseBranch = gradle.slice(gradle.indexOf('apply(plugin = "com.google.gms.google-services")'))
  assert.ok(/} else {/.test(elseBranch) && elseBranch.includes('logger.warn(') && elseBranch.includes('不含推播'), 'Gradle 沒有這個檔時印警告')
})
