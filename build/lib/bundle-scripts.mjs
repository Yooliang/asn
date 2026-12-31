import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

export const BUNDLE_DIR = 'lib/web/bundle'

const MODULE_URL = 'import.meta.url'

const keepModuleUrl = out => ({
  name: 'keep-module-url',
  setup(build) {
    build.onLoad({ filter: /\.m?js$/ }, ({ path: file }) => {
      const contents = fs.readFileSync(file, 'utf8')
      if (!contents.includes(MODULE_URL)) return undefined
      const from = path.relative(out, file).split(path.sep).join('/')
      return { contents: contents.replaceAll(MODULE_URL, `new URL(${JSON.stringify(from)}, ${MODULE_URL}).href`), loader: 'js' }
    })
  },
})

export const bundleScripts = async ({ repo, built, entries }) => {
  const { build } = createRequire(path.join(repo, 'app', 'package.json'))('esbuild')
  const { metafile } = await build({
    absWorkingDir: built,
    entryPoints: entries,
    outdir: BUNDLE_DIR,
    external: ['./vendor/*'],
    bundle: true,
    splitting: true,
    format: 'esm',
    target: 'es2022',
    charset: 'utf8',
    minifySyntax: true,
    minifyWhitespace: true,
    metafile: true,
    logLevel: 'silent',
    plugins: [keepModuleUrl(path.join(built, BUNDLE_DIR))],
  })
  return Object.keys(metafile.outputs).sort()
}

export const useBundled = (html, swaps) => swaps.reduce((page, [from, to]) => {
  if (page.split(`src="${from}"`).length !== 2) throw new Error(`頁面找不到唯一一行載入 ${from}，合起來的程式檔接不上`)
  return page.replace(`src="${from}"`, `src="${to}"`)
}, html)
