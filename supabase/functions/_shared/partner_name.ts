// 夥伴名字最多幾個字（#2479 T05）。後台函式端只有這一份數字（partners.ts、launch.ts、partner_ops.ts 都引用它，不另外宣告）；和電腦端 `names::PARTNER_NAME_MAX`、
// 畫面端 `ui/lib/partner/partner-name.mjs` 要一致（守門 relay/asn/test/rust/partner-name-max.test.mjs）。設備名、帳號名的上限是別的規則，不用這個
export const PARTNER_NAME_MAX = 60;
