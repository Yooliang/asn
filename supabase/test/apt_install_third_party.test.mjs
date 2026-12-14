import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const SCRIPT = new URL('../../ci/apt-install.sh', import.meta.url)
const scriptPath = path.resolve(decodeURIComponent(SCRIPT.pathname.replace(/^\/([A-Za-z]:)/, '$1')))
const hasBash = process.platform !== 'win32' && spawnSync('bash', ['-c', 'echo ok'], { encoding: 'utf8' }).stdout?.trim() === 'ok'

test('#3571 來源清單有一定失敗的第三方庫時，安裝仍成功且只停用第三方來源', { skip: !hasBash && '這台沒有 bash' }, () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'apt-install-3571-'))
  try {
    const sourcesDir = path.join(tmp, 'sources.list.d')
    const binDir = path.join(tmp, 'bin')
    fs.mkdirSync(sourcesDir)
    fs.mkdirSync(binDir)
    const ubuntuSources = 'Types: deb\nURIs: http://azure.archive.ubuntu.com/ubuntu/\nSuites: noble\nComponents: main universe\n'
    fs.writeFileSync(path.join(sourcesDir, 'ubuntu.sources'), ubuntuSources)
    fs.writeFileSync(path.join(sourcesDir, 'ubuntu-mirror.list'), 'deb http://archive.ubuntu.com/ubuntu noble main\n')
    fs.writeFileSync(path.join(sourcesDir, 'microsoft-prod.list'), 'deb https://packages.microsoft.com/ubuntu/24.04/prod noble main\n')
    fs.writeFileSync(path.join(sourcesDir, 'azure-cli.sources'), 'Types: deb\nURIs: https://packages.microsoft.com/repos/azure-cli/\nSuites: noble\nComponents: main\n')
    const sourcesList = path.join(tmp, 'sources.list')
    fs.writeFileSync(sourcesList, 'deb http://archive.ubuntu.com/ubuntu noble main\ndeb https://packages.microsoft.com/ubuntu/24.04/prod noble main\n')
    const stub = (name, body) => {
      const file = path.join(binDir, name)
      fs.writeFileSync(file, `#!/usr/bin/env bash\n${body}\n`)
      fs.chmodSync(file, 0o755)
    }
    stub('sudo', 'exec "$@"')
    stub('dpkg', 'exit 0')
    stub('curl', [
      'for a in "$@"; do url=$a; done',
      'case "$url" in',
      '  *azure*) echo 0.10 ;;',
      '  *) echo 0.30 ;;',
      'esac',
    ].join('\n'))
    stub('apt-get', [
      'for a in "$@"; do',
      '  if [ "$a" = update ]; then',
      '    if grep -qs microsoft "$APT_SOURCES_DIR"/*.list "$APT_SOURCES_DIR"/*.sources 2>/dev/null; then echo "403 Forbidden" >&2; exit 100; fi',
      '    if grep -qs "^deb.*microsoft" "$APT_SOURCES_LIST"; then echo "403 Forbidden" >&2; exit 100; fi',
      '    exit 0',
      '  fi',
      '  if [ "$a" = install ]; then exit 0; fi',
      'done',
      'exit 0',
    ].join('\n'))
    const env = { ...process.env, PATH: `${binDir}:${process.env.PATH}`, APT_SOURCES_DIR: sourcesDir, APT_SOURCES_LIST: sourcesList }
    delete env.APT_DEB_CACHE
    delete env.APT_LISTS_CACHE
    const r = spawnSync('bash', [scriptPath, '--no-install-recommends', 'fonts-noto-cjk'], { encoding: 'utf8', env })
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`)
    assert.equal(fs.existsSync(path.join(sourcesDir, 'microsoft-prod.list')), false)
    assert.equal(fs.existsSync(path.join(sourcesDir, 'microsoft-prod.list.disabled')), true)
    assert.equal(fs.existsSync(path.join(sourcesDir, 'azure-cli.sources')), false)
    assert.equal(fs.existsSync(path.join(sourcesDir, 'azure-cli.sources.disabled')), true)
    assert.equal(fs.readFileSync(path.join(sourcesDir, 'ubuntu.sources'), 'utf8'), ubuntuSources)
    assert.equal(fs.existsSync(path.join(sourcesDir, 'ubuntu-mirror.list')), true)
    const list = fs.readFileSync(sourcesList, 'utf8')
    assert.match(list, /^deb http:\/\/archive\.ubuntu\.com\/ubuntu noble main$/m)
    assert.match(list, /^# deb https:\/\/packages\.microsoft\.com\//m)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})
