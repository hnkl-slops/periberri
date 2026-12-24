//! The `Referer` header, after the Referrer Policy specification.

use hyper::{HeaderMap, header::REFERRER_POLICY};
use url::Url;

use super::origin::{is_same_origin, is_trustworthy};

/// The longest referrer that is sent with its path.
const MAX_LENGTH: usize = 4096;

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub enum ReferrerPolicy {
    NoReferrer,
    NoReferrerWhenDowngrade,
    SameOrigin,
    Origin,
    StrictOrigin,
    OriginWhenCrossOrigin,
    #[default]
    StrictOriginWhenCrossOrigin,
    UnsafeUrl,
}

impl ReferrerPolicy {
    pub fn parse(name: &str) -> Option<Self> {
        Some(match name {
            "no-referrer" => Self::NoReferrer,
            "no-referrer-when-downgrade" => Self::NoReferrerWhenDowngrade,
            "same-origin" => Self::SameOrigin,
            "origin" => Self::Origin,
            "strict-origin" => Self::StrictOrigin,
            "origin-when-cross-origin" => Self::OriginWhenCrossOrigin,
            "strict-origin-when-cross-origin" => Self::StrictOriginWhenCrossOrigin,
            "unsafe-url" => Self::UnsafeUrl,
            _ => return None,
        })
    }

    /// The policy that a redirect asks for. The last one that is known counts.
    pub fn from_headers(headers: &HeaderMap) -> Option<Self> {
        headers
            .get_all(REFERRER_POLICY)
            .iter()
            .filter_map(|value| value.to_str().ok())
            .flat_map(|value| value.split(','))
            .filter_map(|name| Self::parse(&name.trim().to_ascii_lowercase()))
            .last()
    }
}

/// What to send as `Referer` to `target`.
pub fn choose_referrer(referrer: &Url, policy: ReferrerPolicy, target: &Url) -> Option<String> {
    let origin = format!("{}/", referrer.origin().ascii_serialization());
    let mut full = referrer.clone();
    full.set_fragment(None);
    // These only fail for addresses without a host, which `Request` refuses as referrers.
    let _ = full.set_username("");
    let _ = full.set_password(None);
    let full = if full.as_str().len() > MAX_LENGTH { origin.clone() } else { full.into() };
    let is_downgrade = is_trustworthy(referrer) && !is_trustworthy(target);
    let is_same_origin = is_same_origin(referrer, target);
    match policy {
        ReferrerPolicy::NoReferrer => None,
        ReferrerPolicy::Origin => Some(origin),
        ReferrerPolicy::UnsafeUrl => Some(full),
        ReferrerPolicy::StrictOrigin => (!is_downgrade).then_some(origin),
        ReferrerPolicy::StrictOriginWhenCrossOrigin if is_same_origin => Some(full),
        ReferrerPolicy::StrictOriginWhenCrossOrigin => (!is_downgrade).then_some(origin),
        ReferrerPolicy::SameOrigin => is_same_origin.then_some(full),
        ReferrerPolicy::OriginWhenCrossOrigin => Some(if is_same_origin { full } else { origin }),
        ReferrerPolicy::NoReferrerWhenDowngrade => (!is_downgrade).then_some(full),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sends_as_much_of_the_referrer_as_the_policy_allows() {
        let referrer = Url::parse("https://user:secret@a.test/page?q=1#part").unwrap();
        let sent = |policy: &str, target: &str| {
            choose_referrer(&referrer, ReferrerPolicy::parse(policy).unwrap(), &Url::parse(target).unwrap())
        };
        let (full, origin) = (Some("https://a.test/page?q=1".to_owned()), Some("https://a.test/".to_owned()));
        let targets = ["https://a.test/x", "https://b.test/x", "http://b.test/x"];
        for (policy, expected) in [
            ("no-referrer", [&None, &None, &None]),
            ("no-referrer-when-downgrade", [&full, &full, &None]),
            ("same-origin", [&full, &None, &None]),
            ("origin", [&origin, &origin, &origin]),
            ("strict-origin", [&origin, &origin, &None]),
            ("origin-when-cross-origin", [&full, &origin, &origin]),
            ("strict-origin-when-cross-origin", [&full, &origin, &None]),
            ("unsafe-url", [&full, &full, &full]),
        ] {
            for (target, expected) in targets.iter().zip(expected) {
                assert_eq!(&sent(policy, target), expected, "{policy} to {target}");
            }
        }
    }
}
