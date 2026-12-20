import crypto from 'node:crypto'
import fs from 'node:fs'
import { isMainScript } from '../build/lib/root.mjs'

const dir = new URL('./public/skill/', import.meta.url)

const LAST_OWN_VERSION = 29

export function encodeAsnVersion(asn) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(asn)
  if (!m) throw new Error(`主版號格式不對：${asn}`)
  const [major, minor, patch] = m.slice(1).map(Number)
  if (minor > 999 || patch > 999) throw new Error(`主版號的次版與修版不能超過 999：${asn}`)
  const version = major * 1000000 + minor * 1000 + patch
  if (version <= LAST_OWN_VERSION) throw new Error(`主版號換算後要大於舊的第 ${LAST_OWN_VERSION} 版：${asn}`)
  return version
}

export function skillVersionInfo(text) {
  const lf = text.replace(/\r\n/g, '\n')
  const sha256 = crypto.createHash('sha256').update(lf, 'utf8').digest('hex')
  const raw = /^version:\s*(\S+)\s*$/m.exec(lf)?.[1] ?? ''
  if (/^\d+$/.test(raw) && Number(raw) >= 1) return { version: Number(raw), sha256 }
  if (!/^\d+\.\d+\.\d+$/.test(raw)) throw new Error('技能說明檔頭找不到 version')
  return { version: encodeAsnVersion(raw), asn: raw, sha256 }
}

if (isMainScript(import.meta.url)) {
  const info = skillVersionInfo(fs.readFileSync(new URL('asn-cloud-agent.md', dir), 'utf8'))
  fs.writeFileSync(new URL('version.json', dir), JSON.stringify(info) + '\n')
  console.log(JSON.stringify(info))
}
