import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { repoRoot } from '../../../build/lib/root.mjs'

const GRADLE = 'app/src-tauri/gen/android/app/build.gradle.kts'
const read = rel => fs.readFileSync(path.join(repoRoot, rel), 'utf8').replace(/\r\n/g, '\n')

const npmNames = json => Object.keys(JSON.parse(json).dependencies ?? {})
const androidNames = gradle => gradle.split('\n').filter(line => /^\s*implementation\b/.test(line)).map(line => {
  const name = line.match(/^\s*implementation\((?:platform\()?"([^":]+:[^":]+)(?::[^"]*)?"/)?.[1]
  assert.ok(name, `看不懂這一行安卓相依，請讓測試認得它：${line.trim()}`)
  return name
})
const problems = (names, notices) => names.filter(name => !notices.includes(`\`${name}\``)).map(name => `${name} 沒有登記在第三方授權清單（THIRD_PARTY_NOTICES.md）`)

test('#6516 app/package.json 的每個正式相依都登記在第三方授權清單', () => {
  const names = npmNames(read('app/package.json'))
  assert.ok(names.includes('vue'), '要讀得到 app/package.json 的正式相依')
  assert.deepEqual(problems(names, read('THIRD_PARTY_NOTICES.md')), [])
})

test('#6516 安卓版 build.gradle.kts 的每一行 implementation 都登記在第三方授權清單', () => {
  const gradle = read(GRADLE)
  const names = androidNames(gradle)
  assert.equal(names.length, gradle.match(/^\s*implementation\b/gm)?.length)
  assert.ok(names.includes('com.google.firebase:firebase-bom'), '包在 platform() 裡的也要讀得到')
  assert.ok(names.includes('com.google.firebase:firebase-messaging'), '沒寫版本的也要讀得到')
  assert.deepEqual(problems(names, read('THIRD_PARTY_NOTICES.md')), [])
})

test('#6516 還原驗證：真的檔案多一個沒登記的相依就會紅，名字只是別人的開頭也不算登記', () => {
  const notices = read('THIRD_PARTY_NOTICES.md')
  const pkg = JSON.parse(read('app/package.json'))
  pkg.dependencies['@dicebear/bottts-neu'] = '1.0.0'
  assert.deepEqual(problems(npmNames(JSON.stringify(pkg)), notices), ['@dicebear/bottts-neu 沒有登記在第三方授權清單（THIRD_PARTY_NOTICES.md）'])
  const gradle = read(GRADLE).replace('dependencies {\n', 'dependencies {\n    implementation("com.example:fake:1.0")\n')
  assert.deepEqual(problems(androidNames(gradle), notices), ['com.example:fake 沒有登記在第三方授權清單（THIRD_PARTY_NOTICES.md）'])
  const unknown = read(GRADLE).replace('dependencies {\n', 'dependencies {\n    implementation(files("libs/fake.jar"))\n')
  assert.throws(() => androidNames(unknown), /看不懂這一行安卓相依/)
})
