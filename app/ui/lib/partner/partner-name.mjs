// 夥伴名字最多幾個字（#2479 T05）。畫面端只有這一份數字；和電腦端 `names::PARTNER_NAME_MAX`、
// 後台 `_shared/partner_name.ts` 要一致（守門 test/rust/partner-name-max.test.mjs）。設備名、帳號名的上限是別的規則，不用這個
export const PARTNER_NAME_MAX = 60
export const LABEL_HIDDEN_MARKS = /[\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g
