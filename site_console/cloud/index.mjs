import { randomUUID } from 'node:crypto';
import { initializeApp } from 'firebase-admin/app';
import { getDatabase } from 'firebase-admin/database';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { DATABASE, REGION, TICK_ACCOUNT } from './config.mjs';
import { createDb } from './db.mjs';
import { createSecrets } from './google.mjs';
import { createTick } from './tick.mjs';

initializeApp({ databaseURL: DATABASE });

const now = () => Date.now();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (level, msg) => process.stdout.write(`${JSON.stringify({ severity: level, message: msg })}\n`);
const db = createDb(getDatabase());
const secrets = createSecrets({ fetch });

const SMALL = { region: REGION, memory: '256MiB', cpu: 'gcf_gen1', concurrency: 1, maxInstances: 1 };

const tick = createTick({ id: randomUUID(), db, fetch, readPem: secrets.read, now, sleep, log });
export const consoleCollect = onSchedule({ ...SMALL, schedule: '* * * * *', timeZone: 'Asia/Taipei', timeoutSeconds: 300, retryCount: 0, serviceAccount: TICK_ACCOUNT }, async () => {
  await tick();
});
