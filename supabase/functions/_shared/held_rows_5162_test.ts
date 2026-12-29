import { assert, assertEquals } from "jsr:@std/assert@1";
import { heldTo, withoutHeldText } from "./held_rows.ts";

const rows = [1, 2, 3].map((seq) => ({ seq, from: "u:aaaaaaaaaaaa", body: `第 ${seq} 則`, read_count: seq, attachments: [{ id: `f${seq}`, thumb: "data:image/webp;base64,AA==" }] }));

Deno.test("帳本已有的那幾則只少內文，已讀、附件縮圖照給；沒說有的整則照給", () => {
  const out = withoutHeldText(rows, "2");
  assertEquals(out[0], { seq: 1, from: "u:aaaaaaaaaaaa", read_count: 1, attachments: rows[0].attachments });
  assert(!("body" in out[1]));
  assertEquals(out[2], rows[2]);
});

Deno.test("沒帶、帶錯、帶零都和現在逐字相同", () => {
  for (const held of [undefined, null, "", "0", 0, -1, "-1", "2.5", 2.5, "abc", true, {}, []]) {
    assertEquals(heldTo(held), 0);
    assertEquals(withoutHeldText(rows, held), rows);
  }
});

Deno.test("relay/index.ts：群組 room_read 的附件都補好之後才拿掉內文", async () => {
  const src = await Deno.readTextFile(new URL("../relay/index.ts", import.meta.url));
  const branch = src.slice(src.indexOf('if (action === "room_read" && r.status === 200 && typeof params.room === "string")'));
  const [files, tips, held] = ["withRoomAttachments(", "withRoomTips(", "withoutHeldText(r.body.messages, params.held_to)"].map((s) => branch.indexOf(s));
  assert(files > 0 && tips > files && held > tips && held < branch.indexOf("return json(r.status, r.body)"));
});
