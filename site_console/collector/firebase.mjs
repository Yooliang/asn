import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { run, STATE } from './github.mjs';

const PROJECT = 'asnmessenger';
const NPM_ROOT = path.join(process.env.APPDATA ?? '', 'npm', 'node_modules');
const FIREBASE = path.join(NPM_ROOT, 'firebase-tools', 'lib', 'bin', 'firebase.js');

const firebase = (args, timeout) => run(process.execPath, [FIREBASE, ...args, '--project', PROJECT, '--non-interactive'], { timeout });

export async function writeDatabase(how, place, value, timeout = 90_000) {
  const file = path.join(STATE, how === 'update' ? 'outgoing.json' : 'outgoing-set.json');
  writeFileSync(file, JSON.stringify(value));
  await firebase([`database:${how}`, place, file, '--force'], timeout);
}

export async function readDatabase(place) {
  return JSON.parse(await firebase(['database:get', place], 30_000));
}
