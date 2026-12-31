import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { readDatabase, writeDatabase } from './firebase.mjs';
import { createGithub, STATE } from './github.mjs';
import { decide, describe, parseMode } from './pack-lib.mjs';
import { CAN_ALL } from './pack-rules.mjs';
import { OVERVIEW } from './queries.mjs';
import { localTurn } from './turn.mjs';

const CONFIG_FILE = path.join(STATE, 'pack.json');
const STATE_FILE = path.join(STATE, 'pack-state.json');
const NOTICE_FILE = path.join(STATE, 'pack-notice.log');

const readText = (file) => (existsSync(file) ? readFileSync(file, 'utf8').replace(/^﻿/, '') : null);

function writeWhole(file, text) {
  writeFileSync(`${file}.tmp`, text);
  renameSync(`${file}.tmp`, file);
}

function readState(log) {
  const text = readText(STATE_FILE);
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch (e) {
    log('ERROR', `合併包的狀態讀不出來，改從 GitHub 認回：${e.message}`);
    return null;
  }
}

const read = (place) => readDatabase(`/${place}`);
const write = (place, value) => writeDatabase('set', `/${place}`, value, 30_000);
async function swap(place, fn) {
  const next = fn(await read(place));
  if (next !== undefined) await write(place, next);
}

export const localPack = ({ log }) => ({
  config: { read: () => readText(CONFIG_FILE) },
  store: { load: () => readState(log), save: (state) => writeWhole(STATE_FILE, JSON.stringify(state, null, 1)) },
  notify: async (text) => {
    appendFileSync(NOTICE_FILE, `${new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Taipei' })} ${text.replace(/\s*\n\s*/g, '｜')}\n`);
  },
  turn: localTurn({ read, write, swap, now: () => Date.now(), log }),
  log,
  now: () => Date.now(),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
});

export async function printPlan(readView) {
  const print = (line) => process.stdout.write(`${line}\n`);
  const { mode, error, releaser } = parseMode(readText(CONFIG_FILE));
  print(`開關現在是 ${mode}${error ? `（${error}）` : ''}`);
  const state = readState((level, msg) => print(`${level} ${msg}`));
  const github = createGithub({ log: (level, msg) => print(`${level} ${msg}`) });
  const { repository } = await github.graphql(OVERVIEW);
  const d = decide(await readView(github, repository, state), state, { ...CAN_ALL, releaser });
  print(`主線 ${d.main.sha.slice(0, 9)}：${{ green: '全綠', red: '紅', wait: '還沒全綠' }[d.main.state]}`);
  print(describe(d));
}
