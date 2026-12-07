// 後台認編號格式，只有這一份。夥伴編號在 partner_name.ts。

/** 節點代號 */
export const NODE_ID_RE = /^[A-Za-z0-9_-]{1,32}$/;
/** 群組編號：格式剛好和節點代號相同，但是兩條規則，改的時候分開想 */
export const ROOM_ID_RE = /^[A-Za-z0-9_-]{1,32}$/;
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
