//! 認得的夥伴存檔（known-partners.json）：封存記號不隨機截斷、版本欄位不是數字就不讀不寫（#2479 一審修正）。
use super::*;

const MANY: usize = 250;

fn many_ids(order_seed: usize) -> Vec<PartnerId> {
    // 同一批代號、不同的放入順序：存檔內容不能跟著順序走
    let mut ids: Vec<PartnerId> = (0..MANY).map(|i| test_id(&format!("封存{i}"))).collect();
    ids.rotate_left(order_seed);
    ids
}

fn archived_in_file(file: &Path) -> Vec<String> {
    let v: Value = serde_json::from_str(&std::fs::read_to_string(file).unwrap()).unwrap();
    v["archived"].as_array().expect("有封存記號").iter().map(|c| c.as_str().unwrap().to_string()).collect()
}

#[test]
fn 封存記號超過兩百位也全部留著_存檔順序固定() {
    let d = tempfile::tempdir().unwrap();
    let (f1, f2) = (d.path().join("a.json"), d.path().join("b.json"));
    let mut a = Known::default();
    a.set_archived(many_ids(0).into_iter().collect());
    a.save_if_dirty(&f1, 1000).unwrap();
    let mut b = Known::default();
    b.set_archived(many_ids(97).into_iter().rev().collect());
    b.save_if_dirty(&f2, 1000).unwrap();
    let (codes_a, codes_b) = (archived_in_file(&f1), archived_in_file(&f2));
    assert_eq!(codes_a.len(), MANY, "超過 200 位也不截掉任何一位（沒有時間可比，不能挑「最近的」）");
    assert_eq!(codes_a, codes_b, "同一批封存記號，存檔內容與放入順序無關");
    let mut sorted = codes_a.clone();
    sorted.sort();
    assert_eq!(codes_a, sorted, "照代號排序寫出");
    let back = Known::load(&f1, 1000);
    assert_eq!(back.archived_ids(), many_ids(0).into_iter().collect::<HashSet<_>>(), "讀回來一位不少");
}

#[test]
fn 版本欄位不是數字_不讀也不覆寫_跟目錄檔一致() {
    for text in [r#"{"version":"1","partners":{}}"#, r#"{"version":null,"partners":{}}"#, r#"{"version":1.5}"#] {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join(KNOWN_FILE);
        std::fs::write(&f, text).unwrap();
        let mut k = Known::load(&f, 1000);
        assert!(k.load_note().is_some() && k.entries().is_empty(), "{text}：不讀");
        k.touch(&test_id("甲"), "甲", "claude", 1000);
        k.save_if_dirty(&f, 1000).unwrap();
        assert_eq!(std::fs::read_to_string(&f).unwrap(), text, "{text}：原樣不動");
        assert!(k.contains(&test_id("甲")), "記憶體裡照常用");
    }
}

fn key(k: &str) -> crate::bridge::engines::acp_config::WorkerKey {
    crate::bridge::engines::acp_config::WorkerKey::new(k).unwrap()
}

#[test]
fn _5890_封存的工作者固定編號_存檔讀回來還在_換號跟著換_取消封存不算封存中() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join(KNOWN_FILE);
    let (sealed, open) = (test_id("封存的"), test_id("沒封存的"));
    let mut k = Known::default();
    k.set_archived([sealed.clone()].into());
    k.note_acp_workers([(key("k-sealed"), sealed.clone()), (key("k-open"), open)], 1000);
    k.save_if_dirty(&f, 1000).unwrap();
    assert_eq!(archived_workers_in(d.path()).unwrap(), [key("k-sealed")].into());
    let moved = test_id("換號後");
    let mut back = Known::load(&f, 2000);
    back.rekey(&sealed, &moved);
    back.save_if_dirty(&f, 2000).unwrap();
    assert_eq!(archived_workers_in(d.path()).unwrap(), [key("k-sealed")].into(), "換號後跟著換，還算封存");
    let mut again = Known::load(&f, 3000);
    again.set_archived(HashSet::new());
    again.save_if_dirty(&f, 3000).unwrap();
    assert!(archived_workers_in(d.path()).unwrap().is_empty(), "取消封存就拿掉");
    let mut live = Known::default();
    live.set_archived([moved.clone()].into());
    live.note_acp_workers([(key("k-sealed"), moved.clone())], 4000);
    live.set_archived(HashSet::new());
    live.save_if_dirty(&f, 4000).unwrap();
    assert!(archived_workers_in(d.path()).unwrap().is_empty(), "取消封存：不算封存中");
    let raw: Value = serde_json::from_str(&std::fs::read_to_string(&f).unwrap()).unwrap();
    assert_eq!(raw["archived_workers"]["k-sealed"], json!(moved.to_string()), "固定編號還記著，電腦關著時再封存也對得到（#5983）：{raw}");
}

#[test]
fn _5890_暫時讀不到的存檔讀成時_封存工作者接回來() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join(KNOWN_FILE);
    let sealed = test_id("封存的");
    let mut old = Known::default();
    old.set_archived([sealed.clone()].into());
    old.note_acp_workers([(key("k-sealed"), sealed)], 1000);
    old.save_if_dirty(&f, 1000).unwrap();
    let mut fresh = Known { disk: Disk::Unread, ..Default::default() };
    fresh.touch(&test_id("別位"), "甲", "claude", 1500);
    fresh.save_if_dirty(&f, 2000).unwrap();
    assert_eq!(archived_workers_in(d.path()).unwrap(), [key("k-sealed")].into());
}

#[test]
fn _5890_存檔暫時讀不到時_說不出哪些工作者已封存() {
    let d = tempfile::tempdir().unwrap();
    std::fs::create_dir(d.path().join(KNOWN_FILE)).unwrap();
    assert!(archived_workers_in(d.path()).is_err(), "讀不到不能當成沒有人封存");
}
