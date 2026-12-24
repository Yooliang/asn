use super::tests::{claude, os, p, src};
use super::*;
use crate::bridge::known::{test_id, KnownEntry, WindowFacts};

#[test]
fn _7765_同名一位在跑_有代號的照樣交給畫面分辨_沒代號的舊記錄照舊不列() {
    let o = os(vec![p(10, 1, "claude.exe")], &[], &[]);
    let mut s = src(vec![claude("小牧", 10)]);
    let entry = |id| KnownEntry { id, name: "小牧".into(), engine: "claude".into(), facts: WindowFacts::default(), seen: 0 };
    s.known = vec![entry(None), entry(Some(test_id("第一位"))), entry(Some(test_id("第二位")))];
    let left: Vec<_> = build(&o, &s).known.into_iter().map(|k| k.partner_id).collect();
    assert_eq!(left, vec![Some(test_id("第一位")), Some(test_id("第二位"))]);
}
