import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPeople } from './people.mjs';
import { createMeter } from './queries.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const STATE = path.join(ROOT, 'state');

const ENV = { ...process.env, NO_UPDATE_NOTIFIER: '1', GH_NO_UPDATE_NOTIFIER: '1', GH_PROMPT_DISABLED: '1', CI: '1' };

export function run(file, args, { input, timeout = 60_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(file, args, { windowsHide: true, timeout, maxBuffer: 32 * 1024 * 1024, env: ENV, cwd: ROOT }, (err, stdout, stderr) =>
      err ? reject(new Error(`${path.basename(file)} ${args.slice(0, 2).join(' ')}：${(stderr || err.message).trim().slice(0, 300)}`)) : resolve(stdout),
    );
    child.stdin.on('error', () => {}); 
    child.stdin.end(input ?? '');
  });
}

export function createGithub({ exec = run, meter = createMeter(), log } = {}) {
  async function api(args, options) {
    meter.count();
    return exec('gh', ['api', ...args], options);
  }

  const graphql = async (query, variables = {}) => {
    const out = JSON.parse(await api(['graphql', '--input', '-'], { input: JSON.stringify({ query, variables }) }));
    if (out.errors) throw new Error(`GitHub 回報：${out.errors[0].message}`);
    return out.data;
  };

  async function rest(method, route, body) {
    const args = ['-i', '-X', method, route, ...(body ? ['--input', '-'] : [])];
    try {
      const out = await api(args, { input: body && JSON.stringify(body) });
      const cut = out.search(/\r?\n\r?\n/);
      const status = Number(out.match(/^HTTP\/\S+ (\d{3})/)?.[1]);
      const text = cut < 0 ? '' : out.slice(cut).trim();
      return { status, data: text ? JSON.parse(text) : null };
    } catch (e) {
      const status = Number(e.message.match(/\(HTTP (\d{3})\)/)?.[1]);
      if (!status) throw e;
      return { status, data: null, message: e.message };
    }
  }

  return { graphql, rest, vouch: createPeople({ rest, graphql, now: () => Date.now(), spare: meter.spare, log }), callsLastHour: meter.lastHour };
}
