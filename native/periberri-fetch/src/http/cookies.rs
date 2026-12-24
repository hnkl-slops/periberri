//! The cookies of the game. They last until it ends.

use std::{cmp::Reverse, sync::Mutex};

use cookie_store::{CookieStore, RawCookie};
use hyper::{
    HeaderMap,
    header::{HeaderValue, SET_COOKIE},
};
use url::Url;

use super::{lock, origin::is_trustworthy};

static COOKIES: Mutex<Option<CookieStore>> = Mutex::new(None);

/// Applies the rules that `cookie_store` leaves out, and returns `None` for a cookie to ignore.
fn check(mut cookie: RawCookie<'static>, url: &Url) -> Option<RawCookie<'static>> {
    let is_secure = cookie.secure() == Some(true);
    if is_secure && !is_trustworthy(url) {
        return None;
    }
    let name = cookie.name().to_ascii_lowercase();
    if name.starts_with("__secure-") && !is_secure {
        return None;
    }
    if name.starts_with("__host-") && !(is_secure && cookie.domain().is_none() && cookie.path() == Some("/")) {
        return None;
    }
    // A cookie for all of `com` or `github.io` would reach servers of other people.
    if let Some(domain) = cookie.domain().map(|domain| domain.trim_start_matches('.').to_ascii_lowercase())
        && psl::suffix_str(&domain) == Some(&domain)
    {
        if url.host_str() != Some(&domain) {
            return None;
        }
        cookie.unset_domain();
    }
    Some(cookie)
}

pub fn store_cookies(url: &Url, headers: &HeaderMap) {
    let mut store = lock(&COOKIES);
    let store = store.get_or_insert_default();
    for value in headers.get_all(SET_COOKIE) {
        let value = String::from_utf8_lossy(value.as_bytes()).into_owned();
        if let Some(cookie) = RawCookie::parse(value).ok().and_then(|cookie| check(cookie, url)) {
            // This fails for a cookie of another host, which is to be ignored.
            let _ = store.insert_raw(&cookie, url);
        }
    }
}

/// The `Cookie` header of a request to `url`.
pub fn cookie_header(url: &Url) -> Option<HeaderValue> {
    let store = lock(&COOKIES);
    let mut cookies = store.as_ref()?.matches(url);
    cookies.sort_by_key(|cookie| Reverse(String::from(&cookie.path).len()));
    let pairs: Vec<String> = cookies
        .iter()
        .map(|cookie| cookie.name_value())
        .map(|(name, value)| if name.is_empty() { value.to_owned() } else { format!("{name}={value}") })
        .collect();
    if pairs.is_empty() { None } else { HeaderValue::from_bytes(pairs.join("; ").as_bytes()).ok() }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store(url: &str, cookies: &[&str]) {
        let headers = cookies.iter().map(|cookie| (SET_COOKIE, HeaderValue::from_str(cookie).unwrap())).collect();
        store_cookies(&Url::parse(url).unwrap(), &headers);
    }

    fn sent(url: &str) -> String {
        cookie_header(&Url::parse(url).unwrap()).map_or_else(String::new, |value| value.to_str().unwrap().to_owned())
    }

    #[test]
    fn returns_cookies_to_the_hosts_and_paths_they_are_for() {
        store(
            "https://game.cookies.test/play/room",
            &["a=1; Path=/", "b=2; Path=/play", "c=3; Domain=cookies.test; Path=/", "d=4; Path=/; Secure", "e=5; Path=/; Max-Age=0"],
        );
        assert_eq!(sent("https://game.cookies.test/play/x"), "b=2; a=1; d=4; c=3");
        assert_eq!(sent("http://game.cookies.test/"), "a=1; c=3");
        assert_eq!(sent("https://other.cookies.test/"), "c=3");
        store("https://game.cookies.test/", &["a=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT"]);
        assert_eq!(sent("http://game.cookies.test/"), "c=3");
    }

    #[test]
    fn ignores_cookies_that_reach_too_far() {
        store(
            "https://me.github.io/",
            &["a=1; Domain=github.io", "b=2; Domain=io", "c=3; Domain=example.com", "__Host-d=4; Path=/", "__Secure-e=5"],
        );
        store("http://plain.cookies-insecure.test/", &["f=6; Secure"]);
        assert_eq!(sent("https://me.github.io/"), "");
        assert_eq!(sent("https://plain.cookies-insecure.test/"), "");
        store("https://me.github.io/", &["__Host-d=4; Path=/; Secure"]);
        assert_eq!(sent("https://me.github.io/"), "__Host-d=4");
    }
}
