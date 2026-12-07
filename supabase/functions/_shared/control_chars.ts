// 什麼算控制字元（0x00～0x1F 與 0x7F），後台只有這一份。
// 要多擋別的字元（例如雙向控制字元）是另一條規則，寫在用它的地方。
// deno-lint-ignore no-control-regex
export const CONTROL_CHARS =/[\u0000-\u001f\u007f]/;
/** 取代用（全部換掉）；只能配 replace，不能拿來 test（帶 g 的 test 會記住位置） */
export const CONTROL_CHARS_ALL = new RegExp(CONTROL_CHARS.source, "g");
export const hasControl = (s: string): boolean => CONTROL_CHARS.test(s);
