import { assert, assertEquals } from "jsr:@std/assert@1";
import { expectsReplyArgs } from "./expects_reply.ts";

Deno.test("expects_reply：true／false 帶給資料庫函式；沒給或 null 就不帶（舊寄件工具照舊，信的欄位是 null）", () => {
  assertEquals(expectsReplyArgs(true), { p_expects_reply: true });
  assertEquals(expectsReplyArgs(false), { p_expects_reply: false });
  assertEquals(expectsReplyArgs(undefined), {});
  assertEquals(expectsReplyArgs(null), {});
});

Deno.test("expects_reply：型別不對（字串、數字、物件、陣列）一律 null＝呼叫端回 400，不當成 true／false 亂猜", () => {
  for (const v of ["true", "false", "yes", "", 0, 1, {}, [], [true]]) assertEquals(expectsReplyArgs(v), null, String(v));
});

// relay/index.ts 是 Deno.serve 的入口、沒辦法直接 import 來測，這裡只守「寄信動作真的用了這個共用檢查」
Deno.test("relay 的 send 動作：用 expectsReplyArgs 檢查、型別不對回 400 bad_expects_reply、帶進寄信呼叫", async () => {
  const src = await Deno.readTextFile(new URL("../relay/index.ts", import.meta.url));
  const send = src.slice(src.indexOf('action === "send"'), src.indexOf("// 遠端開視窗"));
  const at = (s: string) => send.indexOf(s);
  const check = at("expectsReplyArgs(b.expects_reply)");
  const reject = at('json(400, { error: "bad_expects_reply" })');
  assert(check > 0);
  assert(reject > check);
  const call = at("sendWithClientId(");
  assert(call > reject, "型別檢查要在寄信之前");
  const args = send.slice(call, send.indexOf("\n    });", call));
  assert(args.includes("...er,"), "檢查結果要帶進寄信呼叫的參數");
  for (const db of ["findSentByClientId(", "prepareAttachments("]) assert(at(db) > reject, `型別檢查要在呼叫資料庫之前：${db}`);
});
