import crypto from 'node:crypto'
import fs from 'node:fs'
import { isMainScript } from '../build/lib/root.mjs'

const dir = new URL('./public/skill/', import.meta.url)

export function skillVersionInfo(text) {
  const lf = text.replace(/\r\n/g, '\n')
  const version = Number(/^version:\s*(\d+)\s*$/m.exec(lf)?.[1])
  if (!Number.isInteger(version) || version < 1) throw new Error('技能說明檔頭找不到 version')
  return { version, sha256: crypto.createHash('sha256').update(lf, 'utf8').digest('hex') }
}

if (isMainScript(import.meta.url)) {
  const info = skillVersionInfo(fs.readFileSync(new URL('asn-cloud-agent.md', dir), 'utf8'))
  fs.writeFileSync(new URL('version.json', dir), JSON.stringify(info) + '\n')
  console.log(JSON.stringify(info))
}
