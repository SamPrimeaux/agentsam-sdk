//! Shared deterministic helpers for machine perception.
//!
//! Single contract for SHA-256 digest truncation and HTML literal scanning.
//! Enrichers must use these instead of private copies so edge/asset id
//! shapes and anchor evidence cannot drift between modules.

use sha2::{Digest, Sha256};

/// Full SHA-256 hex digest of `bytes`.
pub fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    format!("{:x}", hasher.finalize())
}

/// 12-hex-char digest prefix used in edge and asset ids.
///
/// Twelve hex chars (48 bits) keep bounded stdout receipts compact while
/// keeping accidental collisions out of practical reach for per-run graphs.
pub fn short_hash(s: &str) -> String {
    sha256_hex(s.as_bytes())[..12].to_string()
}

/// Scan `<a ...>` tags, returning `(href, label)` pairs.
///
/// Label text has nested tags stripped. Tags without an `href` are skipped.
/// Matching is case-sensitive on the `<a ` opener, identical to the historic
/// enrich/asset scanners this replaces.
pub fn extract_anchors(html: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let mut search = html;
    while let Some(idx) = search.find("<a ") {
        let slice = &search[idx..];
        let end = slice.find('>').unwrap_or(slice.len());
        let tag = &slice[..end];
        let href = attr_value(tag, "href").unwrap_or_default();
        let after = &slice[end.saturating_add(1)..];
        let label = if let Some(close) = after.to_ascii_lowercase().find("</a>") {
            strip_tags(&after[..close]).trim().to_string()
        } else {
            String::new()
        };
        if !href.is_empty() {
            out.push((href, label));
        }
        search = &slice[1..];
    }
    out
}

/// Collect every quoted value of attribute `name` in `html`.
///
/// The document is lowercased once — not once per match — so files with
/// many attributes stay linear instead of quadratic.
pub fn extract_attr(html: &str, name: &str) -> Vec<String> {
    let needle = format!("{name}=");
    let lower = html.to_ascii_lowercase();
    let mut out = Vec::new();
    let mut from = 0;
    while let Some(rel) = lower[from..].find(&needle) {
        let idx = from + rel + needle.len();
        if let Some(value) = quoted_value(&html[idx..]) {
            out.push(value);
        }
        from = from + rel + 1;
    }
    out
}

/// Read one attribute value from a single tag slice.
pub fn attr_value(tag: &str, name: &str) -> Option<String> {
    let needle = format!("{name}=");
    let lower = tag.to_ascii_lowercase();
    let idx = lower.find(&needle)?;
    quoted_value(&tag[idx + needle.len()..])
}

/// Parse a quoted literal at the start of `slice`.
pub fn quoted_value(slice: &str) -> Option<String> {
    let bytes = slice.as_bytes();
    if bytes.is_empty() {
        return None;
    }
    let quote = bytes[0];
    if quote == b'"' || quote == b'\'' {
        let rest = &slice[1..];
        let end = rest.find(quote as char)?;
        return Some(rest[..end].to_string());
    }
    None
}

/// Strip `<...>` tags from inline HTML, keeping text content.
pub fn strip_tags(input: &str) -> String {
    let mut out = String::new();
    let mut in_tag = false;
    for ch in input.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn short_hash_is_stable_12_hex_prefix() {
        let full = sha256_hex(b"edge");
        assert_eq!(short_hash("edge"), full[..12].to_string());
        assert!(short_hash("edge").chars().all(|c| c.is_ascii_hexdigit()));
    }

    #[test]
    fn anchors_keep_labels_and_skip_empty_href() {
        let pairs = extract_anchors(r#"<a href="/x">Hello <b>there</b></a><a>Nope</a>"#);
        assert_eq!(pairs, vec![("/x".to_string(), "Hello there".to_string())]);
    }

    #[test]
    fn attr_scan_finds_all_values_case_insensitively() {
        let html = r#"<IMG SRC="a.png"><img src='b.png'>"#;
        assert_eq!(extract_attr(html, "src"), vec!["a.png", "b.png"]);
    }
}
