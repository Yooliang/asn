use super::net::Fetch;
use super::npm_latest;
use super::verified_install::valid_version;

pub const PACKAGE: &str = "@earendil-works/pi-coding-agent";

pub fn latest_version(fetch: &dyn Fetch) -> Result<String, String> {
    npm_latest::latest_version(fetch, PACKAGE, valid_version)
}
