use super::linux::{connect, get_now, map, same};
use super::StoreErr;
use std::collections::HashMap;

pub(super) fn locked_now(attrs: &[(String, String)]) -> Result<bool, StoreErr> {
    match get_now(attrs) {
        Err(StoreErr::Locked) => return Ok(true),
        Ok(Some(_)) => return Ok(false),
        r => r?,
    };
    let ss = connect()?;
    let locked = ss.get_default_collection().map_err(map)?.is_locked().map_err(map)?;
    Ok(locked)
}

pub(super) fn unlock_now(attrs: &[(String, String)]) -> Result<(), StoreErr> {
    let ss = connect()?;
    let q: HashMap<&str, &str> = attrs.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
    let found = ss.search_items(q).map_err(map)?;
    if let Some(item) = found.locked.iter().find(|i| i.get_attributes().is_ok_and(|a| same(&a, attrs))) {
        return item.unlock().map_err(map);
    }
    let c = ss.get_default_collection().map_err(map)?;
    c.unlock().map_err(map)
}
