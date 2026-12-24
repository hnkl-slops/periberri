//! Rules about which addresses a request may reach, and how.

use std::{
    collections::HashMap,
    sync::Mutex,
    time::{Duration, Instant},
};

use hyper::{HeaderMap, header::STRICT_TRANSPORT_SECURITY};
use url::{Host, Url};

use super::lock;

/// Ports of other protocols, from "Port blocking" in the Fetch Standard.
const BAD_PORTS: [u16; 83] = [
    0, 1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102, 103, 104, 109,
    110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531,
    532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060,
    5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080,
];

pub fn has_bad_port(url: &Url) -> bool {
    url.port().is_some_and(|port| BAD_PORTS.contains(&port))
}

pub fn is_same_origin(a: &Url, b: &Url) -> bool {
    a.origin() == b.origin()
}

/// Whether nobody on the way can read or change what is sent.
pub fn is_trustworthy(url: &Url) -> bool {
    url.scheme() == "https"
        || match url.host() {
            Some(Host::Domain(name)) => name == "localhost" || name.ends_with(".localhost"),
            Some(Host::Ipv4(address)) => address.is_loopback(),
            Some(Host::Ipv6(address)) => address.is_loopback(),
            None => false,
        }
}

struct SecureHost {
    until: Instant,
    with_subdomains: bool,
}

/// Hosts that asked for HTTPS only, with `Strict-Transport-Security`.
static SECURE_HOSTS: Mutex<Option<HashMap<String, SecureHost>>> = Mutex::new(None);

/// Remembers what a response over HTTPS says about its host.
pub fn remember_secure_host(url: &Url, headers: &HeaderMap) {
    let (Some(Host::Domain(host)), "https") = (url.host(), url.scheme()) else { return };
    let Some(value) = headers.get(STRICT_TRANSPORT_SECURITY).and_then(|value| value.to_str().ok()) else { return };
    let mut max_age = None;
    let mut with_subdomains = false;
    for directive in value.split(';') {
        let (name, value) = directive.split_once('=').unwrap_or((directive, ""));
        match name.trim().to_ascii_lowercase().as_str() {
            "max-age" => max_age = value.trim().trim_matches('"').parse::<u64>().ok(),
            "includesubdomains" => with_subdomains = true,
            _ => {}
        }
    }
    let Some(max_age) = max_age else { return };
    let mut hosts = lock(&SECURE_HOSTS);
    let hosts = hosts.get_or_insert_default();
    match Instant::now().checked_add(Duration::from_secs(max_age)) {
        Some(until) if max_age > 0 => {
            hosts.insert(host.to_owned(), SecureHost { until, with_subdomains });
        }
        _ => {
            hosts.remove(host);
        }
    }
}

/// Changes `http` to `https` for a host that asked for it.
pub fn upgrade_to_https(url: &mut Url) {
    let ("http", Some(Host::Domain(host))) = (url.scheme(), url.host()) else { return };
    let is_known = lock(&SECURE_HOSTS).as_ref().is_some_and(|hosts| {
        hosts.iter().any(|(known, entry)| {
            entry.until > Instant::now()
                && (host == known
                    || entry.with_subdomains
                        && host.strip_suffix(known.as_str()).is_some_and(|subdomain| subdomain.ends_with('.')))
        })
    });
    if is_known {
        url.set_scheme("https").expect("both schemes belong to the web");
    }
}

#[cfg(test)]
mod tests {
    use hyper::header::HeaderValue;

    use super::*;

    #[test]
    fn upgrades_the_hosts_that_asked_for_https() {
        let answer = |url: &str, value: &'static str| {
            let headers = HeaderMap::from_iter([(STRICT_TRANSPORT_SECURITY, HeaderValue::from_static(value))]);
            remember_secure_host(&Url::parse(url).unwrap(), &headers);
        };
        let upgraded = |url: &str| {
            let mut url = Url::parse(url).unwrap();
            upgrade_to_https(&mut url);
            url.to_string()
        };
        answer("https://all.hsts.test/", "max-age=100; includeSubDomains");
        answer("https://one.hsts.test/", "max-age=\"100\"");
        answer("http://plain.hsts.test/", "max-age=100");
        assert_eq!(upgraded("http://all.hsts.test/a"), "https://all.hsts.test/a");
        assert_eq!(upgraded("http://sub.all.hsts.test/"), "https://sub.all.hsts.test/");
        assert_eq!(upgraded("http://notall.hsts.test/"), "http://notall.hsts.test/");
        assert_eq!(upgraded("http://sub.one.hsts.test/"), "http://sub.one.hsts.test/");
        assert_eq!(upgraded("http://plain.hsts.test/"), "http://plain.hsts.test/");
        answer("https://one.hsts.test/", "max-age=0");
        assert_eq!(upgraded("http://one.hsts.test/"), "http://one.hsts.test/");
    }

    #[test]
    fn knows_the_ports_and_addresses_to_be_careful_with() {
        let parse = |url: &str| Url::parse(url).unwrap();
        assert!(has_bad_port(&parse("http://a.test:6667/")));
        assert!(!has_bad_port(&parse("http://a.test:8080/")) && !has_bad_port(&parse("https://a.test/")));
        for url in ["https://a.test/", "http://localhost/", "http://a.localhost/", "http://127.1.2.3/", "http://[::1]/"] {
            assert!(is_trustworthy(&parse(url)), "{url}");
        }
        assert!(!is_trustworthy(&parse("http://192.168.0.1/")) && !is_trustworthy(&parse("http://localhost.test/")));
    }
}
