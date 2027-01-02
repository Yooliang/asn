import { assertEquals } from "jsr:@std/assert@1";
import { requestLaunch } from "./launch.ts";
import { requestPartnerOp } from "./partner_ops.ts";

const KEY = "0b8c8c1e-5f0a-4c55-9d0e-7a3f1f2d6c10";
const USER = "99999999-9999-9999-9999-999999999999";
const DONE = { data: { id: "22222222-2222-2222-2222-222222222222", bell_topic: "bell-H" }, error: null };
type Answer = { data: unknown; error: unknown };
const SENDS = [
  (deps: Deps, extra: Record<string, unknown>) => requestLaunch(deps, "P", { node: "H", profile: "claude", name: "甲", cwd: "C:/x", ...extra }, USER),
  (deps: Deps, extra: Record<string, unknown>) => requestPartnerOp(deps, "P", { node: "H", name: "甲", op: "close", ...extra }, USER),
];
type Deps = Parameters<typeof requestLaunch>[0];

function world(answers: Answer[]) {
  const keys: unknown[] = [];
  const deps = {
    rpc: (_fn: string, args: Record<string, unknown>) => {
      keys.push(args.p_client_id);
      return Promise.resolve(answers.shift() ?? DONE);
    },
    ring: () => Promise.resolve(),
  };
  return { deps, keys };
}

Deno.test("#8491 開夥伴、視窗操作：編號照傳（轉小寫）；沒帶或格式不對就不傳", async () => {
  for (const send of SENDS) {
    for (const [given, want] of [[KEY.toUpperCase(), KEY], [undefined, undefined], [null, undefined], ["x", undefined], [5, undefined]]) {
      const w = world([]);
      assertEquals((await send(w.deps, { client_id: given })).status, 200);
      assertEquals(w.keys, [want]);
    }
  }
});

Deno.test("#8491 資料庫還沒更新：拿掉編號再叫一次；別的錯不重叫", async () => {
  const log = console.error;
  console.error = () => {};
  try {
    for (const send of SENDS) {
      const old = world([{ data: null, error: { code: "PGRST202" } }]);
      assertEquals((await send(old.deps, { client_id: KEY })).status, 200);
      assertEquals(old.keys, [KEY, undefined]);
      const bad = world([{ data: null, error: { code: "XX000" } }]);
      assertEquals((await send(bad.deps, { client_id: KEY })).status, 500);
      assertEquals(bad.keys, [KEY]);
    }
  } finally {
    console.error = log;
  }
});
