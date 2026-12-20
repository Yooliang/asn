import fs from 'node:fs'
import path from 'node:path'
import { repoRoot, isMainScript } from '../../build/lib/root.mjs'
import { skillVersionInfo } from '../../site_official/make-skill-version.mjs'

export const SRC = path.join(repoRoot, 'plugins', 'cloud-agent')
export const TEMPLATE = path.join(SRC, 'doc', 'asn-cloud-agent.tpl.md')
export const OUT_DIR = path.join(repoRoot, 'site_official', 'public', 'skill')
const PLACEHOLDER = /^\{\{檔:([\w./-]+)\}\}$/

export function renderDoc(srcDir = SRC) {
  const template = fs.readFileSync(path.join(srcDir, 'doc', 'asn-cloud-agent.tpl.md'), 'utf8').replace(/\r\n/g, '\n')
  const used = []
  const md = template.split('\n').map(line => {
    const m = PLACEHOLDER.exec(line)
    if (!m) return line
    used.push(m[1])
    return fs.readFileSync(path.join(srcDir, m[1]), 'utf8').replace(/\r\n/g, '\n').replace(/\n$/, '')
  }).join('\n')
  return { md, used }
}

export function buildAll(srcDir = SRC) {
  const { md, used } = renderDoc(srcDir)
  const info = skillVersionInfo(md)
  return { md, used, versionJson: JSON.stringify(info) + '\n' }
}

if (isMainScript(import.meta.url)) {
  const { md, versionJson } = buildAll()
  fs.writeFileSync(path.join(OUT_DIR, 'asn-cloud-agent.md'), md)
  fs.writeFileSync(path.join(OUT_DIR, 'version.json'), versionJson)
  console.log(versionJson.trim())
}
