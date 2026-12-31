use super::*;

const SID: &str = "01a19067-d6cf-72d2-8995-c9e714ffa73b";
const NOW: u64 = 1_800_000_000_000;

fn registered(tasks: Option<Value>) -> tempfile::TempDir {
    let home = tempfile::tempdir().unwrap();
    let dir = crate::bridge::engines::pi::windows_dir(home.path());
    std::fs::create_dir_all(&dir).unwrap();
    let mut v = json!({ "v": 1, "engine": "pi", "ext": 7, "sessionId": SID, "name": "小丙", "pid": 4001, "cwd": "D:/g", "state": "busy", "at": NOW });
    if let Some(tasks) = tasks {
        v["subagents"] = tasks;
    }
    std::fs::write(dir.join(format!("{SID}.json")), v.to_string()).unwrap();
    home
}

fn ask(home: &tempfile::TempDir, pid: u32) -> Option<Option<Vec<Running>>> {
    pi_tasks(home.path(), pid, NOW + 5_000, &|_| Some(NOW - 60_000))
}

#[test]
fn _1918_pi_正在跑的子代理一件一件列_沒有在跑就是零件() {
    let home = registered(Some(json!([{ "id": "t1-0", "name": "scout：找檔案" }, { "id": "t1-1", "name": "worker：改\n程式" }])));
    let got = ask(&home, 4001).unwrap().unwrap();
    assert_eq!(got.iter().map(|r| (r.id.as_str(), r.description.as_str())).collect::<Vec<_>>(), [("t1-0", "scout：找檔案"), ("t1-1", "worker：改 程式")]);
    assert_eq!(ask(&registered(Some(json!([]))), 4001), Some(Some(vec![])));
}

#[test]
fn _1918_舊的_pi_擴充沒有回報子代理_說看不到_不說成沒有() {
    assert_eq!(ask(&registered(None), 4001), Some(None));
    let answer = |tasks: Option<Value>| pi_answer(registered(tasks).path(), 4001, NOW + 5_000, &|_| Some(NOW - 60_000)).unwrap();
    assert_eq!(answer(None)["known"], json!(false), "畫面寫現在看不到，不寫沒有");
    let none = answer(Some(json!([])));
    assert_eq!((&none["known"], &none["count"]), (&json!(true), &json!(0)));
    let one = answer(Some(json!([{ "id": "t1", "name": "scout" }])));
    assert_eq!((&one["known"], &one["count"], &one["items"][0]["description"]), (&json!(true), &json!(1), &json!("scout")));
}

#[test]
fn _1918_不是_pi_視窗_或編號已經換成別的程式_不當成_pi() {
    let home = registered(Some(json!([])));
    assert_eq!(ask(&home, 4002), None);
    assert_eq!(pi_tasks(home.path(), 4001, NOW + 5_000, &|_| Some(NOW + 1_000)), None, "編號被後來開的程式用掉");
    assert_eq!(pi_tasks(home.path(), 4001, NOW + 5_000, &|_| None), None);
}
