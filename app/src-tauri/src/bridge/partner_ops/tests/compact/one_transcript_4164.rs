use super::*;

fn transcripts(r: &Rig) -> Vec<PathBuf> {
    crate::launch::resume::transcript_files(r.projects.clone(), "sid-220", None).collect()
}

#[test]
fn _4164_共用假資料加上壓縮紀錄後_同一個對話編號只有一份對話檔() {
    let r = rig(Opt::default());
    write_compacts(&r, 3);
    let found = transcripts(&r);
    assert_eq!(found.len(), 1, "同名對話檔不只一份，找到哪份要看資料夾順序：{found:?}");
    assert_eq!(find_transcript(&r.projects, "sid-220").map(|(p, _)| p), found.first().cloned());
}

#[test]
fn _4164_共用假資料加上前任對話紀錄後_同一個對話編號只有一份對話檔() {
    let r = rig(Opt::default());
    let f = write_old_transcript(&r);
    assert_eq!(transcripts(&r), vec![f]);
}
