import { assertEquals } from "jsr:@std/assert@1";
import type { RpcFn } from "./account_me.ts";
import { countOldSend } from "./old_send_count.ts";

const muted = async <T>(f: () => Promise<T>): Promise<[T, string[]]> => {
  const said: string[] = [];
  const [error, warn] = [console.error, console.warn];
  console.error = (...a: unknown[]) => { said.push(a.map(String).join(" ")); };
  console.warn = (...a: unknown[]) => { said.push(a.map(String).join(" ")); };
  try {
    return [await f(), said];
  } finally {
    [console.error, console.warn] = [error, warn];
  }
};

Deno.test("countOldSend：用寄件節點與信的編號記一筆，回走的那條路", async () => {
  const calls: Array<[string, Record<string, unknown>]> = [];
  const ok: RpcFn = (fn, args) => { calls.push([fn, args]); return Promise.resolve({ data: { route: "room" }, error: null }); };
  const [route, said] = await muted(() => countOldSend(ok, "N1", "m1"));
  assertEquals(route, "room");
  assertEquals(calls, [["asn_relay_old_send_count", { p_node: "N1", p_msg_id: "m1" }]]);
  assertEquals(said, []);
});

Deno.test("countOldSend：資料庫出錯、丟例外、回的形狀不對、太慢，都只寫記錄、不丟例外", async () => {
  const cases: RpcFn[] = [
    () => Promise.resolve({ data: null, error: { message: "boom" } }),
    () => Promise.reject(new Error("down")),
    () => Promise.resolve({ data: { error: "not_found" }, error: null }),
    () => new Promise(() => {}),
  ];
  for (const rpc of cases) {
    const [route, said] = await muted(() => countOldSend(rpc, "N1", "m1", 20));
    assertEquals(route, null);
    assertEquals(said.length, 1, said.join("\n"));
    assertEquals(said[0].startsWith("old_send_count"), true, said[0]);
  }
});
