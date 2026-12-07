// 夥伴名字最多幾個字（#2479 T05）。後台函式端只有這一份數字（partners.ts、launch.ts、partner_ops.ts 都引用它，不另外宣告）；和電腦端 `names::PARTNER_NAME_MAX`、
// 畫面端 `ui/lib/partner/partner-name.mjs` 要一致（守門 app/test/rust/partner-name-max.test.mjs）。設備名、帳號名的上限是別的規則，不用這個
export const PARTNER_NAME_MAX = 60;

// 夥伴編號的格式：p_ 加 20 個小寫十六進位字元。後台函式端也只有這一份
export const PARTNER_ID_RE = /^p_[0-9a-f]{20}$/;
