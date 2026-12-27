use super::*;

#[test]
fn 送出去的內容照桌面通知的格式_標記符號不當成格式() {
    let rgba = [1u8, 2, 3, 4];
    let v = request("小幫手", "a < b & c", Some(Icon { rgba: &rgba, width: 1, height: 1 }), 5500);
    assert_eq!(v.type_().as_str(), "(susssasa{sv}i)");
    assert_eq!(v.child_value(3).str(), Some("小幫手"));
    assert_eq!(v.child_value(4).str(), Some("a &lt; b &amp; c"));
    let hints = glib::VariantDict::new(Some(&v.child_value(6)));
    assert_eq!(hints.lookup::<bool>("suppress-sound").unwrap(), Some(true), "ASN 自己會響，桌面不要再響一次");
    assert_eq!(hints.lookup_value("image-data", None).unwrap().type_().as_str(), "(iiibiiay)");
}

#[test]
fn 按通知打開那個對話_關掉後不再認() {
    shown(|m| m.insert(7, "home/小幫手".to_string()));
    assert_eq!(on_signal("ActionInvoked", &(7u32, "default").to_variant()).as_deref(), Some("home/小幫手"));
    assert_eq!(on_signal("ActionInvoked", &(8u32, "default").to_variant()), None, "別的程式的通知不管");
    assert_eq!(on_signal("NotificationClosed", &(7u32, 1u32).to_variant()), None);
    assert_eq!(on_signal("ActionInvoked", &(7u32, "default").to_variant()), None);
}
