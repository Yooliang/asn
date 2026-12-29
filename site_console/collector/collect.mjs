import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { writeDatabase } from './firebase.mjs';
import { createGithub, STATE } from './github.mjs';
import { createMilestone } from './milestone.mjs';
import { localPack } from './pack-local.mjs';
import { createPack } from './pack.mjs';
import { createMeter } from './queries.mjs';
import { createRelease } from './release.mjs';
import { BUSY_MS, changes, createCollector, IDLE_MS, summary, waitAfter } from './round.mjs';

const LOG = path.join(STATE, 'collector.log');
const LOG_MAX = 512 * 1024;
const DB_PATH = '/console';
const DRY = process.argv.includes('--dry');
const PIPE = '\\\\.\\pipe\\asn-console-collector';

mkdirSync(STATE, { recursive: true });

function log(level, msg) {
  const line = `${new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Taipei' })} ${level} ${msg}\n`;
  if (DRY) process.stderr.write(line);
  try {
    if ((statSync(LOG, { throwIfNoEntry: false })?.size ?? 0) > LOG_MAX) renameSync(LOG, `${LOG}.1.log`);
    appendFileSync(LOG, line);
  } catch (e) {
    process.stderr.write(`log 寫不進去：${e.message}\n`);
  }
}


const MERGED_FILE = path.join(STATE, 'merged-prs.json');

function loadMerged() {
  try {
    return existsSync(MERGED_FILE) ? JSON.parse(readFileSync(MERGED_FILE, 'utf8')) : null;
  } catch (e) {
    log('ERROR', `已合併 PR 的存檔讀不出來，從頭讀：${e.message}`);
    return null;
  }
}

const meter = createMeter();
const github = createGithub({ meter, log });
const readMilestone = createMilestone({ graphql: github.graphql, load: loadMerged, save: (merged) => writeFileSync(MERGED_FILE, JSON.stringify(merged)), log });
const packer = createPack({ github, ...localPack({ log }) });
const readRelease = createRelease({ github, log });
const { collect } = createCollector({ github, meter, readMilestone, readRelease, packer, log });

let published = {};

async function publish(data) {
  const { next, changed, body } = changes(data, published);
  await writeDatabase('update', DB_PATH, body);
  published = next;
  return changed;
}


const sleep = (t) => new Promise((r) => setTimeout(r, t));

async function forever() {
  log('INFO', `啟動（pid ${process.pid}）`);
  let fails = 0;
  let nextReport = Date.now() + 3600_000;
  for (;;) {
    const began = Date.now();
    let wait = BUSY_MS;
    try {
      meter.begin();
      const data = await collect(began);
      const changed = await publish(data);
      if (fails) log('INFO', '恢復正常');
      fails = 0;
      await packer.round();
      wait = meter.pace(waitAfter(data));
      log('INFO', summary(data, changed, meter.tell()));
    } catch (e) {
      fails += 1;
      wait = Math.min(BUSY_MS * fails, IDLE_MS);
      log('ERROR', `第 ${fails} 次失敗：${e.message}`);
    }
    if (Date.now() > nextReport) {
      log('INFO', `小時統計：${meter.tell()}`);
      nextReport = Date.now() + 3600_000;
    }
    await sleep(Math.max(5_000, wait - (Date.now() - began)));
  }
}

if (DRY) {
  const data = await collect(Date.now());
  process.stdout.write(JSON.stringify(data, null, 1));
  log('INFO', `試跑完成，${meter.tell()}`);
} else {
  const lock = net.createServer();
  lock.on('error', (e) => {
    if (e.code === 'EADDRINUSE') process.exit(0);
    log('ERROR', `拿不到鎖：${e.message}`);
    process.exit(1);
  });
  lock.listen(PIPE, () => forever());
  process.on('uncaughtException', (e) => {
    log('ERROR', `未預期的錯，結束等排程重起：${e.stack}`);
    process.exit(1);
  });
}
