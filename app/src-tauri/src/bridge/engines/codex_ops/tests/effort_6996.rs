use super::*;

fn now(model: &str, effort: Option<&str>) -> TurnSettings {
    TurnSettings { model: model.into(), effort: effort.map(str::to_string) }
}

#[test]
fn issue_6996_舊的思考強度各種寫法都拿掉_別的設定一個不動() {
    let old = v(&["codex", "-c", "model_reasoning_effort=\"low\"", "-c", "a.b=1", "--config", "model_reasoning_effort=medium", "--config=model_reasoning_effort=high", "-cmodel_reasoning_effort=max", "--config=x=y", "-s", "read-only", "resume", "小乙"]);
    assert_eq!(current_effort(&old).as_deref(), Some("max"), "寫了好幾次以最後一個為準");
    assert_eq!(rewrite_args(&old, "小乙", "gpt-6-luna", Some("xhigh")), v(&["codex", "-c", "a.b=1", "--config=x=y", "-s", "read-only", "-m", "gpt-6-luna", "-c", "model_reasoning_effort=xhigh", "resume", "小乙"]));
    assert_eq!(current_effort(&v(&["codex", "-c", "model_reasoning_effort_x=low", "-c"])), None);
    assert_eq!(rewrite_args(&v(&["codex"]), "t", "m", Some("low")), v(&["codex", "-m", "m", "-c", "model_reasoning_effort=low", "resume", "t"]));
}

#[test]
fn issue_6996_只換一項時_另一項照對話裡最後在用的一起帶() {
    let args = v(&["codex", "-m", "gpt-old", "-c", "model_reasoning_effort=low", "resume", "t"]);
    let used = now("gpt-6-sol", Some("high"));
    assert_eq!(both(&args, Pick { model: "", effort: "max" }, Some(&used)).unwrap(), ("gpt-6-sol".to_string(), Some("max".to_string())));
    assert_eq!(both(&args, only("gpt-6-luna"), Some(&used)).unwrap(), ("gpt-6-luna".to_string(), Some("high".to_string())));
    assert_eq!(both(&args, only("gpt-6-luna"), None).unwrap().1.as_deref(), Some("low"), "對話裡讀不到就看命令列");
    assert_eq!(both(&v(&["codex", "resume", "t"]), only("m"), None).unwrap(), ("m".to_string(), None));
    assert!(both(&v(&["codex", "resume", "t"]), Pick { model: "", effort: "low" }, None).unwrap_err().contains("讀不到目前用的模型"));
}

#[test]
fn issue_6996_沿用的思考強度怪怪的_只換模型就不帶它() {
    let args = v(&["codex", "-c", "model_reasoning_effort=LOW", "resume", "t"]);
    let (fits, long) = ("a".repeat(16), "b".repeat(17));
    for bad in ["High;x", "", "xhigh low", long.as_str()] {
        assert_eq!(both(&args, only("m"), Some(&now("old", Some(bad)))).unwrap(), ("m".to_string(), None), "{bad}");
    }
    assert_eq!(both(&args, only("m"), None).unwrap().1, None, "命令列上寫壞的也一樣");
    assert_eq!(both(&args, only("m"), Some(&now("old", Some(&fits)))).unwrap().1, Some(fits));
}

#[test]
fn issue_6996_模型與思考強度只重開一次_兩項都對上才算成功() {
    let work = tempfile::tempdir().unwrap();
    let cwd = work.path().to_string_lossy().to_string();
    let run = |opened: &'static str| {
        let b = Book::one("小乙");
        let os = FakeOs::new(1);
        os.add(10, 0, "codex.exe", LINE);
        let plans = RefCell::new(vec![]);
        let launch = |p: &Plan| {
            plans.borrow_mut().push(p.argv.clone());
            os.add(20, 0, "codex.exe", opened);
            Ok(())
        };
        let r = swap(&os, &b, b.first(), "idle", &cwd, Pick { model: "gpt-6-luna", effort: "high" }, &launch);
        (r, plans.into_inner())
    };
    let (ok, plans) = run("codex.exe -m gpt-6-luna -c model_reasoning_effort=high resume 小乙");
    let ok = ok.unwrap();
    assert_eq!((ok["model"].as_str(), ok["effort"].as_str()), (Some("gpt-6-luna"), Some("high")));
    assert_eq!(plans.len(), 1);
    assert_eq!(plans[0][1..], v(&["-c", "check_for_update_on_startup=false", "-s", "workspace-write", "-a", "on-request", "-m", "gpt-6-luna", "-c", "model_reasoning_effort=high", "resume", "小乙"])[..]);
    for wrong in ["codex.exe -m gpt-6-luna resume 小乙", "codex.exe -m gpt-6-luna -c model_reasoning_effort=low resume 小乙"] {
        assert!(run(wrong).0.unwrap_err().contains("一直沒看到"), "{wrong}");
    }
}

#[test]
fn issue_6996_沒選東西或思考強度怪_不動視窗() {
    let b = Book::one("小乙");
    let os = FakeOs::new(1);
    os.add(10, 0, "codex.exe", LINE);
    let never = |_: &Plan| -> Result<(), String> { panic!("不該開視窗") };
    let ask = |want| swap(&os, &b, b.first(), "idle", "x", want, &never).unwrap_err();
    assert!(ask(Pick::default()).contains("沒有要換的項目"));
    assert!(ask(Pick { model: "m", effort: "High;x" }).contains("思考強度不合法"));
    assert!(os.terminated.borrow().is_empty());
}

#[test]
fn issue_6996_對話檔最後一筆的模型與思考強度() {
    use crate::bridge::engines::codex_state::read_turn_settings;
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join("r.jsonl");
    let turn = |body: &str| format!("{{\"type\":\"turn_context\",\"payload\":{body}}}\n");
    let read = |text: String| {
        std::fs::write(&f, text).unwrap();
        read_turn_settings(&f, 64, 1 << 20)
    };
    assert_eq!(read(turn(r#"{"model":"gpt-6-sol","effort":"low"}"#) + &turn(r#"{"model":"gpt-6-luna","effort":"high"}"#) + "{\"type\":\"x\"}\n"), Some(now("gpt-6-luna", Some("high"))));
    assert_eq!(read(turn(r#"{"model":"gpt-6-luna"}"#)), Some(now("gpt-6-luna", None)));
    let set = "{\"type\":\"event_msg\",\"payload\":{\"type\":\"thread_settings_applied\",\"thread_settings\":{\"model\":\"gpt-6-nova\",\"reasoning_effort\":\"xhigh\"}}}\n";
    assert_eq!(read(turn(r#"{"model":"gpt-6-luna","effort":"low"}"#) + set), Some(now("gpt-6-nova", Some("xhigh"))), "對話裡用 /model 換過、還沒問下一句");
    assert_eq!(read(set.to_string() + &turn(r#"{"model":"gpt-6-luna","effort":"low"}"#)), Some(now("gpt-6-luna", Some("low"))));
    assert_eq!(read(turn(r#"{"approval_policy":"never"}"#)), None, "沒寫型號就是不知道，不猜");
}

#[test]
fn issue_6996_自己打指令開的視窗_選項連同後面的值一起留_開場的話和接哪一段的旗標不帶() {
    let again = |line: &[&str]| rewrite_args(&v(line), "T", "M", Some("high")).join(" ");
    let end = "-m M -c model_reasoning_effort=high resume T";
    for (line, want) in [
        (vec!["codex", "resume", "--last"], format!("codex {end}")),
        (vec!["codex", "resume", "--last", "-C", "D:/x", "--all"], format!("codex -C D:/x {end}")),
        (vec!["codex", "resume", "-a", "never", "-mold", "t-old"], format!("codex -a never {end}")),
        (vec!["codex", "resume", "t-old", "--search", "-s", "read-only", "先修這個"], format!("codex --search -s read-only {end}")),
        (vec!["codex", "-p", "work", "先修這個"], format!("codex -p work {end}")),
        (vec!["codex", "--search", "--", "-先修這個"], format!("codex --search {end}")),
        (vec!["codex", "-i", "a.png", "b.png", "--no-alt-screen", "--image=c.png"], format!("codex --no-alt-screen {end}")),
        (vec!["codex", "--worktree", "fork", "t-old", "--sandbox=read-only"], format!("codex --sandbox=read-only {end}")),
        (vec!["node", "C:/x/codex.js", "resume", "t-old", "--add-dir", "D:/y"], format!("node C:/x/codex.js --add-dir D:/y {end}")),
    ] {
        assert_eq!(again(&line), want, "{line:?}");
    }
}
