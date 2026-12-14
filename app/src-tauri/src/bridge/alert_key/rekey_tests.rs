//! #2903：夥伴代號換號時，以代號當鍵（`p:`）的「已通知過」跟著換；以對話編號當鍵（`s:`）的不動。
use super::*;

const S: &str = "sess-0001-aaaa";

#[test]
fn _2903_代號鍵換成新代號_對話編號鍵不動_別人的鍵不動() {
    let (a, b, other) = (test_partner("甲"), test_partner("乙"), test_partner("丙"));
    assert_eq!(AlertKey::of(Some(&a), None).unwrap().rekeyed(&a, &b), AlertKey::of(Some(&b), None).unwrap());
    assert_eq!(AlertKey::of(Some(&a), Some(S)).unwrap().rekeyed(&a, &b), AlertKey::of(Some(&a), Some(S)).unwrap(), "有對話編號的視窗鍵不變");
    assert_eq!(AlertKey::of(Some(&other), None).unwrap().rekeyed(&a, &b), AlertKey::of(Some(&other), None).unwrap());
    let mut m: HashMap<AlertKey, u64> = HashMap::new();
    m.insert(AlertKey::of(Some(&a), None).unwrap(), 1);
    m.insert(AlertKey::of(Some(&other), None).unwrap(), 2);
    rekey_map(&mut m, &a, &b);
    assert_eq!(m.get(&AlertKey::of(Some(&b), None).unwrap()), Some(&1));
    assert_eq!(m.get(&AlertKey::of(Some(&other), None).unwrap()), Some(&2));
    assert!(!m.contains_key(&AlertKey::of(Some(&a), None).unwrap()));
}
