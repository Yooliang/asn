import { assertEquals } from "jsr:@std/assert@1";
import { type AcctDeps, handleAcctAction } from "./account_switch.ts";

const KEY = "0b8c8c1e-5f0a-4c55-9d0e-7a3f1f2d6c10";
const DONE = { data: { id: "11111111-1111-1111-1111-111111111111", bell_topic: "bell-W" }, error: null };

async function press(client_id: unknown, answers: { data: unknown; error: unknown }[] = []) {
  const keys: unknown[] = [];
  const deps: AcctDeps = {
    rpc: (fn, args) => {
      if (fn !== "asn_relay_acct_switch") return Promise.resolve({ data: null, error: null });
      keys.push(args.p_client_id);
      return Promise.resolve(answers.shift() ?? DONE);
    },
    ring: () => Promise.resolve(),
  };
  const r = await handleAcctAction(deps, { id: "P" }, "acct_switch", { node: "W", vendor: "claude", email: "b@x.test", client_id });
  return [r.status, keys];
}

Deno.test("#8524 換帳號：編號照傳（轉小寫）；沒帶或格式不對就不傳", async () => {
  assertEquals(await press(KEY.toUpperCase()), [200, [KEY]]);
  for (const none of [undefined, null, "x", 5]) assertEquals(await press(none), [200, [undefined]]);
});

Deno.test("#8524 資料庫還沒更新：拿掉編號再叫一次；別的錯不重叫", async () => {
  const log = console.error;
  console.error = () => {};
  try {
    assertEquals(await press(KEY, [{ data: null, error: { code: "PGRST202" } }]), [200, [KEY, undefined]]);
    assertEquals(await press(KEY, [{ data: null, error: { code: "XX000" } }]), [500, [KEY]]);
  } finally {
    console.error = log;
  }
});
