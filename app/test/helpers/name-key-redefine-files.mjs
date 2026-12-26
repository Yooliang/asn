import fs from 'node:fs'
import path from 'node:path'
import { gitAt } from './pr-base.mjs'
import { readAt } from './name-key-base.mjs'

export const MAIN = 'redefine.json'
export const FOLDER = 'redefine'

export const shardName = file => `${String(file).replace(/^supabase\//, '').replaceAll('/', '.')}.json`

function shardErrors({ name, entries }) {
  if (!Array.isArray(entries) || !entries.length) return [`${FOLDER}/${name}：內容要是一個陣列，至少一條`]
  return entries.filter(e => shardName(e?.file ?? '') !== name)
    .map(e => `${FOLDER}/${name}：裡面登記的是 ${e?.file ?? '（沒寫 file）'}，檔名要是 ${shardName(e?.file ?? '')}`)
}

export const joinRedefine = (main, shards) => ({
  entries: [...main, ...shards.flatMap(s => (Array.isArray(s.entries) ? s.entries : []))],
  errors: shards.flatMap(shardErrors),
})

export function readRedefine(dir) {
  const folder = path.join(dir, FOLDER)
  const json = f => JSON.parse(fs.readFileSync(f, 'utf8'))
  const names = fs.existsSync(folder) ? fs.readdirSync(folder).sort() : []
  return joinRedefine(json(path.join(dir, MAIN)).entries, names.map(name => ({ name, entries: json(path.join(folder, name)) })))
}

export function redefineAt(repo, ref, dirGit) {
  const listed = gitAt(repo, ['ls-tree', '-r', '-z', '--name-only', '--full-tree', ref, '--', `${dirGit}/${MAIN}`, `${dirGit}/${FOLDER}/`]).split('\0').filter(Boolean)
  const files = readAt(repo, ref, listed).map(f => ({ name: path.posix.basename(f.file), main: f.file === `${dirGit}/${MAIN}`, json: JSON.parse(f.text) }))
  return joinRedefine(files.find(f => f.main)?.json.entries ?? [], files.filter(f => !f.main).map(({ name, json }) => ({ name, entries: json })))
}
