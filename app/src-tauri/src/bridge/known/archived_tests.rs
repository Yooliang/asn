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
