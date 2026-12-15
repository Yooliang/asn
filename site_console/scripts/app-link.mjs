import { mkdirSync } from 'node:fs';
import { AT } from '../cloud/config.mjs';
import { newLink } from '../cloud/setup.mjs';
import { writeDatabase } from '../collector/firebase.mjs';
import { STATE } from '../collector/github.mjs';

mkdirSync(STATE, { recursive: true });
const { url, record } = newLink(Date.now());
await writeDatabase('set', `/${AT.setup}`, record);
process.stdout.write(`${url}\n`);
