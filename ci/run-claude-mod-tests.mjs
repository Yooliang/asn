import fs from 'node:fs'
import { register as registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createHost, registeredTests } from './claude-mod-testing.mjs'

registerHooks('./claude-mod-test-loader.mjs', import.meta.url)

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const hooksDir = path.join(root, 'plugins', 'claude-mod', 'hooks')
const pluginRoot = path.join(root, 'plugins', 'claude-mod')
const files = fs.readdirSync(hooksDir).filter(f => f.endsWith('.test.ts')).sort()
if (files.length === 0) {
  console.error('plugins/claude-mod/hooks 底下沒有 .test.ts 測試檔')
  process.exit(1)
}
const { register } = await import(pathToFileURL(path.join(hooksDir, 'register.ts')).href)
const realNow = Date.now
let passed = 0
const failures = []
for (const file of files) {
  const before = registeredTests.length
  await import(pathToFileURL(path.join(hooksDir, file)).href)
  const cases = registeredTests.slice(before)
  if (cases.length === 0) failures.push(`${file}：沒有登記到任何測試`)
  for (const { name, options, fn } of cases) {
    const { $, on } = createHost(pluginRoot)
    try {
      register(on, options)
      await Promise.race([
        fn($, on),
        new Promise((_, reject) => setTimeout(() => reject(new Error('逾時 30 秒')), 30000)),
      ])
      passed++
      console.log(`通過 ${file}：${name}`)
    } catch (err) {
      failures.push(`${file}：${name}\n${err instanceof Error ? err.stack : String(err)}`)
      console.log(`失敗 ${file}：${name}`)
    } finally {
      Date.now = realNow
    }
  }
}
console.log(`claude-mod 測試：${passed} 通過，${failures.length} 失敗，共 ${passed + failures.length} 個`)
for (const failure of failures) console.error(`\n${failure}`)
process.exit(failures.length === 0 ? 0 : 1)
