import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { writeFileDeep } from '../build/lib/file-out.mjs'
import { collectUiTemplates, loadVueTools, templatesScript, uncollectedLiterals, assertAllCollected } from '../build/lib/precompile-templates.mjs'
import { isMainScript, repoRoot } from '../build/lib/root.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
export const PREVIEW_OUT = path.join(here, 'public', 'explore-preview')
export const PREVIEW_FILES = Object.freeze(['preview-page.mjs', 'preview-main.mjs'])
const INTO = 'lib/preview'
const LIST_PAGE = 'pages/list/list.html'
const IMPORTS = /(?:\bfrom\s*|\bimport\s*\(?\s*)(['"])(\.{1,2}\/[^'"]+)\1/g
const URLS = /url\(\s*(['"]?)([^'")]+)\1\s*\)/g
const LINKS = /<link\b[^>]*\brel="stylesheet"[^>]*>/g

const next = (file, text) => {
  const found = file.endsWith('.css') ? [...text.matchAll(URLS)].map(m => m[2]).filter(u => !/^(data:|#|https?:)/.test(u)) : /\.m?js$/.test(file) ? [...text.matchAll(IMPORTS)].map(m => m[2]) : []
  return found.map(rel => path.posix.join(path.posix.dirname(file), rel.replace(/[?#].*$/, '')))
}

export function gather(read, first) {
  const got = new Map(), wait = [...first]
  while (wait.length) {
    const file = wait.pop()
    if (got.has(file)) continue
    const data = read(file)
    got.set(file, data)
    wait.push(...next(file, data.toString('utf8')))
  }
  return got
}

export function previewHtml(list) {
  const links = list.match(LINKS) ?? []
  if (!links.some(l => l.includes('parts/explore.css')) || !links.every(l => l.includes('href="../../'))) throw new Error('list.html 的樣式清單讀不出來，預覽接不上')
  return { links: links.map(l => l.replace('href="../../', 'href="ui/')), files: links.map(l => /href="\.\.\/\.\.\/([^"]+)"/.exec(l)[1]) }
}

const page = links => `<!doctype html>
<html lang="zh-Hant" data-skin="aero">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>探索預覽</title>
${links.join('\n')}
</head>
<body>
<div id="app" class="win"></div>
<script src="ui/vendor/vue.js"></script>
<script src="ui/templates.js"></script>
<script type="module" src="ui/${INTO}/preview-main.mjs"></script>
</body>
</html>
`

export function buildPreview({ repo = repoRoot, out = PREVIEW_OUT } = {}) {
  const ui = path.join(repo, 'app', 'ui'), own = path.join(repo, 'site_console', 'preview')
  const { links, files } = previewHtml(fs.readFileSync(path.join(ui, LIST_PAGE), 'utf8'))
  const read = file => fs.readFileSync(file.startsWith(`${INTO}/`) ? path.join(own, path.basename(file)) : path.join(ui, file))
  const got = gather(read, [...files, ...PREVIEW_FILES.map(f => `${INTO}/${f}`)])
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-preview-'))
  try {
    for (const [file, data] of got) writeFileDeep(path.join(tmp, 'ui', file), data)
    const { compiler, runtimeFile } = loadVueTools(repo)
    const { templates, failed } = collectUiTemplates({ ui: path.join(tmp, 'ui'), repo })
    assertAllCollected({ missing: uncollectedLiterals({ ui: path.join(tmp, 'ui'), templates }), failed })
    writeFileDeep(path.join(tmp, 'ui', 'templates.js'), templatesScript({ compiler, templates }))
    writeFileDeep(path.join(tmp, 'ui', 'vendor', 'vue.js'), fs.readFileSync(runtimeFile))
    writeFileDeep(path.join(tmp, 'index.html'), page(links))
    fs.rmSync(out, { recursive: true, force: true })
    fs.cpSync(tmp, out, { recursive: true })
    return { files: got.size, templates: templates.length }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

if (isMainScript(import.meta.url)) {
  const { files, templates } = buildPreview()
  console.log(`建好了：${PREVIEW_OUT}（從 App 帶來 ${files} 個檔，預先編譯樣板 ${templates} 份）`)
}
