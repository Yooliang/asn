import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { repoRoot, isMainScript } from '../../build/lib/root.mjs'
import { skillVersionInfo } from '../../site_official/make-skill-version.mjs'

export const SRC = path.join(repoRoot, 'plugins', 'cloud-agent')
export const TEMPLATE = path.join(SRC, 'doc', 'asn-cloud-agent.tpl.md')
export const OUT_DIR = path.join(repoRoot, 'site_official', 'public', 'skill')
export const EDGE_VERSION = path.join(repoRoot, 'supabase', 'functions', '_shared', 'cloud_agent_version.ts')
export const LINK_FILES = ['link/link-core.mjs', 'link/link-line.mjs']
export const SHARED_FILES = {
  ...Object.fromEntries([...LINK_FILES, 'link/inbox-ledger.mjs', 'link/room-cursor.mjs'].map(name => [name, `app/ui/lib/${name}`])),
  ...Object.fromEntries(['ledger_rules.py', 'ledger_files.py', 'ledger_mail.py'].map(name => [`muse/${name}`, `plugins/muse/${name}`])),
}
const PLACEHOLDER = /^\{\{檔:([\w./-]+)\}\}$/
const TEMPLATE_VERSION = {
  recv: /const ASN_VERSION = '(\d+\.\d+\.\d+)'/,
  poll: /ASN_VERSION = "(\d+\.\d+\.\d+)"/,
  muse: /ASN_VERSION = "(\d+\.\d+\.\d+)"/,
}
const tuple = v => v.split('.').map(Number)

export const templateVersion = recvText => TEMPLATE_VERSION.recv.exec(recvText)?.[1] ?? null

export const asnVersion = (srcDir = SRC) => templateVersion(fs.readFileSync(path.join(srcDir, 'node', 'recv.mjs'), 'utf8'))

export function versionProblems({ recv, poll, muse }, packageVersion) {
  const found = { recv: TEMPLATE_VERSION.recv.exec(recv)?.[1], poll: TEMPLATE_VERSION.poll.exec(poll)?.[1], muse: TEMPLATE_VERSION.muse.exec(muse)?.[1] }
  const missing = Object.keys(found).filter(k => !found[k])
  if (missing.length) return [`讀不到範本裡的主版號：${missing.join('、')}`]
  if (new Set(Object.values(found)).size !== 1) return [`三處範本的主版號要一致：${Object.values(found).join('／')}`]
  const a = tuple(found.recv), b = tuple(packageVersion)
  const ahead = a.some((n, i) => (a.slice(0, i).every((m, j) => m === b[j]) && n > b[i]))
  return ahead ? [`範本寫的主版號 ${found.recv} 比目前主版號 ${packageVersion} 新`] : []
}

const sourcePath = (srcDir, name) => (SHARED_FILES[name] ? path.join(repoRoot, SHARED_FILES[name]) : path.join(srcDir, name))
export const sourceText = (name, srcDir = SRC) => fs.readFileSync(sourcePath(srcDir, name), 'utf8').replace(/\r\n/g, '\n')

export function linkMark(texts = LINK_FILES.map(f => sourceText(f))) {
  const protocol = /^export const LINK_VERSION = (\d+)$/m.exec(texts[0])?.[1]
  if (!protocol) throw new Error(`${LINK_FILES[0]} 讀不到 LINK_VERSION`)
  return `協定版本 ${protocol}、內容指紋 ${crypto.createHash('sha256').update(texts.join('\n')).digest('hex').slice(0, 12)}`
}

export const VENDOR_DOCS = { 'Claude Duet': 'claude-duet.md' }
export const vendorText = (file, srcDir = SRC) => fs.readFileSync(path.join(srcDir, 'doc', file), 'utf8').replace(/\r\n/g, '\n')
const vendorMark = text => crypto.createHash('sha256').update(text).digest('hex').slice(0, 12)

export function renderDoc(srcDir = SRC, asn = asnVersion(srcDir)) {
  const template = fs.readFileSync(path.join(srcDir, 'doc', 'asn-cloud-agent.tpl.md'), 'utf8').replace(/\r\n/g, '\n')
  const used = []
  const md = template.split('\n').map(line => {
    const m = PLACEHOLDER.exec(line)
    if (!m) return line
    used.push(m[1])
    return sourceText(m[1], srcDir).replace(/\n$/, '')
  }).join('\n').replaceAll('{{主版號}}', asn).replaceAll('{{連線層標記}}', linkMark())
  return { md: Object.entries(VENDOR_DOCS).reduce((out, [name, file]) => out.replaceAll(`{{${name} 說明指紋}}`, vendorMark(vendorText(file, srcDir))), md), used }
}

export function buildAll(srcDir = SRC, asn = asnVersion(srcDir)) {
  const { md, used } = renderDoc(srcDir, asn)
  const info = skillVersionInfo(md)
  return { md, used, versionJson: JSON.stringify(info) + '\n', edgeVersion: `export const CLOUD_AGENT_VERSION = "${asn}";\n` }
}

if (isMainScript(import.meta.url)) {
  const { md, versionJson, edgeVersion } = buildAll()
  fs.writeFileSync(path.join(OUT_DIR, 'asn-cloud-agent.md'), md)
  fs.writeFileSync(path.join(OUT_DIR, 'version.json'), versionJson)
  fs.writeFileSync(EDGE_VERSION, edgeVersion)
  console.log(versionJson.trim())
  for (const file of Object.values(VENDOR_DOCS)) fs.writeFileSync(path.join(OUT_DIR, file), vendorText(file))
}
