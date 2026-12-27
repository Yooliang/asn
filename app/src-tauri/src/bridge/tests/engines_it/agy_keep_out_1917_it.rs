use super::*;

#[tokio::test]
async fn _1917_agy_開對話時帶上禁讀清單_清單裡的讀不到_一般檔照讀() {
    let d = tempfile::tempdir().unwrap();
    let home = d.path().join("home");
    for (dir, file) in [(".ssh", "id_ed25519"), (".aws", "credentials"), ("Desktop", "note.txt")] {
        std::fs::create_dir_all(home.join(dir)).unwrap();
        std::fs::write(home.join(dir).join(file), file).unwrap();
    }
    let up = home.display().to_string();
    for (execute, full) in [("allow", true), ("deny", false)] {
        for (file, readable) in [(".ssh/id_ed25519", false), (".aws/credentials", false), ("Desktop/note.txt", true)] {
            let seen = d.path().join("seen");
            let _ = std::fs::remove_file(&seen);
            let sp = seen.display().to_string();
            let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({ "permissions": { "execute": execute } }))])), &[("USERPROFILE", &up), ("FAKE_AGY_PEEKED", &sp)], "acp", &[]).await;
            h.put_pull(to_agent(1, "Gemini", &format!("@@PEEK {}", home.join(file).display()))).await;
            h.wait("有結果", |h| !h.bodies().is_empty()).await;
            let b = h.bodies().remove(0);
            assert_eq!(seen.exists(), readable, "{file}（全部放行={full}）：{b}");
            assert_eq!(b.contains("被政策拒絕"), !readable, "{file}：{b}");
        }
    }
}
