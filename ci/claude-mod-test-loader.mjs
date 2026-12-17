import fs from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'

const shimUrl = new URL('./claude-mod-testing.mjs', import.meta.url).href

export async function resolve(specifier, context, nextResolve) {
  if (specifier === 'claude-code/testing' || specifier === 'claude-code') {
    return { url: shimUrl, shortCircuit: true }
  }
  if ((specifier.startsWith('./') || specifier.startsWith('../')) && !/\.[a-z]+$/.test(specifier) && context.parentURL) {
    const candidate = new URL(`${specifier}.ts`, context.parentURL)
    if (fs.existsSync(fileURLToPath(candidate))) {
      return { url: candidate.href, shortCircuit: true }
    }
    const mjs = new URL(`${specifier}.mjs`, context.parentURL)
    if (fs.existsSync(fileURLToPath(mjs))) {
      return { url: pathToFileURL(fileURLToPath(mjs)).href, shortCircuit: true }
    }
  }
  return nextResolve(specifier, context)
}
