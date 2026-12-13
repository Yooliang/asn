use super::*;

fn saved(d: &std::path::Path, shown: &str, alias: &str, good: Option<&str>) -> Known {
    let mut k = Known::default();
    let id = test_id("甲");
    k.touch(&id, shown, "claude", 900);
    if let Some(r) = k.rows.get_mut(&id) {
        r.alias = Some(alias.to_string());
        r.good = good.map(String::from);
    }
    let f = d.join(KNOWN_FILE);
    k.save_if_dirty(&f, 1000).unwrap();
    Known::load(&f, 1000)
}

fn fresh_in_memory(shown: &str) -> Known {
    let mut k = Known::default();
    k.touch(&test_id("甲"), shown, "claude", 2000);
    k.assign_all(&[]);
    k
}

#[test]
fn _2622_存檔先前讀不到_併回時同一位現名沒變就用存檔裡原本的轉換名() {
    let d = tempfile::tempdir().unwrap();
    let old = saved(d.path(), "my partner", "my-partner-2", None);
    let mut k = fresh_in_memory("my partner");
    assert_eq!(k.alias_of(&test_id("甲")).as_deref(), Some("my-partner"), "前提：讀不到的這段時間記憶體重新分到的名字不同");
    k.absorb(old);
    assert_eq!(k.alias_of(&test_id("甲")).as_deref(), Some("my-partner-2"), "併回後用存檔裡原本的");
    assert!(k.dirty, "要寫回去");
}

#[test]
fn _2622_存檔先前讀不到_併回時現名變了就不拿舊的轉換名() {
    let d = tempfile::tempdir().unwrap();
    let old = saved(d.path(), "my partner", "my-partner-2", None);
    let mut k = fresh_in_memory("other partner");
    k.absorb(old);
    assert_eq!(k.alias_of(&test_id("甲")).as_deref(), Some("other-partner"), "現名已經改了：舊的轉換名作廢");
}

#[test]
fn _2622_存檔先前讀不到_併回時記憶體沒有的最後合規名從存檔補上() {
    let d = tempfile::tempdir().unwrap();
    let old = saved(d.path(), "my partner", "my-partner", Some("T-甲"));
    let mut k = fresh_in_memory("my partner");
    assert_eq!(k.rows.get(&test_id("甲")).unwrap().good, None, "前提：記憶體沒有最後合規名");
    k.absorb(old);
    assert_eq!(k.rows.get(&test_id("甲")).unwrap().good.as_deref(), Some("T-甲"));
}
