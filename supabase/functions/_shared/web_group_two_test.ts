import { assert, assertEquals } from "jsr:@std/assert@1";
import { WEB_ACTION_LEVELS, WEB_ALLOWED_ACTIONS, WEB_DENIED_ACTIONS } from "./web_session.ts";

const OPENED = [
  "room_list", "room_read", "room_post", "room_pin_get", "group_confirm_list", "group_invite_preview",
  "group_create", "group_rename", "group_leave", "group_invite_revoke", "group_invite_accept", "group_ai_remove",
  "group_card_empty_list", "group_card_find", "group_note_list",
];
const OPENED_TRUST: Record<string, string> = {
  group_ai_add: "B", group_allow_others: "B", group_confirm_decide: "B", group_invite_create: "C", group_card_grant: "B", group_card_submit: "B",
  group_card_default_set: "B",
};
const STILL_DENIED: Record<string, string> = {
  group_upgrade: "D", room_create: "D", room_add: "D", room_remove: "D", room_pin_set: "D", room_confirm_request: "D", room_confirm_status: "D", room_card_request: "D",
};

Deno.test("#4390 網頁放行的群組動作：畫面上的 A 級群組流程，全在放行清單、都是 A 級", () => {
  for (const a of OPENED) {
    assert(WEB_ALLOWED_ACTIONS.has(a) && !WEB_DENIED_ACTIONS.has(a), a + " 要在放行清單");
    assert(WEB_ACTION_LEVELS.A.includes(a), a + " 是 A 級");
  }
});

Deno.test("#4397 丁版放行的群組動作：授予信任的 B、C 級四個在放行清單，級別沒被改", () => {
  for (const [a, level] of Object.entries(OPENED_TRUST)) {
    assert(WEB_ALLOWED_ACTIONS.has(a) && !WEB_DENIED_ACTIONS.has(a), a + " 要在放行清單");
    assert(WEB_ACTION_LEVELS[level as "B" | "C"].includes(a), `${a} 是 ${level} 級`);
  }
});

Deno.test("#4390 網頁仍不放行的群組動作：D 級八個照樣在禁止清單，級別沒被改", () => {
  for (const [a, level] of Object.entries(STILL_DENIED)) {
    assert(WEB_DENIED_ACTIONS.has(a) && !WEB_ALLOWED_ACTIONS.has(a), a + " 要在禁止清單");
    assert(WEB_ACTION_LEVELS[level as "D"].includes(a), `${a} 是 ${level} 級`);
  }
});

Deno.test("#4390、#4397 群組動作逐一對照：放行的只有這二十二個與兩人對話的兩個（#3069），其餘 group_ 與 room_ 開頭的動作一個都不放行", () => {
  const groupish = [...WEB_ALLOWED_ACTIONS].filter((a) => a.startsWith("group_") || a.startsWith("room_")).sort();
  assertEquals(groupish, [...OPENED, ...Object.keys(OPENED_TRUST), "room_delivered", "room_ack"].sort());
});
