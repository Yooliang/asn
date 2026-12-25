import { createRequire } from 'node:module'
import path from 'node:path'

export const BUNDLE_DIR = 'lib/web/bundle'

export const bundleScripts = ({ repo, built, entries }) => {
  const { buildSync } = createRequire(path.join(repo, 'app', 'package.json'))('esbuild')
  const { metafile } = buildSync({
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
  })
  return Object.keys(metafile.outputs).sort()
}

export const useBundled = (html, swaps) => swaps.reduce((page, [from, to]) => {
  if (page.split(`src="${from}"`).length !== 2) throw new Error(`頁面找不到唯一一行載入 ${from}，合起來的程式檔接不上`)
  return page.replace(`src="${from}"`, `src="${to}"`)
}, html)
