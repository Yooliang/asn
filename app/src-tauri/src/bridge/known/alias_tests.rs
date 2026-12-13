use super::*;

fn raw(k: &mut Known, tag: &str, shown: &str, now: u64) -> PartnerId {
    let id = test_id(tag);
    k.touch(&id, shown, "claude", now);
    id
}

fn nobody(_: &str) -> bool {
    false
}

#[test]
fn _2622_不合規的名字轉出來存進該位夥伴的列_重開後還是同一個() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join("known.json");
    let mut k = Known::default();
    let a = raw(&mut k, "甲", "my partner", 1000);
    assert_eq!(k.assign_alias(&a, &nobody).as_deref(), Some("my-partner"));
    k.save_if_dirty(&f, 1000).unwrap();
    let mut back = Known::load(&f, 1000);
    assert_eq!(back.alias_of(&a).as_deref(), Some("my-partner"));
    assert_eq!(back.assign_alias(&a, &nobody).as_deref(), Some("my-partner"));
    back.save_if_dirty(&f, 2_000_000).unwrap();
}

#[test]
fn _2622_同名的兩位各拿各的序號_重開後不換() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join("known.json");
    let mut k = Known::default();
    let a = raw(&mut k, "甲", "my partner", 1000);
    let b = raw(&mut k, "乙", "my partner", 1000);
    let (na, nb) = (k.assign_alias(&a, &nobody).unwrap(), k.assign_alias(&b, &nobody).unwrap());
    assert_ne!(na, nb);
    let mut got = [na.as_str(), nb.as_str()];
    got.sort();
    assert_eq!(got, ["my-partner", "my-partner-2"]);
    k.save_if_dirty(&f, 1000).unwrap();
    let mut back = Known::load(&f, 1000);
    assert_eq!(back.assign_alias(&a, &nobody).unwrap(), na);
    assert_eq!(back.assign_alias(&b, &nobody).unwrap(), nb);
}

#[test]
fn _2622_別位正在用的名字不撞_含視窗名單上的現名() {
    let mut k = Known::default();
    let a = raw(&mut k, "甲", "my partner", 1000);
    raw(&mut k, "乙", "my-partner", 1000);
    assert_eq!(k.assign_alias(&a, &nobody).as_deref(), Some("my-partner-2"), "別位的現名就是合規的 my-partner");
    let mut k2 = Known::default();
    let c = raw(&mut k2, "丙", "my partner", 1000);
    assert_eq!(k2.assign_alias(&c, &|n: &str| n == "my-partner").as_deref(), Some("my-partner-2"), "名單上別的視窗正在用");
}

#[test]
fn _2622_自己的紀錄被清掉後重新分_不會撞到別人正在用的() {
    let mut k = Known::default();
    let a = raw(&mut k, "甲", "my partner", 1000);
    let b = raw(&mut k, "乙", "my partner", 1000);
    let na = k.assign_alias(&a, &nobody).unwrap();
    let nb = k.assign_alias(&b, &nobody).unwrap();
    k.forget(&a);
    raw(&mut k, "甲", "my partner", 2000);
    let again = k.assign_alias(&a, &nobody).unwrap();
    assert_ne!(again, nb, "清掉自己的紀錄後重新分，不能拿到別位正在用的");
    assert_eq!(k.alias_of(&b).as_deref(), Some(nb.as_str()));
    assert_ne!(na, nb);
}

#[test]
fn _2622_現名改了就重轉_改成合規就不留() {
    let mut k = Known::default();
    let a = raw(&mut k, "甲", "my partner", 1000);
    assert_eq!(k.assign_alias(&a, &nobody).as_deref(), Some("my-partner"));
    raw(&mut k, "甲", "my partner", 2000);
    assert_eq!(k.alias_of(&a).as_deref(), Some("my-partner"), "現名沒變就沿用");
    raw(&mut k, "甲", "other one", 3000);
    assert_eq!(k.alias_of(&a), None, "現名變了：舊的轉換結果作廢");
    assert_eq!(k.assign_alias(&a, &nobody).as_deref(), Some("other-one"));
    raw(&mut k, "甲", "合規-名", 4000);
    assert_eq!(k.alias_of(&a), None);
    assert_eq!(k.assign_alias(&a, &nobody), None, "合規的不分");
}

#[test]
fn _2622_轉完是空的用引擎名_沒有引擎才用夥伴() {
    let mut k = Known::default();
    let a = test_id("甲");
    k.touch(&a, "😀", "gemini", 1000);
    assert_eq!(k.assign_alias(&a, &nobody).as_deref(), Some("gemini"));
    let b = test_id("乙");
    k.touch(&b, "😀", "", 1000);
    assert_eq!(k.assign_alias(&b, &nobody).as_deref(), Some("夥伴"));
}

#[test]
fn _2622_換號跟著搬_封存的不分_存檔裡不合規的轉換結果不信() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join("known.json");
    let mut k = Known::default();
    let a = raw(&mut k, "甲", "my partner", 1000);
    k.assign_alias(&a, &nobody);
    let to = test_id("新");
    k.rekey(&a, &to);
    assert_eq!(k.alias_of(&to).as_deref(), Some("my-partner"));
    assert_eq!(k.alias_of(&a), None);
    let c = raw(&mut k, "丙", "x y", 1000);
    k.set_archived([c.clone()].into_iter().collect());
    assert_eq!(k.assign_alias(&c, &nobody), None);
    let mut bad = Known::default();
    let d1 = raw(&mut bad, "丁", "p q", 1000);
    bad.assign_alias(&d1, &nobody);
    bad.save_if_dirty(&f, 1000).unwrap();
    let text = std::fs::read_to_string(&f).unwrap().replace("\"alias\":\"p-q\"", "\"alias\":\"p q\"");
    std::fs::write(&f, text).unwrap();
    assert_eq!(Known::load(&f, 1000).alias_of(&d1), None);
}

#[test]
fn _2622_已分到的名字不因為別位離開就換() {
    let mut k = Known::default();
    let a = raw(&mut k, "甲", "my partner", 1000);
    let b = raw(&mut k, "乙", "my partner", 1000);
    let na = k.assign_alias(&a, &nobody).unwrap();
    let nb = k.assign_alias(&b, &nobody).unwrap();
    let (stay, leave, kept) = if nb == "my-partner-2" { (&b, &a, nb) } else { (&a, &b, na) };
    k.forget(leave);
    assert_eq!(kept, "my-partner-2");
    assert_eq!(k.assign_alias(stay, &nobody).as_deref(), Some("my-partner-2"), "已經拿到的名字不能因為前面那位走了就往前換");
}

#[test]
fn _2622_比名字只用出口的同名判斷_不自己寫等號() {
    let src = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/src/bridge/known/alias.rs")).unwrap();
    let prod = src.split("#[cfg(test)]").next().unwrap();
    let call = ["coll", "ides("].concat();
    assert!(prod.matches(call.as_str()).count() >= 2, "撞名比對要問撞名判斷出口");
    for bad in ["r.shown ==", "== n", "== Some(n)", "r.shown !=", "!= n"] {
        assert!(!prod.contains(bad), "別列的名字不准自己寫等號比對：{bad}");
    }
}

fn dup_file(dir: &std::path::Path, rows: &[(&str, &str, &str, u64)]) -> std::path::PathBuf {
    let f = dir.join("known.json");
    let mut partners = serde_json::Map::new();
    for (tag, name, alias, seen) in rows {
        partners.insert(test_id(tag).to_string(), serde_json::json!({"name": name, "alias": alias, "engine": "claude", "seen": seen}));
    }
    std::fs::write(&f, serde_json::json!({"version": VERSION, "partners": partners}).to_string()).unwrap();
    f
}

#[test]
fn _2622_讀存檔時兩位的轉換名重複_只留最近那位的_另一位清掉重分() {
    let d = tempfile::tempdir().unwrap();
    let f = dup_file(d.path(), &[("甲", "my partner", "my-partner", 900), ("乙", "my partner", "my-partner", 1000)]);
    let mut k = Known::load(&f, 1000);
    let (a, b) = (test_id("甲"), test_id("乙"));
    assert_eq!(k.alias_of(&b).as_deref(), Some("my-partner"));
    assert_eq!(k.alias_of(&a), None);
    assert!(k.dirty);
    assert_eq!(k.assign_alias(&a, &nobody).as_deref(), Some("my-partner-2"));
    assert_eq!(k.alias_of(&b).as_deref(), Some("my-partner"));
}

#[test]
fn _2622_讀存檔時轉換名與別位的現名相同_轉換名清掉_現名照用() {
    let d = tempfile::tempdir().unwrap();
    let f = dup_file(d.path(), &[("甲", "my partner", "taken", 1000), ("乙", "taken", "", 900)]);
    let k = Known::load(&f, 1000);
    assert_eq!(k.alias_of(&test_id("甲")), None);
    assert_eq!(k.rows.get(&test_id("乙")).map(|r| r.shown.as_str()), Some("taken"));
}

#[test]
fn _2622_存檔沒有重複的轉換名_讀進來不動也不算改過() {
    let d = tempfile::tempdir().unwrap();
    let f = dup_file(d.path(), &[("甲", "my partner", "my-partner", 1000), ("乙", "my partner", "my-partner-2", 900)]);
    let k = Known::load(&f, 1000);
    assert_eq!(k.alias_of(&test_id("甲")).as_deref(), Some("my-partner"));
    assert_eq!(k.alias_of(&test_id("乙")).as_deref(), Some("my-partner-2"));
    assert!(!k.dirty);
}

#[test]
fn _2622_先前讀不到的存檔併回來時轉換名重複_也清掉重分() {
    let d = tempfile::tempdir().unwrap();
    let f = dup_file(d.path(), &[("乙", "my partner", "my-partner", 900)]);
    let old = Known::load(&f, 1000);
    let mut k = Known::default();
    let a = raw(&mut k, "甲", "my partner", 2000);
    k.rows.get_mut(&a).unwrap().alias = Some("my-partner".into());
    k.absorb(old);
    let owners: Vec<_> = [test_id("甲"), test_id("乙")].iter().filter(|i| k.alias_of(i).as_deref() == Some("my-partner")).cloned().collect();
    assert_eq!(owners, vec![a], "記憶體裡較近的那位留著");
    assert_eq!(k.alias_of(&test_id("乙")), None);
}

#[test]
fn _2622_三位轉換名都重複_只留最近那一位() {
    let d = tempfile::tempdir().unwrap();
    let f = dup_file(d.path(), &[("甲", "my partner", "my-partner", 800), ("乙", "my partner", "my-partner", 900), ("丙", "my partner", "my-partner", 1000)]);
    let k = Known::load(&f, 1000);
    let kept: Vec<&str> = ["甲", "乙", "丙"].into_iter().filter(|t| k.alias_of(&test_id(t)).is_some()).collect();
    assert_eq!(kept, ["丙"]);
}

#[test]
fn _2622_最近看到的時間相同_留代號字串排前面的那一位_每次讀都一樣() {
    let d = tempfile::tempdir().unwrap();
    let f = dup_file(d.path(), &[("甲", "my partner", "my-partner", 1000), ("乙", "my partner", "my-partner", 1000)]);
    let (a, b) = (test_id("甲"), test_id("乙"));
    let first = if a.to_string() < b.to_string() { (&a, &b) } else { (&b, &a) };
    for _ in 0..5 {
        let k = Known::load(&f, 1000);
        assert_eq!(k.alias_of(first.0).as_deref(), Some("my-partner"), "代號字串排前面的留著");
        assert_eq!(k.alias_of(first.1), None);
    }
}

fn win(file: &str, id: &PartnerId, session: Option<&str>) -> crate::bridge::roster::Window {
    let mut w = crate::bridge::roster::Window::claude(file, Some("idle".into()), "/w", 1, 1, session.map(String::from));
    w.partner_id = Some(id.clone());
    w
}

#[test]
fn _2622_名單顯示改用轉好的名字_開著才換_合規的不動() {
    let mut k = Known::default();
    let a = raw(&mut k, "甲", "my partner", 1000);
    let b = raw(&mut k, "乙", "T-乙", 1000);
    k.assign_alias(&a, &nobody);
    let mut shown = vec![win("my partner", &a, None), win("T-乙", &b, None)];
    k.display_windows(&mut shown, false);
    assert_eq!(shown.iter().map(|w| w.name.as_str()).collect::<Vec<_>>(), ["my partner", "T-乙"], "開關關著照原樣");
    k.display_windows(&mut shown, true);
    assert_eq!(shown.iter().map(|w| w.name.as_str()).collect::<Vec<_>>(), ["my-partner", "T-乙"], "開著：不合規的用轉好的名字，合規的不動");
}

#[test]
fn _2622_撞名不分大小寫_別位現名只差大小寫也要避開() {
    let mut k = Known::default();
    let a = raw(&mut k, "甲", "my partner", 1000);
    raw(&mut k, "丙", "My-Partner", 1000);
    assert_eq!(k.assign_alias(&a, &nobody).as_deref(), Some("my-partner-2"), "別列的現名只差大小寫");
    let live = vec!["My-Partner".to_string()];
    let mut k2 = Known::default();
    let b = raw(&mut k2, "乙", "my partner", 1000);
    k2.assign_all(&live);
    assert_eq!(k2.alias_of(&b).as_deref(), Some("my-partner-2"));
}

#[test]
fn _2622_別人改名撞到已分的轉換名_下一輪重新分_沒撞就沿用不換() {
    let mut k = Known::default();
    let a = raw(&mut k, "甲", "my partner", 1000);
    k.assign_all(&[]);
    assert_eq!(k.alias_of(&a).as_deref(), Some("my-partner"));
    k.assign_all(&[]);
    assert_eq!(k.alias_of(&a).as_deref(), Some("my-partner"), "沒人撞：沿用不換");
    k.assign_all(&["My-Partner".to_string()]);
    assert_eq!(k.alias_of(&a).as_deref(), Some("my-partner-2"), "別位視窗改名成只差大小寫的同名：重新分");
    k.assign_all(&[]);
    assert_eq!(k.alias_of(&a).as_deref(), Some("my-partner-2"), "撞名消失後也不跳回去");
}

#[test]
fn _2622_同一輪兩位要同一個名字_各拿各的_順序固定() {
    let mut k = Known::default();
    let a = raw(&mut k, "甲", "my partner", 1000);
    let b = raw(&mut k, "乙", "My Partner", 1000);
    k.assign_all(&[]);
    let (x, y) = (k.alias_of(&a).unwrap(), k.alias_of(&b).unwrap());
    assert_ne!(x.to_lowercase(), y.to_lowercase(), "兩位的轉換名不能撞：{x}／{y}");
    let mut again = Known::default();
    let a2 = raw(&mut again, "甲", "my partner", 1000);
    let b2 = raw(&mut again, "乙", "My Partner", 1000);
    again.assign_all(&[]);
    assert_eq!((again.alias_of(&a2), again.alias_of(&b2)), (Some(x), Some(y)), "同樣的輸入每次結果一樣");
}

#[test]
fn _2622_撞名只認不分大小寫的同名_全形對半形與前後空白目前不算撞() {
    use super::alias::collides;
    assert!(collides("Foo", "foo"));
    assert!(collides("甲\u{3000}乙", "甲 乙"));
    assert!(!collides("ＦＯＯ", "foo"), "全形對半形英文字母：未實測，不算撞");
    assert!(!collides(" foo", "foo"), "前導空白：未實測，不算撞");
    assert!(!collides("foo ", "foo"), "結尾空白：未實測，不算撞");
}
