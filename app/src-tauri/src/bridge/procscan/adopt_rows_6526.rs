use super::*;

const ROWS: &str = include_str!("../../../../../shared/test-vectors/scanned-rows-6526.json");

fn typed(pid: u32, exe: &str, cmd: &str) -> ProcInfo {
    ProcInfo { pid, ppid: 1, exe: exe.into(), cmdline: cmd.split_whitespace().map(String::from).collect(), start_secs: None, light: false }
}

fn bare(pid: u32, exe: &str) -> ProcInfo {
    ProcInfo { pid, ppid: 1, exe: exe.into(), cmdline: vec![], start_secs: Some(1_800_000_000), light: true }
}

fn rows(procs: Vec<ProcAgent>) -> Vec<Value> {
    procs
        .iter()
        .map(|a| {
            let j = a.to_json();
            json!({ "name": j["name"], "engine": j["engine"], "kind": j["kind"], "receivable": j["receivable"] })
        })
        .collect()
}

#[test]
fn _6526_畫面判斷接手用的條目_跟掃描真的產生的一樣() {
    let windows = scan(
        &[
            typed(1234, "grok.exe", "grok --model grok-4.6"),
            typed(1235, "grok.exe", "grok -p hi"),
            typed(1236, "pi.exe", "pi --provider minimax"),
            typed(1237, "gemini.exe", "gemini"),
            typed(1238, "codex.exe", "codex"),
        ],
        999,
    );
    let mut linux = scan(&[bare(2234, "grok"), bare(2235, "grok"), bare(2236, "pi"), bare(2237, "gemini"), bare(2238, "codex")], 999);
    mark_unattended(&mut linux, &|pid| Some(pid != 2235));
    let got = json!({ "windows": rows(windows), "linux": rows(linux) });
    let want: Value = serde_json::from_str(ROWS).unwrap();
    assert_eq!(got, want, "名單條目的樣子改了：把下面貼進 shared/test-vectors/scanned-rows-6526.json，再跑 app/test/ui/grok-adopt-entry-6526.test.mjs\n{}", serde_json::to_string_pretty(&got).unwrap());
}
