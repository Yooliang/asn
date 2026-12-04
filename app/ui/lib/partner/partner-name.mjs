// 夥伴名字最多幾個字（#2479 T05）。畫面端只有這一份數字；和電腦端 `names::PARTNER_NAME_MAX`、
// 後台 `_shared/partner_name.ts` 要一致（守門 test/rust/partner-name-max.test.mjs）。設備名、帳號名的上限是別的規則，不用這個
export const PARTNER_NAME_MAX = 60
