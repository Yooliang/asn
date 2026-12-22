import fs from 'node:fs'
import path from 'node:path'
import { VERSION_TOKEN } from './screens.mjs'

export const RELEASES_SHOWN = 20

export const readRealRelease = ({ staging, parseChangelog }) => {
  const version = JSON.parse(fs.readFileSync(path.join(staging, 'app', 'package.json'), 'utf8')).version
  const releases = parseChangelog(fs.readFileSync(path.join(staging, 'app', 'CHANGELOG.md'), 'utf8')).slice(0, RELEASES_SHOWN)
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`app/package.json 的版本號格式不對：${version}`)
  if (!releases.length) throw new Error('app/CHANGELOG.md 讀不到任何一段更新記錄')
  return { version, releases }
}

export const withRealRelease = (table, { version, releases }) => JSON.parse(JSON.stringify({
  ...table,
  startup_info: { ...table.startup_info, version },
  site_releases: releases,
}).replaceAll(VERSION_TOKEN, version))
