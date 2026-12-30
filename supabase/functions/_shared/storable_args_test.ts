import { assertEquals } from "jsr:@std/assert@1";
import { storableArgs, withStorableArgs } from "./storable_args.ts";

const HALF = "\ud83d";

Deno.test("空字元與半個字換成「�」，不是拿掉：拿掉會讓「系\\u0000統」變成另一個名字，繞過前面的檢查", () => {
  assertEquals(storableArgs("系\u0000統"), "系\ufffd統");
  assertEquals(storableArgs(`前${HALF}後`), "前\ufffd後");
});

Deno.test("清單、物件裡面與欄位名一起換，其他值原樣", () => {
  const at = new Date(0);
  assertEquals<unknown>(storableArgs({ p_agents: [{ name: "a\u0000", n: 1, ok: true, none: null }], [`k${HALF}`]: [["\u0000"]], at }), {
    p_agents: [{ name: "a\ufffd", n: 1, ok: true, none: null }], "k\ufffd": [["\ufffd"]], at,
  });
});

Deno.test("平常的字一個都不動：中文、完整的表情、換行、定位、其他控制字", () => {
  const text = "嗨 😀👨‍👩‍👧 é\n\t\u0001\u001b[31m\u200b";
  assertEquals(storableArgs({ p_body: text }), { p_body: text });
  assertEquals(storableArgs(undefined), undefined);
});

Deno.test("包過的連線：送進資料庫的參數都換過，回應原樣、呼叫的還是同一個連線", async () => {
  const calls: unknown[] = [];
  const c = { url: "https://x.test", rpc(fn: string, args?: Record<string, unknown>) { calls.push([this.url, fn, args]); return Promise.resolve({ data: "a\u0000", error: null }); } };
  assertEquals(await withStorableArgs(c).rpc("asn_relay_send", { p_body: "a\u0000" }), { data: "a\u0000", error: null });
  assertEquals(calls, [["https://x.test", "asn_relay_send", { p_body: "a\ufffd" }]]);
});
