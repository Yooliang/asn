use super::{Door, Newest, PLAIN};
use crate::agy_install::{installed_in, latest_version};

pub const DOOR: Door = Door { program: "agy", asn_copy: installed_in, newest: Some(Newest::Page(latest_version)), ..PLAIN };
