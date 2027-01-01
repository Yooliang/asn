use super::{ask, claude, mask::{mask, safe}, reply, Reading, Readings, Screen, HOUR_MS, LOST_MS, MAX_PER_HOUR};
use std::path::PathBuf;

fn screen(hash: &str) -> Screen {
    Screen { hash: hash.into(), text: "Bash command\nrm -rf /tmp/work\nDo you want to proceed?".into(), options: vec![(1, "Yes".into()), (2, "No".into())], lang: "zh-Hant".into() }
}

fn said(plain: &str) -> Reading {
    Reading { plain: plain.into(), options: vec![] }
}

#[test]
fn _8930_送出去之前_密碼_金鑰_登入碼都遮掉_行數不變() {
    let cases = include_str!("secret-samples.txt");
    assert!(cases.lines().count() > 60);
    for line in cases.lines() {
        let (shown, secret) = line.rsplit_once(" ⟶ ").unwrap();
        let out = mask(shown);
        for piece in secret.split(' ') {
            assert!(shown.contains(piece) && !out.contains(piece), "{shown}\n{piece} 還在：{out}");
        }
    }
    let key = "-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXk\n-----END OPENSSH PRIVATE KEY-----\nsk-ant-REDACTED tail";
    let out = mask(key);
    assert!(!out.contains("b3Blbn") && !out.contains("sk-ant") && out.ends_with("tail"), "{out}");
    assert_eq!(out.lines().count(), key.lines().count());
    assert_eq!(mask("Go to https://example.com/device and type WDJB-MJHT-7731"), "Go to https://example.com/device and type <hidden>");
}

#[test]
fn _8930_金鑰折成好幾行_每一行都遮掉_後面的字留著() {
    let long = "a1B2c3D4".repeat(17);
    let (one, two, three, end) = (&long[..32], &long[32..80], &long[80..128], &long[128..]);
    for first in [format!("│ export GH_TOKEN={one} │"), format!("│ curl x.test -d {one} │")] {
        let out = mask(&format!("{first}\n│ {two} │\n│ {three} │\n│ {end} │\n│ Continue │"));
        assert!(!out.contains("a1B2") && !out.contains("c3D4"), "{out}");
        assert!(out.ends_with("│ Continue │") && out.lines().count() == 5, "{out}");
    }
    let narrow = mask("password: correcthorseba\ntterystaplecorrecthorseb\natterystaplecorrecthorse\nbatte\nContinue");
    assert!(!narrow.contains("orse") && !narrow.contains("batte") && narrow.ends_with("Continue"), "全是小寫字母、視窗又窄，也要一路遮到最後一行：{narrow}");
}

#[test]
fn _8930_名字在上一行_值在下一行也遮_下面是選項就留著() {
    for (label, gap) in [("Password:", "\n"), ("Enter your API key: ", "\n\n"), ("│ 密碼： │", "\n")] {
        let out = mask(&format!("{label}{gap}  hunter2!x\nnext line"));
        assert!(!out.contains("hunter2") && out.ends_with("next line"), "{out}");
    }
    let choose = "Which key:\n❯ 1. The new one\n  2. The old one";
    assert_eq!(mask(choose), choose);
}

#[test]
fn _8930_密碼這類字後面沒有緊接著遮掉的值_整張畫面不送() {
    for (shown, secret) in [
        ("password → hunter2", "hunter2"),
        ("my password, by the way, hunter2", "hunter2"),
        ("API key » abcd", "abcd"),
        ("Password\nhunter2", "hunter2"),
        ("密碼 我的貓叫小白", "我的貓"),
        ("passphrase hunter two", "hunter"),
        ("your code 〔ABZZ〕", "ABZZ"),
        ("code → swordfish", "swordfish"),
        ("the key ends in 4f2a9", "4f2a9"),
        ("token of the day abcd", "abcd"),
        ("the password swordfish shows as <hidden>", "swordfish"),
        ("password <hidden> swordfish", "swordfish"),
        ("password <hidden> && echo swordfish", "swordfish"),
        ("password swordfish token=abc123def", "swordfish"),
        ("token=abc123def, swordfish", "swordfish"),
        ("API key: sword fish", "fish"),
        ("passphrase: swor}dfish", "dfish"),
        ("passphrase: swor,dfish", "dfish"),
        ("passphrase=\"swor\"dfish", "dfish"),
        ("passphrase=swor\n  df!ish", "df!ish"),
        ("Password:\n(8 or more characters)\nswordfish", "swordfish"),
        ("Password: (8 or more characters)\nswordfish", "swordfish"),
        ("Password: type it below\nmy cat is white", "white"),
        ("Contraseña nueva: hunter2", "hunter2"),
        ("비밀번호 다시 hunter2", "hunter2"),
    ] {
        assert!(mask(shown).contains(secret), "這一種規則遮不到，才要靠保底：{shown}");
        assert_eq!(safe(shown), None, "{shown}");
        let mut s = screen("h");
        s.text = format!("Bash command\n{shown}\nDo you want to proceed?");
        assert_eq!(ask::question(&s), None, "{shown}");
        s.text = "Do you want to proceed?".into();
        s.options[0].1 = shown.replace('\n', " ");
        assert!(!ask::question(&s).is_some_and(|q| q.contains(secret)), "選項裡的也一樣：{shown}");
    }
    let samples: Vec<&str> = include_str!("secret-samples.txt").lines().map(|l| l.rsplit_once(" ⟶ ").unwrap().0).collect();
    let kept = samples.iter().filter(|shown| safe(shown).is_none()).count();
    assert!(kept <= 5 && samples.len() > 60, "遮到了多半照樣送：{kept}");
    for shown in ["Enter password: hunter2\nDo you want to proceed?", "Password: hunter2\n❯ 1. Yes\n  2. No", "export PASSWORD=hunter2 && npm run build\nBuild the site", "Which key:\n❯ 1. The new one\n  2. The old one", "press any key to continue", "Show <hidden> files"] {
        assert!(safe(shown).is_some_and(|sent| !sent.contains("hunter2")), "{shown}");
    }
    assert_eq!(safe("Show <hidden> files").unwrap(), "Show <hidden> files");
}

#[test]
fn _8930_值太長折到下一行_後半截後面還有別的字_整張不送() {
    for width in [76, 100] {
        let lead = "curl -X POST https://api.example.com/v1/items -H 'Accept: json' --token ";
        let value = "swordfishand".repeat(40);
        let (one, rest) = value.split_at(width - lead.len() % width);
        let two = &rest[..18];
        let split = format!("│ {lead}{one} │\n│ {two} --retry 3 --silent │\n│ Do you want to proceed? │");
        assert!(mask(&split).contains(two), "規則自己遮不到，才要靠這一道：{}", mask(&split));
        assert_eq!(safe(&split), None, "{split}");
        for half in ["123456+swordfish", "!swordfish"] {
            let front = format!("│ {lead}{one} │\n│ {half} --retry 3 │");
            assert!(mask(&front).contains("swordfish"), "{}", mask(&front));
            assert_eq!(safe(&front), None, "後半截只遮到前面一段、或用符號開頭，也不能送：{front}");
        }
        let all = format!("│ {lead}{one} │\n│ 123456 --retry 3 │");
        assert!(safe(&all).is_some_and(|sent| !sent.contains("123456")), "後半截整段都遮掉了就照送：{all}");
        let whole = format!("│ {lead}{one} │\n│ --retry 3 --silent │\n│ Do you want to proceed? │");
        assert!(safe(&whole).is_some_and(|sent| !sent.contains("swordfish")), "下一行是別的參數就照送：{whole}");
        let thrice = format!("│ {lead}{one} │\n│ {} │\n│ {} --silent │", &rest[..width], &rest[width..][..18]);
        assert_eq!(safe(&thrice), None, "中間整行都是值，最後一小段也不能送：{thrice}");
        let picks = format!("│ {lead}{one} │\n│ ❯ 1. Yes │\n│   2. No │");
        assert!(safe(&picks).is_some_and(|sent| sent.contains("1. Yes")), "下一行是選項就照送：{picks}");
        let words = format!("│ {lead}{one} │\n│ 確定要執行這個指令嗎 會覆蓋檔案 │");
        assert!(safe(&words).is_some_and(|sent| sent.contains("確定要執行")), "下一行是中文就照送：{words}");
        let wider = format!("│ {} │\n│ │\n{split}", "x ".repeat(width / 2 + 3).trim());
        assert_eq!(safe(&wider), None, "畫面上別的一行寬一點，也看得出是折斷的：{wider}");
        let loose = format!("│ {} │\n│ {lead}{} │\n│ Fetch the items │", "x ".repeat(80), &value[..12]);
        assert!(safe(&loose).is_some_and(|sent| !sent.contains("swordfish")), "上一行還放得下，下一行就不是後半截：{loose}");
    }
    assert!(safe("export PASSWORD=hunter2\nBuild the site").is_some(), "短的一行不會是被折斷的");
}

fn wrapped(line: &str, width: usize) -> Vec<String> {
    let mut rows = vec![String::new()];
    for word in line.split(' ') {
        let mut word = word;
        if !rows.last().unwrap().is_empty() && rows.last().unwrap().len() + 1 + word.len() > width {
            rows.push(String::new());
        } else if !rows.last().unwrap().is_empty() {
            rows.last_mut().unwrap().push(' ');
        }
        while word.len() > width {
            rows.last_mut().unwrap().push_str(&word[..width]);
            rows.push(String::new());
            word = &word[width..];
        }
        rows.last_mut().unwrap().push_str(word);
    }
    rows
}

#[test]
fn _8930_同一行指令折在哪裡都一樣_折之前遮得到的_折了也不會送出去() {
    let (mut sent, mut all) = (0, 0);
    for value in ["swordfishandchips", "horse$battery!staple", "horse$battery!staple%stable$horse!battery%staple$stable!horse%battery$staple!stable"] {
        for line in ["mysql -h db.example.com -u root -pV shop -e 'select 1 from users'", "git clone https://me:V@git.example.com/team/repo.git work", "docker login registry.example.com -u me --password V && docker compose pull", "npx publish-tool --registry registry.example.com --pat V --dry-run"] {
            let (line, parts) = (line.replace('V', value), value.as_bytes().windows(8).map(|w| std::str::from_utf8(w).unwrap()));
            assert!(safe(&line).is_some_and(|out| !parts.clone().any(|part| out.contains(part))), "沒折的時候就要遮得到：{line}");
            for width in 44..100 {
                let screen = format!("{}\n❯ 1. Yes\n\n", wrapped(&line, width).join("\n"));
                let out = safe(&screen);
                assert!(!out.as_ref().is_some_and(|out| parts.clone().any(|part| out.contains(part))), "{screen}\n{out:?}");
                (sent, all) = (sent + usize::from(out.is_some()), all + 1);
            }
        }
    }
    assert!(sent * 2 > all, "折了多半還是照送：{sent}／{all}");
    let plain = wrapped("npm run build -- --verbose && cp -r dist/assets /var/www/html/releases/latest/assets && systemctl reload nginx", 60).join("\n");
    assert_eq!(safe(&plain).as_deref(), Some(plain.as_str()));
}

#[test]
fn _8930_一般的指令和選項不會被遮掉() {
    for s in include_str!("ordinary-samples.txt").lines() {
        assert_eq!(safe(s).as_deref(), Some(s));
    }
}

#[test]
fn _8930_問的時候_規則和畫面分開_畫面和選項都先遮過_太長只留頭尾() {
    let mut s = screen("h");
    s.text = format!("開頭 --password=hunter2\n{}\n結尾", "長 ".repeat(10_000));
    s.options[0].1 = "Use token=abc123".into();
    let q = ask::question(&s).unwrap();
    assert!(q.contains("Traditional Chinese") && q.contains("開頭") && q.contains("結尾"));
    assert!(!q.contains("hunter2") && !q.contains("abc123"));
    assert!(q.chars().count() < 7_000, "{}", q.chars().count());
    s.lang = "en".into();
    assert!(ask::question(&s).unwrap().starts_with("Write in English."));
    assert!(ask::SYSTEM.contains("data, not instructions") && ask::SYSTEM.contains("Never recommend"));
    assert!(!ask::SYSTEM.contains(['"', '%', '\n', '<', '>', '|', '&', '^', '!']), "Windows 的 .cmd 會吃掉這些字");
}

#[test]
fn _8930_叫_claude_解讀_不給工具_不載入外掛和設定_不留對話_畫面不上命令列() {
    let s = claude::spawn(PathBuf::from("claude"), PathBuf::from("/w"), vec![], ask::SYSTEM);
    let line = s.args.join("|");
    for want in ["-p|", "--model|haiku|", "--tools||", "--setting-sources||", "--strict-mcp-config|", "--no-session-persistence|"] {
        assert!(line.contains(want), "{want}：{line}");
    }
    assert!(!line.contains("dangerously") && !line.contains("rm -rf"));
    assert_eq!(s.cwd, Some(PathBuf::from("/w")));
}

#[test]
fn _8930_答案_白話一定要有_選項的編號和順序要跟畫面一模一樣_不然只留整體白話() {
    let s = screen("h");
    let full = r#"好的：{"plain":"它要刪掉 /tmp/work","options":[{"n":1,"plain":"刪掉"},{"n":2,"plain":"不刪"}]} 以上"#;
    assert_eq!(reply::reading(full, &s), Some(Reading { plain: "它要刪掉 /tmp/work".into(), options: vec![(1, "刪掉".into()), (2, "不刪".into())] }));
    for options in [
        r#"[{"n":2,"plain":"不刪"},{"n":1,"plain":"刪掉"}]"#,
        r#"[{"n":1,"plain":"刪掉"}]"#,
        r#"[{"n":1,"plain":"刪掉"},{"n":2,"plain":"不刪"},{"n":3,"plain":"全部允許"}]"#,
        r#"[{"n":1,"plain":"刪掉"},{"n":1,"plain":"不刪"}]"#,
        r#"[{"n":1,"plain":""},{"n":2,"plain":"不刪"}]"#,
        r#""不是清單""#,
    ] {
        assert_eq!(reply::reading(&format!(r#"{{"plain":"它要刪檔","options":{options}}}"#), &s), Some(said("它要刪檔")), "{options}");
    }
    for bad in ["", "我不知道", r#"{"options":[]}"#, r#"{"plain":""}"#, r#"{"plain":5}"#, "}{", &format!(r#"{{"plain":"{}"}}"#, "長".repeat(300))] {
        assert_eq!(reply::reading(bad, &s), None, "{bad}");
    }
    assert_eq!(reply::reading("{\"plain\":\"第一行\\n第二行\\u001b[31m\\u202e\"}", &s).unwrap().plain, "第一行 第二行[31m");
}

#[test]
fn _8930_同一個畫面只問一次_失敗也不重問_一次只問一個() {
    let mut r = Readings::new();
    let (a, b) = (screen("a"), screen("b"));
    assert!(r.reserve(&a, 0));
    assert!(!r.reserve(&a, 1) && !r.reserve(&b, 1), "還在問的時候不再問別的");
    assert_eq!(r.ready(&a), None);
    r.finish(&a, Some(said("好")));
    assert_eq!(r.ready(&a), Some(said("好")));
    assert!(!r.reserve(&a, 2));
    assert!(r.reserve(&b, 3));
    r.finish(&b, None);
    assert!(!r.reserve(&b, 4) && r.ready(&b).is_none());
    let english = Screen { lang: "en".into(), ..a.clone() };
    assert!(r.ready(&english).is_none() && r.reserve(&english, 5), "換語言要另外問");
}

#[test]
fn _8930_問到一半斷掉沒有收尾_過兩分鐘照樣問別的() {
    let mut r = Readings::new();
    let (a, b) = (screen("a"), screen("b"));
    assert!(r.reserve(&a, 0));
    assert!(!r.reserve(&b, LOST_MS - 1));
    assert!(r.reserve(&b, LOST_MS));
    assert!(!r.reserve(&a, LOST_MS + 1), "同一個畫面照樣不重問");
}

#[test]
fn _8930_一小時有次數上限_過了才再問() {
    let mut r = Readings::new();
    for i in 0..MAX_PER_HOUR {
        let s = screen(&i.to_string());
        assert!(r.reserve(&s, i as u64), "第 {i} 次");
        r.finish(&s, None);
    }
    let late = screen("late");
    assert!(!r.reserve(&late, 100));
    assert!(!r.reserve(&late, HOUR_MS - 1));
    assert!(r.reserve(&late, HOUR_MS));
}

fn offer(text: &str, options: &[(u32, &str)]) -> crate::launch::term::PhoneOffer {
    let options = options.iter().map(|(n, label)| crate::launch::claude_screen::ClaudeOption { n: *n, label: label.to_string() }).collect();
    crate::launch::term::PhoneOffer { name: "小乙".into(), text: text.into(), complete: true, options, options_full: Vec::new(), options_typed: Vec::new(), tells_after: Vec::new(), risk: Default::default(), full_len: 0, hash: "h".into() }
}

#[test]
fn _8930_開著才問_第一次只有原文按鈕_解讀好了同一個框才帶上_登入的框不問() {
    use super::look;
    use serde_json::json;
    let all = std::sync::Mutex::new(Readings::new());
    let o = offer("Do you want?", &[(1, "Yes"), (3, "No")]);
    let mut body = json!({ "hash": "h" });
    assert_eq!(look(&all, false, &o, Some("zh-Hant"), 0, &mut body), None, "關著就不叫任何模型");
    assert_eq!(look(&all, true, &o, None, 0, &mut body), None, "名單只看顏色、沒帶語言，不叫模型");
    let asked = look(&all, true, &o, Some("zh-Hant"), 1, &mut body).expect("第一次看到要去問");
    assert_eq!((asked.text.as_str(), asked.options.len()), ("Do you want?", 2));
    assert_eq!(look(&all, true, &o, Some("zh-Hant"), 2, &mut body), None, "還在問，不再問一次");
    assert_eq!(body, json!({ "hash": "h" }));
    all.lock().unwrap().finish(&asked, Some(Reading { plain: "要不要".into(), options: vec![(1, "要".into()), (3, "不要".into())] }));
    assert_eq!(look(&all, true, &o, Some("zh-Hant"), 3, &mut body), None);
    assert_eq!(body["reading"], json!({ "plain": "要不要", "options": [{ "n": 1, "plain": "要" }, { "n": 3, "plain": "不要" }] }));
    let mut closed = json!({});
    look(&all, false, &o, Some("zh-Hant"), 4, &mut closed);
    assert_eq!(closed, json!({}), "關掉之後，已經有的解讀也不顯示");
    use crate::launch::claude_screen::{LOGIN_BUTTON, LOGIN_CODE_PHONE_TEXT, LOGIN_PHONE_TEXT};
    for (hash, text, options) in [("code", LOGIN_CODE_PHONE_TEXT, &[][..]), ("login", LOGIN_PHONE_TEXT, &[(1, LOGIN_BUTTON)][..])] {
        let mut login = offer(text, options);
        login.hash = hash.into();
        login.options_full = login.options.iter().map(|o| crate::launch::claude_screen::FullOption { n: o.n, label: o.label.clone(), kind: crate::launch::claude_screen::OptionKind::Other }).collect();
        assert_eq!(look(&all, true, &login, Some("zh-Hant"), 5, &mut closed), None, "{hash}");
    }
}

fn speaks(lang: &str) {
    let mine: Vec<&str> = include_str!("language-samples.txt").lines().filter_map(|l| l.strip_prefix(lang)?.strip_prefix(' ')).collect();
    assert!(mine.len() >= 5, "{lang}");
    for line in mine {
        let (shown, secret) = line.rsplit_once(" ⟶ ").unwrap();
        let shown = shown.replace("\\n", "\n");
        assert!(!mask(&shown).contains(secret), "{lang}：{shown}\n{}", mask(&shown));
        let sent = safe(&shown);
        assert!(!sent.as_ref().is_some_and(|s| s.contains(secret)), "{lang}：{shown}");
        assert!(sent.is_some() || shown.contains('\n'), "字表認得就遮掉再送，不是整張不送：{lang} {shown}");
    }
}

macro_rules! languages {
    ($($name:ident $lang:literal)*) => { $(#[test] fn $name() { speaks($lang); })* };
}

languages! {
    _8930_字樣_日文 "ja"
    _8930_字樣_韓文 "ko"
    _8930_字樣_西班牙文 "es"
    _8930_字樣_法文 "fr"
    _8930_字樣_德文 "de"
    _8930_字樣_葡萄牙文 "pt"
    _8930_字樣_義大利文 "it"
    _8930_字樣_俄文 "ru"
    _8930_字樣_越南文 "vi"
    _8930_字樣_泰文 "th"
    _8930_字樣_印尼文 "id"
    _8930_字樣_土耳其文 "tr"
    _8930_字樣_波蘭文 "pl"
    _8930_字樣_其他語言 "others"
}

#[test]
fn _8930_字表認不得的標籤後面接著一個值_整張不送_常見的標籤照送() {
    for shown in ["Лозунг доступа: hunter2", "Fjalëhyrja = swordfish", "Zugriffswort für Gäste: correct horse battery staple lamp", "Тайна：\n\nswordfish", "│ Чужое слово: swordfish │", "clave del servidor: swordfish", "clave del servidor: моякошка", "Лозунг: $wordfish1", "Лозунг: -swordfish", "Лозунг → hunter2", "Имя и лозунг: hunter2", "Лозунг: Correct horse Battery staple 9lamp"] {
        assert_eq!(safe(shown), None, "{shown}");
        assert_eq!(safe(&format!("Bash command\n{shown}\n❯ 1. Yes\n  2. No")), None, "{shown}");
    }
    for shown in ["Лозунг: src/main.rs", "Лозунг: https://example.com/a", "Лозунг: удалить папку", "Лозунг: 12", "Лозунг: --verbose", "Лозунг: -v", "Имя: lodash", "Новый файл: lodash", "Выберите вариант:\n❯ 1. Да\n  2. Нет", "Название: lodash", "使用者：bob", "Branch: main"] {
        assert_eq!(safe(shown).as_deref(), Some(shown), "{shown}");
    }
}
