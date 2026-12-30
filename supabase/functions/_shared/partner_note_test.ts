import { assert, assertEquals } from "jsr:@std/assert@1";
import { NOTE_MAX_CHARS, noteReply, parsePartnerNote } from "./partner_note.ts";

const PID = "p_00000000000000000001";

Deno.test("#2040 固定提醒：換行留著，控制字元和看不見的字拿掉，頭尾修掉；超長與缺代號不收", () => {
  assertEquals(parsePartnerNote({ partner_id: PID, text: " 先看\r\ndocs\u0007\u200b\u2028再做 \n" }), { ok: true, value: { partner_id: PID, text: "先看\ndocs\n再做" } });
  assertEquals(parsePartnerNote({ partner_id: PID, text: "" }), { ok: true, value: { partner_id: PID, text: "" } });
  assertEquals(parsePartnerNote({ partner_id: PID, text: "字".repeat(NOTE_MAX_CHARS) }).ok, true);
  assertEquals(parsePartnerNote({ partner_id: PID, text: "字".repeat(NOTE_MAX_CHARS + 1) }), { ok: false, error: "note_too_long" });
  for (const bad of [null, {}, { text: "x" }, { partner_id: "p_x", text: "x" }, { partner_id: PID }]) assertEquals(parsePartnerNote(bad), { ok: false, error: "bad_request" });
});

Deno.test("#2040 找不到夥伴和舊後台不認得這個動作，回的字不一樣", () => {
  assertEquals(noteReply({ error: "not_found" }), { status: 404, body: { error: "partner_not_found" } });
  assertEquals(noteReply({ error: "bad_request" }).status, 400);
  assertEquals(noteReply(null).status, 400);
  assertEquals(noteReply({ partner_id: PID, note: "x" }), { status: 200, body: { partner_id: PID, note: "x" } });
});

Deno.test("#2040 relay/index.ts：設備代號只取自金鑰，寫入只收 POST、讀取只收 GET", async () => {
  const src = await Deno.readTextFile(new URL("../relay/index.ts", import.meta.url));
  const body = (name: string) => src.slice(src.indexOf(`action === "${name}"`)).split("\n  }\n")[0];
  assert(/^action === "partner_note_set" && req\.method === "POST"/.test(body("partner_note_set")));
  assert(/^action === "partner_note" && req\.method === "GET"/.test(body("partner_note")));
  for (const name of ["partner_note_set", "partner_note"]) assert(body(name).includes("p_node: me.id"), name);
});
