#[test]
fn _4399_照片帶拍攝資訊被退回_電腦版與命令列都講白話() {
    let msg = "attach_commit HTTP 400 has_metadata";
    for said in [crate::attach::explain(msg), crate::cli::upload::explain_upload_error(msg)] {
        assert!(said.contains("拍攝位置"), "{said}");
        assert!(!said.contains("has_metadata"), "{said}");
    }
    let msg = "attach_commit HTTP 500 storage_unavailable";
    for said in [crate::attach::explain(msg), crate::cli::upload::explain_upload_error(msg)] {
        assert!(said.contains("再試一次") && !said.contains("storage_unavailable"), "{said}");
    }
}
