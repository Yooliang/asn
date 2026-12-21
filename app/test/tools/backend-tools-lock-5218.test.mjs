import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { installTools, M2, RELAY, withRepo } from '../helpers/backend-deploy-repo.mjs'
import { SETUP_COMMANDS } from '../../../release/backend_auto.mjs'
import { CLI_ENTRY, FUNCTION_DEPLOY, migrationCommand, PGLITE_VERSION, PROJECT_REF, SCHEMA_CHECK, SUPABASE_CLI, TOOLS_DIR } from '../../../release/backend_deploy.mjs'

const repoRoot = new URL('../../../', import.meta.url)
const read = file => JSON.parse(fs.readFileSync(new URL(`${TOOLS_DIR}/${file}`, repoRoot), 'utf8'))

test('#5218 部署工具寫死版本，鎖檔和清單一致、每個套件都有完整性雜湊', () => {
  const wanted = read('package.json').dependencies
  const { packages } = read('package-lock.json')
  assert.deepEqual(packages[''].dependencies, wanted)
  for (const [name, version] of Object.entries(wanted)) {
    assert.match(version, /^\d+\.\d+\.\d+$/, name)
    assert.equal(packages[`node_modules/${name}`]?.version, version, name)
  }
  for (const [key, entry] of Object.entries(packages).filter(([key]) => key)) {
    assert.match(entry.integrity ?? '', /^sha512-/, key)
    assert.ok(entry.resolved?.startsWith('https://registry.npmjs.org/'), key)
  }
  for (const platform of ['windows-x64', 'linux-x64', 'darwin-arm64']) {
    assert.equal(packages[`node_modules/@supabase/cli-${platform}`]?.version, wanted.supabase, platform)
  }
})

test('#5218 部署指令只用照鎖檔裝好的那一份，不在部署當下另外抓', () => {
  assert.equal(SETUP_COMMANDS[0], `npm ci --prefix ${TOOLS_DIR}`)
  for (const command of [SETUP_COMMANDS[1], FUNCTION_DEPLOY, migrationCommand('x.sql')]) {
    assert.ok(command.startsWith(`${SUPABASE_CLI} `), command)
    assert.doesNotMatch(command, /\bnpx\b|supabase@/, command)
  }
})

test('#5218 工具版本不對：寫部署紀錄之前就停下，並講怎麼裝', () => withRepo(async repo => {
  await repo.baseline()
  repo.commit({ [M2]: 'select 2;' })
  const before = repo.records('db')
  repo.write(`${TOOLS_DIR}/node_modules/supabase/package.json`, JSON.stringify({ version: '2.0.0' }))
  const r = await repo.deploy(['db', M2])
  assert.notEqual(r.code, 0)
  assert.deepEqual(r.commands, [])
  assert.match(r.text, /npm ci --prefix supabase\/tools/)
  assert.deepEqual(repo.records('db'), before)
}))

test('#5218 在沒有鎖檔的舊提交目錄裡跑新版工具：命令列改用工具自己那份', () => withRepo(async repo => {
  await repo.baseline()
  repo.commit({ [RELAY]: 'export const v = 2' })
  const next = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'asn-tool-')))
  try {
    for (const part of ['release', 'ci', 'build/lib', 'app/test/helpers', 'site_console/collector/pack-rule.mjs', `${TOOLS_DIR}/package.json`]) {
      fs.cpSync(new URL(part, repoRoot), path.join(next, part), { recursive: true })
    }
    installTools((file, text) => {
      fs.mkdirSync(path.dirname(path.join(next, file)), { recursive: true })
      fs.writeFileSync(path.join(next, file), text)
    })
    fs.rmSync(path.join(repo.work, TOOLS_DIR), { recursive: true, force: true })
    repo.write('node_modules/@electric-sql/pglite/package.json', JSON.stringify({ version: PGLITE_VERSION }))
    repo.write('supabase/.temp/project-ref', PROJECT_REF)
    const tool = await import(pathToFileURL(path.join(next, 'release', 'backend_deploy.mjs')).href)
    const commands = []
    const text = []
    const code = await tool.main({ argv: ['fn'], cwd: repo.work, run: command => commands.push(command), probe: async () => 401, log: s => text.push(s), warn: s => text.push(s) })
    assert.equal(code, 0, text.join('\n'))
    assert.equal(commands[0], SCHEMA_CHECK)
    assert.ok(commands[1].startsWith(`node "${path.join(next, CLI_ENTRY)}" functions deploy relay`), commands[1])
  } finally {
    fs.rmSync(next, { recursive: true, force: true })
  }
}))
