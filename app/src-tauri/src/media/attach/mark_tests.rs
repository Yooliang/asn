//! 另存新檔寫好之後，把最終路徑的檔案標記為網路下載（`download_mark`，只有 Windows 真的寫）：對本機假伺服器走完整的 `save_as`。
//! 假伺服器與小工具（`serve`、`relay_at`、`ID`）用 tests.rs 的；標記本身的讀寫與判讀測試在 `media/download_mark/tests.rs`。
use super::tests::{relay_at, serve, ID};
use super::*;
use std::sync::{Arc, Mutex};

const PDF: &[u8] = b"%PDF-1.7\nhello";

/// 對假伺服器另存一個 pdf 附件：`chosen` 是對話框的回答（None＝按取消）
async fn save_pdf(chosen: Option<PathBuf>) -> Result<Option<PathBuf>, String> {
    let port_cell = Arc::new(Mutex::new(0u16));
    let pc = port_cell.clone();
    let (port, _) = serve(move |r, _| {
        let port = *pc.lock().unwrap();
        if r.path.starts_with("/storage/dl") {
            return (200, PDF.to_vec(), "application/octet-stream");
        }
        (200, format!(r#"{{"url":"http://127.0.0.1:{port}/storage/dl","name":"a.pdf","mime":"application/pdf","bytes":{}}}"#, PDF.len()).into_bytes(), "application/json")
    });
    *port_cell.lock().unwrap() = port;
    save_as(None, &relay_at(port), &reqwest::Client::new(), ID, "a.pdf", move |_, _| chosen).await
}

#[tokio::test]
async fn 另存_寫好之後標記的是最終路徑_不是對話框選的路徑() {
    let dir = tempfile::tempdir().unwrap();
    let chosen = dir.path().join("x.exe"); // 最終路徑會被補成 x.exe.pdf
    let p = save_pdf(Some(chosen.clone())).await.unwrap().unwrap();
    assert_eq!(p.file_name().unwrap(), "x.exe.pdf");
    assert_eq!(std::fs::read(&p).unwrap(), PDF);
    #[cfg(windows)]
    {
        assert!(crate::download_mark::has_mark(&p), "最終路徑的檔案已標記為網路下載");
        assert!(!chosen.exists() && !crate::download_mark::stream_path(&chosen).unwrap().exists(), "對話框選的那個路徑沒被碰：沒有憑空多出檔或流");
    }
    #[cfg(not(windows))]
    assert!(!crate::download_mark::has_mark(&p), "非 Windows 沒有標記可言");
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1, "資料夾裡只有存好的那一個檔");
}

#[tokio::test]
async fn 另存_按取消或寫檔失敗_都不留標記_也不多出檔() {
    let dir = tempfile::tempdir().unwrap();
    assert_eq!(save_pdf(None).await, Ok(None), "按取消");
    let missing_dir = dir.path().join("沒有這個資料夾").join("a.pdf");
    let e = save_pdf(Some(missing_dir.clone())).await.unwrap_err();
    assert_eq!(e, "存檔失敗：請換一個位置再試一次");
    assert!(!missing_dir.exists() && !missing_dir.parent().unwrap().exists());
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0, "什麼都沒多出來");
}

#[tokio::test]
async fn 另存_覆蓋存同一個路徑_標記補回來() {
    let dir = tempfile::tempdir().unwrap();
    let chosen = dir.path().join("報告.pdf");
    let first = save_pdf(Some(chosen.clone())).await.unwrap().unwrap();
    assert_eq!(first, chosen);
    #[cfg(windows)]
    {
        assert!(crate::download_mark::has_mark(&chosen));
        std::fs::remove_file(crate::download_mark::stream_path(&chosen).unwrap()).unwrap(); // 模擬標記被拿掉
        assert!(!crate::download_mark::has_mark(&chosen));
    }
    let again = save_pdf(Some(chosen.clone())).await.unwrap().unwrap();
    assert_eq!(again, chosen);
    #[cfg(windows)]
    assert!(crate::download_mark::has_mark(&chosen), "覆蓋存檔之後又標記回來");
    assert_eq!(std::fs::read(&chosen).unwrap(), PDF);
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
}

#[test]
fn 存不進去時講得出下一步() {
    use std::io::ErrorKind::*;
    assert_eq!(save_failed(StorageFull), "存檔失敗：空間不夠，清出空間或換一個位置再存");
    for kind in [PermissionDenied, ReadOnlyFilesystem] {
        assert_eq!(save_failed(kind), "存檔失敗：這個位置不能存，換一個位置再試");
    }
    assert_eq!(save_failed(Other), "存檔失敗：請換一個位置再試一次");
}

#[cfg(unix)]
#[tokio::test]
async fn 蓋掉舊檔_整份寫好才換上_中途失敗舊的還在() {
    use std::io::Read;
    let dir = tempfile::tempdir().unwrap();
    let chosen = dir.path().join("報告.pdf");
    std::fs::write(&chosen, b"old").unwrap();
    let mut before = std::fs::File::open(&chosen).unwrap();
    save_pdf(Some(chosen.clone())).await.unwrap();
    let mut kept = Vec::new();
    before.read_to_end(&mut kept).unwrap();
    assert_eq!(kept, b"old", "不在舊檔上面直接寫");
    assert_eq!(std::fs::read(&chosen).unwrap(), PDF);

    let taken = dir.path().join("資料夾.pdf");
    std::fs::create_dir(&taken).unwrap();
    assert!(save_pdf(Some(taken)).await.unwrap_err().starts_with("存檔失敗："));
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 2, "沒存成不留半個檔");
}
