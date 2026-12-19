use super::*;
use crate::launch::config::LaunchConfig;
use std::collections::HashMap;

fn cfg(allow: Vec<PathBuf>) -> LaunchConfig {
    LaunchConfig { profiles: HashMap::new(), cwd_allow: allow, max_per_hour: 6 }
}

#[test]
fn _2082_整顆磁碟沒同意不加入_同意才加入_舊清單不動() {
    assert!(is_disk_root("/"));
    assert!(!is_disk_root("/home"));
    assert!(!is_disk_root(r"\\server\share"));
    #[cfg(windows)]
    {
        assert!(is_disk_root(r"C:\"));
        assert!(is_disk_root("D:/"));
        assert!(!is_disk_root(r"C:\work"));
    }
    let data = tempfile::tempdir().unwrap();
    let root = data.path().ancestors().last().unwrap().to_string_lossy().into_owned();
    assert!(is_disk_root(&root), "{root}");
    assert!(!in_prefs_allow(data.path(), &root));
    assert!(matches!(validate_cwd(&[], &root, false), Err(CwdReject::RootNeedsConsent(_))));
    assert!(validate_cwd(&[], &root, true).is_ok());
    assert!(matches!(add_validated(data.path(), &root, false), Err(CwdReject::RootNeedsConsent(_))));
    assert!(add_to_prefs_allow(data.path(), &root).unwrap_err().contains("整顆磁碟"));
    assert!(check_prefs_write(&json!({}), &json!({ "cwdAllow": [root.clone()] })).unwrap_err().contains("整顆磁碟"));
    crate::launch::prefs::launch_prefs_set_sync(data.path(), json!({ "recentCwd": [root.clone()] })).unwrap();
    let mut c = cfg(vec![]);
    assert!(grant_local_cwd(&mut c, &root, data.path(), data.path()).unwrap_err().contains("整顆磁碟"));
    assert!(c.cwd_allow.is_empty());
    let saved = launch_prefs_get_sync(data.path()).unwrap();
    assert!(str_list(&saved, "cwdAllow").is_empty());
    let added = add_validated(data.path(), &root, true).unwrap();
    assert!(in_prefs_allow(data.path(), &root));
    assert!(matches!(add_validated(data.path(), &root, false), Err(CwdReject::Duplicate(_))));
    assert_eq!(add_to_prefs_allow(data.path(), &root), Ok(()));
    assert_eq!(check_prefs_write(&json!({ "cwdAllow": [added.clone()] }), &json!({ "cwdAllow": [added] })), Ok(()));
    grant_local_cwd(&mut c, &root, data.path(), data.path()).unwrap();
    assert_eq!(c.cwd_allow.len(), 1);
}
