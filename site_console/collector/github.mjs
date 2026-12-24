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
  async function api(kind, args, options) {
    meter.count(kind);
    const out = await exec('gh', ['api', '-i', ...args], options);
    const cut = out.search(/\r?\n\r?\n/);
    const [top, ...lines] = (cut < 0 ? out : out.slice(0, cut)).split(/\r?\n/);
    const status = Number(top.match(/^HTTP\/\S+ (\d{3})/)?.[1]);
    const headers = new Map(lines.map((l) => [l.slice(0, l.indexOf(':')).toLowerCase(), l.slice(l.indexOf(':') + 1).trim()]));
    meter.note(status, (name) => headers.get(name));
    const text = cut < 0 ? '' : out.slice(cut).trim();
    return { status, data: text ? JSON.parse(text) : null };
  }

  const graphql = async (query, variables = {}) => {
    const { data } = await api('graphql', ['graphql', '--input', '-'], { input: JSON.stringify({ query, variables }) });
    if (data.errors) throw new Error(`GitHub 回報：${data.errors[0].message}`);
    return data.data;
  };

  async function rest(method, route, body) {
    const args = ['-X', method, route, ...(body ? ['--input', '-'] : [])];
    try {
      return await api('core', args, { input: body && JSON.stringify(body) });
    } catch (e) {
      const status = Number(e.message.match(/\(HTTP (\d{3})\)/)?.[1]);
      if (!status) throw e;
      return { status, data: null, message: e.message };
    }
  }

  return { graphql, rest, vouch: createPeople({ rest, graphql, now: () => Date.now(), spare: meter.spare, log }) };
}
