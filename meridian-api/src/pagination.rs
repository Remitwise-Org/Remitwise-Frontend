//! Pagination and cursor semantics.
//!
//! This module provides deterministic, scope-safe cursor-based pagination
//! for all auth collections (sessions, tokens, recovery requests).
//!
//! # Design invariants
//!
//! 1. **Deterministic ordering** — results are always ordered by
//!    `(created_at DESC, id DESC)` so the same cursor always resolves
//!    to the same position regardless of concurrent inserts.
//! 2. **Opaque, signed cursors** — cursors are versioned byte strings
//!    sealed with an HMAC-SHA256 tag derived from a server-side
//!    integrity key.  They carry no implementation details and cannot
//!    be forged or altered without the key.
//! 3. **Scope safety** — each cursor is bound to a specific subject.
//!    A cursor created for user A cannot be used to paginate user B's
//!    data.
//! 4. **Page limits** — every paginated query enforces a configurable
//!    maximum page size.  Callers cannot request unlimited pages.
//! 5. **End-of-stream** — when no more results exist,
//!    `next_cursor` is `None` and `has_more` is `false`.
//! 6. **Empty results** — an empty page returns `items: []`,
//!    `next_cursor: None`, `has_more: false`, `total_count: 0`.
//! 7. **Invalid cursors** — malformed, tampered, expired, or
//!    scope-mismatched cursors return `PaginationError`, never partial
//!    data.
//! 8. **Expiry** — every cursor embeds an issued-at timestamp.  A
//!    cursor older than the configured `max_age_secs`, or issued in
//!    the future beyond the allowed clock skew, is rejected.
//!
//! # Cursor encoding
//!
//! Cursors are encoded as:
//!
//! ```text
//! [version:u8=1][subject_len:u16 BE][subject bytes]
//! [timestamp:u64 BE][id:u64 BE][issued_at:u64 BE][tag:32 bytes]
//! ```
//!
//! `tag` is an HMAC-SHA256 of every preceding byte, keyed with the
//! server-side integrity key (`hmac` + `sha2` crates).  Verification
//! uses `hmac::Mac::verify_slice`, which compares tags in constant
//! time.  Because the tag covers the version byte, the subject, the
//! position, and the issued-at timestamp, any single-bit change to a
//! valid cursor is rejected, a cursor signed with a different key is
//! rejected, and the issued-at field cannot be rewound to extend the
//! cursor's lifetime.

use std::fmt;

use hmac::{Hmac, Mac};
use sha2::Sha256;

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

/// Default page size when the caller does not specify one.
pub const DEFAULT_PAGE_SIZE: usize = 20;

/// Maximum allowed page size.
pub const MAX_PAGE_SIZE: usize = 100;

/// Minimum allowed page size.
pub const MIN_PAGE_SIZE: usize = 1;

/// The only cursor encoding version accepted by [`Cursor::decode`].
pub const CURSOR_VERSION: u8 = 1;

/// How far into the future a cursor's issued-at timestamp may sit
/// before it is rejected (guards against skewed clocks).
pub const MAX_CLOCK_SKEW_SECS: u64 = 60;

/// Length in bytes of the HMAC-SHA256 authentication tag.
const TAG_LEN: usize = 32;

/// Maximum subject length expressible by the `u16` length prefix.
const MAX_SUBJECT_LEN: usize = u16::MAX as usize;

/// The HMAC-SHA256 keyed hasher used for cursor integrity tags.
type HmacSha256 = Hmac<Sha256>;

// ---------------------------------------------------------------------------
// Cursor
// ---------------------------------------------------------------------------

/// An opaque pagination cursor that encodes the position, scope, and
/// an HMAC-SHA256 integrity tag.
///
/// A cursor created with [`Cursor::new`] is *unsigned*: it becomes an
/// opaque token only once it is encoded with
/// [`Cursor::encode`](Cursor::encode) or sealed with
/// [`Cursor::sealed`](Cursor::sealed).  Cursors returned by
/// [`Cursor::decode`] carry the tag that was verified on decode, so
/// downstream helpers such as [`compute_page`] can re-verify them.
#[derive(Debug, Clone)]
pub struct Cursor {
    /// The subject (user id) this cursor is bound to.
    pub subject: String,
    /// The timestamp component of the position (epoch seconds).
    pub timestamp: u64,
    /// The id component of the position (for tiebreaking).
    pub id: u64,
    /// When this cursor was encoded (epoch seconds).  Checked against
    /// the caller's clock with a `max_age_secs` bound on decode.
    pub issued_at: u64,
    /// The verified HMAC-SHA256 tag for this cursor, when the cursor
    /// came from [`Cursor::decode`].  Not part of cursor equality.
    tag: Option<Vec<u8>>,
}

impl PartialEq for Cursor {
    fn eq(&self, other: &Self) -> bool {
        self.subject == other.subject
            && self.timestamp == other.timestamp
            && self.id == other.id
            && self.issued_at == other.issued_at
    }
}

impl Eq for Cursor {}

impl Cursor {
    /// Create a new (unsigned) cursor.
    pub fn new(subject: String, timestamp: u64, id: u64) -> Self {
        Self {
            subject,
            timestamp,
            id,
            issued_at: 0,
            tag: None,
        }
    }

    /// Attach an issued-at timestamp to this cursor.
    pub fn at(mut self, issued_at: u64) -> Self {
        self.issued_at = issued_at;
        self
    }

    /// Encode the cursor into an opaque, signed byte string.
    ///
    /// The encoding is `[version][subject_len][subject][timestamp][id]
    /// [issued_at][hmac-sha256 tag]`, with the tag computed over every
    /// preceding byte using `key`.
    ///
    /// # Errors
    ///
    /// Returns [`PaginationError::CursorInvalid`] if the subject is too
    /// long for the length prefix or the integrity key is unusable.
    pub fn encode(&self, key: &[u8], issued_at: u64) -> Result<Vec<u8>, PaginationError> {
        let mut buf = cursor_body(&self.subject, self.timestamp, self.id, issued_at)?;
        let tag = hmac_tag(key, &buf)?;
        buf.extend_from_slice(&tag);
        Ok(buf)
    }

    /// Decode an opaque byte string back into a cursor.
    ///
    /// The HMAC-SHA256 tag is verified in constant time before any
    /// field is trusted, then the embedded issued-at timestamp is
    /// checked against `now` with a `max_age_secs` bound.
    ///
    /// # Errors
    ///
    /// Returns [`PaginationError::Tampered`] when the tag does not
    /// verify (wrong key or altered bytes), [`PaginationError::Expired`]
    /// when the cursor is older than `max_age_secs`, and
    /// [`PaginationError::CursorInvalid`] for malformed input,
    /// unsupported versions, or issued-at values beyond the allowed
    /// clock skew.
    pub fn decode(
        data: &[u8],
        key: &[u8],
        now: u64,
        max_age_secs: u64,
    ) -> Result<Self, PaginationError> {
        // Minimum size: version (1) + subject_len (2) + empty subject
        // + timestamp (8) + id (8) + issued_at (8) + tag (32).
        if data.len() < TAG_LEN + 27 {
            return Err(PaginationError::CursorInvalid("cursor too short".into()));
        }

        let (body, tag_bytes) = data.split_at(data.len() - TAG_LEN);

        // Verify the HMAC-SHA256 tag before reading any field.
        hmac_verify(key, body, tag_bytes)?;

        let version = body[0];
        if version != CURSOR_VERSION {
            return Err(PaginationError::CursorInvalid(format!(
                "unsupported cursor version {version}"
            )));
        }

        let subject_len = u16::from_be_bytes([body[1], body[2]]) as usize;
        if body.len() < 3 + subject_len + 24 {
            return Err(PaginationError::CursorInvalid(
                "cursor data truncated".into(),
            ));
        }

        let subject = String::from_utf8(body[3..3 + subject_len].to_vec())
            .map_err(|e| PaginationError::CursorInvalid(format!("invalid utf8: {e}")))?;

        let fixed = &body[3 + subject_len..];
        let timestamp = u64::from_be_bytes(fixed[0..8].try_into().unwrap());
        let id = u64::from_be_bytes(fixed[8..16].try_into().unwrap());
        let issued_at = u64::from_be_bytes(fixed[16..24].try_into().unwrap());

        let cursor = Self {
            subject,
            timestamp,
            id,
            issued_at,
            tag: Some(tag_bytes.to_vec()),
        };
        cursor.check_freshness(now, max_age_secs)?;
        Ok(cursor)
    }

    /// Seal this cursor: encode it with `key` at its own issued-at
    /// timestamp and decode it again, yielding a signed cursor whose
    /// tag has been verified against `key`.
    ///
    /// # Errors
    ///
    /// Propagates any [`PaginationError`] from encoding or decoding.
    pub fn sealed(self, key: &[u8], now: u64, max_age_secs: u64) -> Result<Self, PaginationError> {
        let bytes = self.encode(key, self.issued_at)?;
        Cursor::decode(&bytes, key, now, max_age_secs)
    }

    /// Re-verify the stored integrity tag against `key`.
    ///
    /// # Errors
    ///
    /// Returns [`PaginationError::CursorInvalid`] when the cursor was
    /// never signed, and [`PaginationError::Tampered`] when the stored
    /// tag does not match the recomputed HMAC-SHA256 tag.
    pub fn verify_integrity(&self, key: &[u8]) -> Result<(), PaginationError> {
        let tag = self
            .tag
            .as_ref()
            .ok_or_else(|| PaginationError::CursorInvalid("cursor is not signed".into()))?;
        let body = cursor_body(&self.subject, self.timestamp, self.id, self.issued_at)?;
        hmac_verify(key, &body, tag)
    }

    /// Check that this cursor's issued-at timestamp is within
    /// `[now - max_age_secs, now + MAX_CLOCK_SKEW_SECS]`.
    ///
    /// # Errors
    ///
    /// Returns [`PaginationError::Expired`] for cursors older than
    /// `max_age_secs`, and [`PaginationError::CursorInvalid`] for
    /// issued-at values in the future beyond the allowed skew.
    pub fn check_freshness(&self, now: u64, max_age_secs: u64) -> Result<(), PaginationError> {
        if self.issued_at > now.saturating_add(MAX_CLOCK_SKEW_SECS) {
            return Err(PaginationError::CursorInvalid(format!(
                "cursor issued_at {} is in the future beyond allowed skew of {MAX_CLOCK_SKEW_SECS}s",
                self.issued_at
            )));
        }
        if now.saturating_sub(self.issued_at) > max_age_secs {
            return Err(PaginationError::Expired {
                issued_at: self.issued_at,
                now,
            });
        }
        Ok(())
    }

    /// Validate that this cursor matches the expected subject (scope safety).
    pub fn validate_scope(&self, expected_subject: &str) -> Result<(), PaginationError> {
        if self.subject != expected_subject {
            return Err(PaginationError::CursorScopeMismatch {
                expected: expected_subject.to_string(),
                actual: self.subject.clone(),
            });
        }
        Ok(())
    }
}

/// Build the signed portion of a cursor encoding (everything except the
/// HMAC-SHA256 tag).
fn cursor_body(
    subject: &str,
    timestamp: u64,
    id: u64,
    issued_at: u64,
) -> Result<Vec<u8>, PaginationError> {
    let subject_bytes = subject.as_bytes();
    if subject_bytes.len() > MAX_SUBJECT_LEN {
        return Err(PaginationError::CursorInvalid(
            "cursor subject too long".into(),
        ));
    }
    let subject_len = subject_bytes.len() as u16;

    let mut buf = Vec::with_capacity(1 + 2 + subject_bytes.len() + 8 + 8 + 8);

    // Version (1 byte).
    buf.push(CURSOR_VERSION);
    // Subject length (2 bytes, big-endian).
    buf.extend_from_slice(&subject_len.to_be_bytes());
    // Subject bytes.
    buf.extend_from_slice(subject_bytes);
    // Timestamp (8 bytes, big-endian).
    buf.extend_from_slice(&timestamp.to_be_bytes());
    // Id (8 bytes, big-endian).
    buf.extend_from_slice(&id.to_be_bytes());
    // Issued-at (8 bytes, big-endian).
    buf.extend_from_slice(&issued_at.to_be_bytes());

    Ok(buf)
}

/// Compute an HMAC-SHA256 tag over `body` keyed with `key`.
fn hmac_tag(key: &[u8], body: &[u8]) -> Result<Vec<u8>, PaginationError> {
    let mut mac = hmac_mac(key)?;
    mac.update(body);
    Ok(mac.finalize().into_bytes().to_vec())
}

/// Verify, in constant time, that `tag` is the HMAC-SHA256 of `body`
/// keyed with `key`.
fn hmac_verify(key: &[u8], body: &[u8], tag: &[u8]) -> Result<(), PaginationError> {
    let mut mac = hmac_mac(key)?;
    mac.update(body);
    mac.verify_slice(tag)
        .map_err(|_| PaginationError::Tampered("cursor integrity tag mismatch".into()))
}

/// Build the keyed hasher, rejecting unusable keys up front.
fn hmac_mac(key: &[u8]) -> Result<HmacSha256, PaginationError> {
    if key.is_empty() {
        return Err(PaginationError::CursorInvalid(
            "missing cursor integrity key".into(),
        ));
    }
    HmacSha256::new_from_slice(key)
        .map_err(|_| PaginationError::CursorInvalid("invalid cursor integrity key".into()))
}

// ---------------------------------------------------------------------------
// Cursor policy context
// ---------------------------------------------------------------------------

/// The key and clock a paginated query uses to seal and vet cursors.
///
/// Passing the key and the current time as parameters (rather than
/// reading them from globals) keeps pagination deterministic and easy
/// to test.
#[derive(Debug, Clone, Copy)]
pub struct CursorContext<'a> {
    /// HMAC-SHA256 integrity key shared by all cursor encode/decode
    /// operations in this query.
    pub key: &'a [u8],
    /// The caller's current clock, in epoch seconds.
    pub now: u64,
    /// Maximum cursor age, in seconds, accepted by this query.
    pub max_age_secs: u64,
}

impl<'a> CursorContext<'a> {
    /// Create a context from an integrity key, a clock reading, and a
    /// maximum cursor age.
    pub fn new(key: &'a [u8], now: u64, max_age_secs: u64) -> Self {
        Self {
            key,
            now,
            max_age_secs,
        }
    }
}

// ---------------------------------------------------------------------------
// Page size
// ---------------------------------------------------------------------------

/// Validate and normalize a requested page size.
///
/// Returns a page size within `[MIN_PAGE_SIZE, MAX_PAGE_SIZE]`.
/// If the input is 0 or exceeds `MAX_PAGE_SIZE`, it is clamped.
pub fn normalize_page_size(requested: usize) -> usize {
    if requested < MIN_PAGE_SIZE {
        DEFAULT_PAGE_SIZE
    } else if requested > MAX_PAGE_SIZE {
        MAX_PAGE_SIZE
    } else {
        requested
    }
}

// ---------------------------------------------------------------------------
// Page result
// ---------------------------------------------------------------------------

/// A single page of results.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Page<T> {
    /// The items in this page.
    pub items: Vec<T>,
    /// The cursor to fetch the next page.  `None` if this is the last page.
    pub next_cursor: Option<Cursor>,
    /// Whether there are more results after this page.
    pub has_more: bool,
    /// Total number of items matching the query (across all pages).
    pub total_count: usize,
}

impl<T> Page<T> {
    /// Create an empty page (no results).
    pub fn empty(_subject: &str) -> Self {
        Self {
            items: Vec::new(),
            next_cursor: None,
            has_more: false,
            total_count: 0,
        }
    }

    /// Create a page with results.
    ///
    /// If `items.len() == page_size` and there may be more results,
    /// a `next_cursor` is computed from the last item.
    pub fn new(
        items: Vec<T>,
        _page_size: usize,
        total_count: usize,
        next_cursor: Option<Cursor>,
        has_more: bool,
    ) -> Self {
        Self {
            items,
            next_cursor,
            has_more,
            total_count,
        }
    }

    /// Whether this page is empty.
    pub fn is_empty(&self) -> bool {
        self.items.is_empty()
    }

    /// Number of items in this page.
    pub fn len(&self) -> usize {
        self.items.len()
    }
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/// Errors specific to pagination.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PaginationError {
    /// The cursor is malformed, corrupted, or structurally invalid.
    CursorInvalid(String),
    /// The cursor's HMAC-SHA256 tag failed verification (wrong key or
    /// altered bytes).
    Tampered(String),
    /// The cursor's issued-at timestamp is older than the accepted
    /// maximum age.
    Expired { issued_at: u64, now: u64 },
    /// The cursor was created for a different subject (scope violation).
    CursorScopeMismatch { expected: String, actual: String },
    /// The requested page size is outside the allowed range.
    InvalidPageSize(usize),
}

impl fmt::Display for PaginationError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::CursorInvalid(msg) => write!(f, "invalid cursor: {msg}"),
            Self::Tampered(msg) => write!(f, "tampered cursor: {msg}"),
            Self::Expired { issued_at, now } => write!(
                f,
                "expired cursor: issued at {issued_at}, rejected at {now}"
            ),
            Self::CursorScopeMismatch { expected, actual } => {
                write!(
                    f,
                    "cursor scope mismatch: expected subject '{expected}', got '{actual}'"
                )
            }
            Self::InvalidPageSize(size) => {
                write!(
                    f,
                    "invalid page size {size}: must be between {MIN_PAGE_SIZE} and {MAX_PAGE_SIZE}"
                )
            }
        }
    }
}

impl std::error::Error for PaginationError {}

// ---------------------------------------------------------------------------
// Paginated query adapter
// ---------------------------------------------------------------------------

/// Trait for collections that support cursor-based pagination.
///
/// Implementations provide deterministic ordering and scope-safe,
/// signed cursor generation.
pub trait PaginatedCollection {
    /// The item type returned in pages.
    type Item: Clone;

    /// A sortable key extracted from each item for ordering.
    /// Returns `(created_at, id)`.
    fn sort_key(item: &Self::Item) -> (u64, u64);

    /// The subject (user id) that owns this collection.
    fn subject(item: &Self::Item) -> &str;

    /// Query items with cursor-based pagination.
    ///
    /// # Arguments
    ///
    /// * `subject` — only return items belonging to this subject.
    /// * `cursor` — if provided, return items *after* this position.
    /// * `page_size` — maximum number of items per page (clamped to
    ///   `[MIN_PAGE_SIZE, MAX_PAGE_SIZE]`).
    /// * `ctx` — the integrity key and clock used to vet the incoming
    ///   cursor and seal the outgoing one.
    ///
    /// # Returns
    ///
    /// A [`Page`] with items, the next cursor, and total count.
    fn query(
        &self,
        subject: &str,
        cursor: Option<&Cursor>,
        page_size: usize,
        ctx: &CursorContext<'_>,
    ) -> Result<Page<Self::Item>, PaginationError>;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/// Compute a page from a sorted slice of items.
///
/// Items must be pre-sorted in descending order by `(created_at, id)`.
/// This function applies cursor validation (scope, integrity tag, and
/// expiry relative to `ctx`), page limiting, and sealed cursor
/// generation for the next page.
pub fn compute_page<T: Clone>(
    sorted_items: &[T],
    subject: &str,
    cursor: Option<&Cursor>,
    page_size: usize,
    ctx: &CursorContext<'_>,
    sort_key: impl Fn(&T) -> (u64, u64),
) -> Result<Page<T>, PaginationError> {
    let page_size = normalize_page_size(page_size);

    // Validate the incoming cursor: scope, integrity, and freshness.
    if let Some(c) = cursor {
        c.validate_scope(subject)?;
        c.verify_integrity(ctx.key)?;
        c.check_freshness(ctx.now, ctx.max_age_secs)?;
    }

    let total_count = sorted_items.len();

    // Find the start position after the cursor.
    let start = if let Some(c) = cursor {
        // Find the first item that comes *before* the cursor position
        // (i.e., has a smaller (timestamp, id) since we sort DESC).
        sorted_items
            .iter()
            .position(|item| {
                let (ts, id) = sort_key(item);
                (ts, id) < (c.timestamp, c.id)
            })
            .unwrap_or(sorted_items.len())
    } else {
        0
    };

    // Slice the page.
    let end = std::cmp::min(start + page_size, sorted_items.len());
    let page_items: Vec<T> = sorted_items[start..end].to_vec();
    let has_more = end < sorted_items.len();

    // Generate and seal the next cursor from the last item.
    let next_cursor = if has_more {
        if let Some(last) = page_items.last() {
            let (ts, id) = sort_key(last);
            Some(
                Cursor::new(subject.to_string(), ts, id)
                    .at(ctx.now)
                    .sealed(ctx.key, ctx.now, ctx.max_age_secs)?,
            )
        } else {
            None
        }
    } else {
        None
    };

    Ok(Page::new(
        page_items,
        page_size,
        total_count,
        next_cursor,
        has_more,
    ))
}

// ---------------------------------------------------------------------------
// Base-64 encoding (minimal, for cursor serialization)
// ---------------------------------------------------------------------------

const BASE64_CHARS: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/// Encode bytes to a base-64 string.
pub fn base64_encode(data: &[u8]) -> String {
    let mut result = String::with_capacity(data.len().div_ceil(3) * 4);

    for chunk in data.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };

        let triple = (b0 << 16) | (b1 << 8) | b2;

        result.push(BASE64_CHARS[((triple >> 18) & 0x3F) as usize] as char);
        result.push(BASE64_CHARS[((triple >> 12) & 0x3F) as usize] as char);

        if chunk.len() > 1 {
            result.push(BASE64_CHARS[((triple >> 6) & 0x3F) as usize] as char);
        } else {
            result.push('=');
        }

        if chunk.len() > 2 {
            result.push(BASE64_CHARS[(triple & 0x3F) as usize] as char);
        } else {
            result.push('=');
        }
    }

    result
}

/// Decode a base-64 string to bytes.
pub fn base64_decode(input: &str) -> Result<Vec<u8>, PaginationError> {
    let input = input.trim_end_matches('=');
    let input_bytes = input.as_bytes();

    // Allow non-padded base64 lengths (valid base64 can be 0, 2, or 3 chars mod 4 after stripping padding).

    let mut result = Vec::with_capacity(input_bytes.len() * 3 / 4);

    for chunk in input_bytes.chunks(4) {
        let mut values = [0u8; 4];
        for (i, &c) in chunk.iter().enumerate() {
            values[i] = match c {
                b'A'..=b'Z' => c - b'A',
                b'a'..=b'z' => c - b'a' + 26,
                b'0'..=b'9' => c - b'0' + 52,
                b'+' => 62,
                b'/' => 63,
                _ => {
                    return Err(PaginationError::CursorInvalid(format!(
                        "invalid base64 character: {c}"
                    )))
                }
            };
        }

        let triple = ((values[0] as u32) << 18)
            | ((values[1] as u32) << 12)
            | ((values[2] as u32) << 6)
            | (values[3] as u32);

        result.push((triple >> 16) as u8);
        if chunk.len() > 2 && chunk[2] != b'=' {
            result.push((triple >> 8) as u8);
        }
        if chunk.len() > 3 && chunk[3] != b'=' {
            result.push(triple as u8);
        }
    }

    Ok(result)
}

/// Encode a cursor as a signed base-64 string (for HTTP headers,
/// query params, etc.).
///
/// # Errors
///
/// Propagates any [`PaginationError`] raised while encoding or
/// computing the HMAC-SHA256 tag.
pub fn encode_cursor_string(
    cursor: &Cursor,
    key: &[u8],
    issued_at: u64,
) -> Result<String, PaginationError> {
    Ok(base64_encode(&cursor.encode(key, issued_at)?))
}

/// Decode a base-64 string back into a cursor, verifying its
/// HMAC-SHA256 tag and expiry.
///
/// # Errors
///
/// Propagates any [`PaginationError`] raised by [`Cursor::decode`].
pub fn decode_cursor_string(
    encoded: &str,
    key: &[u8],
    now: u64,
    max_age_secs: u64,
) -> Result<Cursor, PaginationError> {
    let bytes = base64_decode(encoded)?;
    Cursor::decode(&bytes, key, now, max_age_secs)
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    const KEY_A: &[u8] = b"pagination-integrity-key-a";
    const KEY_B: &[u8] = b"pagination-integrity-key-b";
    const NOW: u64 = 1_700_000_000;
    const MAX_AGE: u64 = 3_600;

    fn ctx() -> CursorContext<'static> {
        CursorContext::new(KEY_A, NOW, MAX_AGE)
    }

    /// Encode a cursor with the reference key and clock.
    fn enc(cursor: &Cursor) -> Vec<u8> {
        cursor.encode(KEY_A, NOW).unwrap()
    }

    /// Decode cursor bytes with the reference key and clock.
    fn dec(data: &[u8]) -> Result<Cursor, PaginationError> {
        Cursor::decode(data, KEY_A, NOW, MAX_AGE)
    }

    /// Build a signed cursor (tag verified) for `compute_page` inputs.
    fn make_cursor(subject: &str, timestamp: u64, id: u64) -> Cursor {
        let raw = Cursor::new(subject.into(), timestamp, id)
            .encode(KEY_A, NOW)
            .unwrap();
        Cursor::decode(&raw, KEY_A, NOW, MAX_AGE).unwrap()
    }

    /// Deterministic xorshift64* generator for the property test.
    struct Rng(u64);

    impl Rng {
        fn next_u64(&mut self) -> u64 {
            let mut x = self.0;
            x ^= x >> 12;
            x ^= x << 25;
            x ^= x >> 27;
            self.0 = x;
            x.wrapping_mul(0x2545F4914F6CDD1D)
        }
    }

    // -- Cursor encode/decode ------------------------------------------------

    #[test]
    fn cursor_roundtrip() {
        let cursor = Cursor::new("alice".into(), 1_700_000_000, 42).at(NOW);
        let encoded = enc(&cursor);
        let decoded = dec(&encoded).unwrap();
        assert_eq!(cursor, decoded);
    }

    #[test]
    fn cursor_base64_roundtrip() {
        let cursor = Cursor::new("bob".into(), 1_700_000_000, 99).at(NOW);
        let b64 = encode_cursor_string(&cursor, KEY_A, NOW).unwrap();
        let decoded = decode_cursor_string(&b64, KEY_A, NOW, MAX_AGE).unwrap();
        assert_eq!(cursor, decoded);
    }

    #[test]
    fn cursor_decode_empty_fails() {
        assert!(Cursor::decode(&[], KEY_A, NOW, MAX_AGE).is_err());
    }

    #[test]
    fn cursor_decode_too_short_fails() {
        assert!(Cursor::decode(&[0; 10], KEY_A, NOW, MAX_AGE).is_err());
        // One byte short of the minimum signed length.
        assert!(Cursor::decode(&[0; TAG_LEN + 26], KEY_A, NOW, MAX_AGE).is_err());
    }

    #[test]
    fn cursor_decode_tampered_tag_fails() {
        let cursor = Cursor::new("alice".into(), 100, 1).at(NOW);
        let mut encoded = enc(&cursor);
        // Flip a single bit inside the HMAC tag.
        let last = encoded.len() - 1;
        encoded[last] ^= 0x01;
        assert!(matches!(dec(&encoded), Err(PaginationError::Tampered(_))));
    }

    #[test]
    fn cursor_decode_tampered_subject_fails() {
        let cursor = Cursor::new("alice".into(), 100, 1).at(NOW);
        let mut encoded = enc(&cursor);
        // Flip a single bit in the subject bytes (after the length prefix).
        encoded[3] ^= 0x01;
        assert!(matches!(dec(&encoded), Err(PaginationError::Tampered(_))));
    }

    #[test]
    fn cursor_decode_wrong_key_fails() {
        let cursor = Cursor::new("alice".into(), 100, 1).at(NOW);
        let encoded = enc(&cursor);
        assert!(matches!(
            Cursor::decode(&encoded, KEY_B, NOW, MAX_AGE),
            Err(PaginationError::Tampered(_))
        ));

        let b64 = encode_cursor_string(&cursor, KEY_A, NOW).unwrap();
        assert!(matches!(
            decode_cursor_string(&b64, KEY_B, NOW, MAX_AGE),
            Err(PaginationError::Tampered(_))
        ));
    }

    #[test]
    fn cursor_decode_single_bit_flip_anywhere_fails() {
        let cursor = Cursor::new("carol".into(), 1_234_567, 7).at(NOW);
        let encoded = enc(&cursor);
        for i in 0..encoded.len() {
            let mut tampered = encoded.clone();
            tampered[i] ^= 0x01;
            assert!(
                dec(&tampered).is_err(),
                "single-bit flip at byte {i} must be rejected"
            );
        }
    }

    #[test]
    fn cursor_expired_fails() {
        let issued_at = NOW - MAX_AGE - 1;
        let cursor = Cursor::new("alice".into(), 100, 1).at(issued_at);
        let encoded = cursor.encode(KEY_A, issued_at).unwrap();
        assert!(matches!(
            Cursor::decode(&encoded, KEY_A, NOW, MAX_AGE),
            Err(PaginationError::Expired { .. })
        ));
    }

    #[test]
    fn cursor_at_exact_max_age_passes() {
        let issued_at = NOW - MAX_AGE;
        let cursor = Cursor::new("alice".into(), 100, 1).at(issued_at);
        let encoded = cursor.encode(KEY_A, issued_at).unwrap();
        assert!(Cursor::decode(&encoded, KEY_A, NOW, MAX_AGE).is_ok());
    }

    #[test]
    fn cursor_future_issued_at_beyond_skew_fails() {
        let issued_at = NOW + MAX_CLOCK_SKEW_SECS + 1;
        let cursor = Cursor::new("alice".into(), 100, 1).at(issued_at);
        let encoded = cursor.encode(KEY_A, issued_at).unwrap();
        assert!(matches!(
            Cursor::decode(&encoded, KEY_A, NOW, MAX_AGE),
            Err(PaginationError::CursorInvalid(_))
        ));
    }

    #[test]
    fn cursor_future_issued_at_within_skew_passes() {
        let issued_at = NOW + MAX_CLOCK_SKEW_SECS;
        let cursor = Cursor::new("alice".into(), 100, 1).at(issued_at);
        let encoded = cursor.encode(KEY_A, issued_at).unwrap();
        assert!(Cursor::decode(&encoded, KEY_A, NOW, MAX_AGE).is_ok());
    }

    #[test]
    fn cursor_version_mismatch_fails() {
        let cursor = Cursor::new("alice".into(), 100, 1).at(NOW);
        let encoded = enc(&cursor);
        let body_len = encoded.len() - TAG_LEN;

        // Rewrite the version byte and re-sign with the correct key so
        // the only invalid part is the version itself.
        let mut forged = encoded;
        forged[0] = CURSOR_VERSION + 1;
        let tag = hmac_tag(KEY_A, &forged[..body_len]).unwrap();
        forged[body_len..].copy_from_slice(&tag);

        assert!(matches!(
            dec(&forged),
            Err(PaginationError::CursorInvalid(msg)) if msg.contains("version")
        ));
    }

    #[test]
    fn cursor_subject_too_long_fails() {
        let cursor = Cursor::new("a".repeat(MAX_SUBJECT_LEN + 1), 1, 1).at(NOW);
        assert!(matches!(
            cursor.encode(KEY_A, NOW),
            Err(PaginationError::CursorInvalid(_))
        ));
    }

    #[test]
    fn cursor_empty_integrity_key_fails() {
        let cursor = Cursor::new("alice".into(), 100, 1).at(NOW);
        assert!(matches!(
            cursor.encode(&[], NOW),
            Err(PaginationError::CursorInvalid(_))
        ));
        let encoded = enc(&cursor);
        assert!(matches!(
            Cursor::decode(&encoded, &[], NOW, MAX_AGE),
            Err(PaginationError::CursorInvalid(_))
        ));
    }

    #[test]
    fn cursor_unsigned_integrity_check_fails() {
        let cursor = Cursor::new("alice".into(), 100, 1).at(NOW);
        assert!(matches!(
            cursor.verify_integrity(KEY_A),
            Err(PaginationError::CursorInvalid(_))
        ));
    }

    #[test]
    fn cursor_roundtrip_property_over_random_subjects_and_ids() {
        let mut rng = Rng(0x9E3779B97F4A7C15);
        for _ in 0..256 {
            let subject_len = (rng.next_u64() % 48) as usize;
            let subject: String = (0..subject_len)
                .map(|_| {
                    let alphabet = b"abcdefghijklmnopqrstuvwxyz0123456789-_";
                    alphabet[(rng.next_u64() as usize) % alphabet.len()] as char
                })
                .collect();
            let timestamp = rng.next_u64() >> 8;
            let id = rng.next_u64() >> 8;
            // Keep the issued-at stamp inside the validity window.
            let issued_at = NOW.saturating_sub(rng.next_u64() % 300);

            let cursor = Cursor::new(subject, timestamp, id).at(issued_at);
            let encoded = cursor.encode(KEY_A, issued_at).unwrap();

            let decoded = Cursor::decode(&encoded, KEY_A, NOW, MAX_AGE).unwrap();
            assert_eq!(cursor, decoded);
            assert!(decoded.verify_integrity(KEY_A).is_ok());
            assert!(decoded.check_freshness(NOW, MAX_AGE).is_ok());
            assert!(matches!(
                Cursor::decode(&encoded, KEY_B, NOW, MAX_AGE),
                Err(PaginationError::Tampered(_))
            ));
        }
    }

    #[test]
    fn cursor_scope_validation_passes() {
        let cursor = Cursor::new("alice".into(), 100, 1).at(NOW);
        assert!(cursor.validate_scope("alice").is_ok());
    }

    #[test]
    fn cursor_scope_validation_fails() {
        let cursor = Cursor::new("alice".into(), 100, 1).at(NOW);
        let result = cursor.validate_scope("bob");
        assert!(matches!(
            result,
            Err(PaginationError::CursorScopeMismatch { .. })
        ));
    }

    // -- Page size normalization --------------------------------------------

    #[test]
    fn normalize_page_size_default() {
        assert_eq!(normalize_page_size(0), DEFAULT_PAGE_SIZE);
    }

    #[test]
    fn normalize_page_size_valid() {
        assert_eq!(normalize_page_size(50), 50);
    }

    #[test]
    fn normalize_page_size_clamped_max() {
        assert_eq!(normalize_page_size(200), MAX_PAGE_SIZE);
    }

    #[test]
    fn normalize_page_size_min_boundary() {
        assert_eq!(normalize_page_size(1), 1);
    }

    #[test]
    fn normalize_page_size_exactly_max() {
        assert_eq!(normalize_page_size(MAX_PAGE_SIZE), MAX_PAGE_SIZE);
    }

    // -- Empty page ---------------------------------------------------------

    #[test]
    fn empty_page() {
        let page: Page<String> = Page::empty("alice");
        assert!(page.is_empty());
        assert_eq!(page.len(), 0);
        assert_eq!(page.total_count, 0);
        assert!(!page.has_more);
        assert!(page.next_cursor.is_none());
    }

    // -- compute_page -------------------------------------------------------

    #[derive(Debug, Clone, PartialEq, Eq)]
    struct TestItem {
        id: u64,
        created_at: u64,
        subject: String,
    }

    fn test_sort_key(item: &TestItem) -> (u64, u64) {
        (item.created_at, item.id)
    }

    fn make_items(subject: &str, count: usize, start_ts: u64) -> Vec<TestItem> {
        (0..count)
            .map(|i| TestItem {
                id: (i + 1) as u64,
                created_at: start_ts + (i as u64),
                subject: subject.to_string(),
            })
            .collect()
    }

    #[test]
    fn compute_page_empty_collection() {
        let items: Vec<TestItem> = vec![];
        let page = compute_page(&items, "alice", None, 10, &ctx(), test_sort_key).unwrap();
        assert!(page.is_empty());
        assert!(!page.has_more);
        assert!(page.next_cursor.is_none());
    }

    #[test]
    fn compute_page_single_page() {
        let items = make_items("alice", 5, 1000);
        // Sorted DESC by (created_at, id) — reverse the creation order.
        let mut sorted = items;
        sorted.sort_by(|a, b| (b.created_at, b.id).cmp(&(a.created_at, a.id)));

        let page = compute_page(&sorted, "alice", None, 10, &ctx(), test_sort_key).unwrap();
        assert_eq!(page.len(), 5);
        assert!(!page.has_more);
        assert!(page.next_cursor.is_none());
    }

    #[test]
    fn compute_page_with_pagination() {
        let items = make_items("alice", 25, 1000);
        let mut sorted = items;
        sorted.sort_by(|a, b| (b.created_at, b.id).cmp(&(a.created_at, a.id)));

        // First page.
        let page1 = compute_page(&sorted, "alice", None, 10, &ctx(), test_sort_key).unwrap();
        assert_eq!(page1.len(), 10);
        assert!(page1.has_more);
        assert!(page1.next_cursor.is_some());

        let cursor1 = page1.next_cursor.as_ref().unwrap();

        // Second page.
        let page2 =
            compute_page(&sorted, "alice", Some(cursor1), 10, &ctx(), test_sort_key).unwrap();
        assert_eq!(page2.len(), 10);
        assert!(page2.has_more);

        let cursor2 = page2.next_cursor.as_ref().unwrap();

        // Third page (remaining 5).
        let page3 =
            compute_page(&sorted, "alice", Some(cursor2), 10, &ctx(), test_sort_key).unwrap();
        assert_eq!(page3.len(), 5);
        assert!(!page3.has_more);
        assert!(page3.next_cursor.is_none());
    }

    #[test]
    fn compute_page_exact_boundary() {
        // Exactly 20 items with page_size=10 → two pages, second has no more.
        let items = make_items("alice", 20, 1000);
        let mut sorted = items;
        sorted.sort_by(|a, b| (b.created_at, b.id).cmp(&(a.created_at, a.id)));

        let page1 = compute_page(&sorted, "alice", None, 10, &ctx(), test_sort_key).unwrap();
        assert_eq!(page1.len(), 10);
        assert!(page1.has_more);

        let cursor1 = page1.next_cursor.as_ref().unwrap();
        let page2 =
            compute_page(&sorted, "alice", Some(cursor1), 10, &ctx(), test_sort_key).unwrap();
        assert_eq!(page2.len(), 10);
        assert!(!page2.has_more);
        assert!(page2.next_cursor.is_none());
    }

    #[test]
    fn compute_page_invalid_cursor_scope_fails() {
        let items = make_items("alice", 5, 1000);
        let mut sorted = items;
        sorted.sort_by(|a, b| (b.created_at, b.id).cmp(&(a.created_at, a.id)));

        let cursor = make_cursor("bob", 1001, 2);
        let result = compute_page(&sorted, "alice", Some(&cursor), 10, &ctx(), test_sort_key);
        assert!(matches!(
            result,
            Err(PaginationError::CursorScopeMismatch { .. })
        ));
    }

    #[test]
    fn compute_page_unsigned_cursor_fails() {
        let items = make_items("alice", 5, 1000);
        let mut sorted = items;
        sorted.sort_by(|a, b| (b.created_at, b.id).cmp(&(a.created_at, a.id)));

        let cursor = Cursor::new("alice".into(), 1001, 2).at(NOW);
        let result = compute_page(&sorted, "alice", Some(&cursor), 10, &ctx(), test_sort_key);
        assert!(matches!(result, Err(PaginationError::CursorInvalid(_))));
    }

    #[test]
    fn compute_page_tampered_cursor_fails() {
        let items = make_items("alice", 5, 1000);
        let mut sorted = items;
        sorted.sort_by(|a, b| (b.created_at, b.id).cmp(&(a.created_at, a.id)));

        let mut cursor = make_cursor("alice", 1001, 2);
        // Alter the position field without re-signing: the scope still
        // matches, so the HMAC verification is what rejects it.
        cursor.timestamp = 1002;
        let result = compute_page(&sorted, "alice", Some(&cursor), 10, &ctx(), test_sort_key);
        assert!(matches!(result, Err(PaginationError::Tampered(_))));
    }

    #[test]
    fn compute_page_expired_cursor_fails() {
        let items = make_items("alice", 5, 1000);
        let mut sorted = items;
        sorted.sort_by(|a, b| (b.created_at, b.id).cmp(&(a.created_at, a.id)));

        // A cursor that was valid when issued but is now stale.
        let issued_at = NOW - MAX_AGE - 1;
        let raw = Cursor::new("alice".into(), 1001, 2)
            .at(issued_at)
            .encode(KEY_A, issued_at)
            .unwrap();
        let cursor = Cursor::decode(&raw, KEY_A, NOW - MAX_AGE - 1, MAX_AGE).unwrap();
        let result = compute_page(&sorted, "alice", Some(&cursor), 10, &ctx(), test_sort_key);
        assert!(matches!(result, Err(PaginationError::Expired { .. })));
    }

    #[test]
    fn compute_page_stale_cursor_returns_empty() {
        // Cursor at position before all items in DESC order (all items
        // have timestamps >= 1000, so a cursor at 900 means "show me
        // items after position (900, 0)" — none exist).
        let items = make_items("alice", 5, 1000);
        let mut sorted = items;
        sorted.sort_by(|a, b| (b.created_at, b.id).cmp(&(a.created_at, a.id)));

        let cursor = make_cursor("alice", 900, 0);
        let page =
            compute_page(&sorted, "alice", Some(&cursor), 10, &ctx(), test_sort_key).unwrap();
        assert!(page.is_empty());
        assert!(!page.has_more);
    }

    #[test]
    fn compute_page_page_size_one() {
        let items = make_items("alice", 3, 1000);
        let mut sorted = items;
        sorted.sort_by(|a, b| (b.created_at, b.id).cmp(&(a.created_at, a.id)));

        let page1 = compute_page(&sorted, "alice", None, 1, &ctx(), test_sort_key).unwrap();
        assert_eq!(page1.len(), 1);
        assert!(page1.has_more);

        let cursor1 = page1.next_cursor.as_ref().unwrap();
        let page2 =
            compute_page(&sorted, "alice", Some(cursor1), 1, &ctx(), test_sort_key).unwrap();
        assert_eq!(page2.len(), 1);
        assert!(page2.has_more);

        let cursor2 = page2.next_cursor.as_ref().unwrap();
        let page3 =
            compute_page(&sorted, "alice", Some(cursor2), 1, &ctx(), test_sort_key).unwrap();
        assert_eq!(page3.len(), 1);
        assert!(!page3.has_more);
    }

    #[test]
    fn compute_page_preserves_desc_order() {
        let items = make_items("alice", 10, 1000);
        let mut sorted = items;
        sorted.sort_by(|a, b| (b.created_at, b.id).cmp(&(a.created_at, a.id)));

        let page = compute_page(&sorted, "alice", None, 10, &ctx(), test_sort_key).unwrap();

        // Verify descending order within the page.
        for window in page.items.windows(2) {
            assert!(
                (window[0].created_at, window[0].id) > (window[1].created_at, window[1].id),
                "items not in descending order"
            );
        }
    }

    // -- HMAC integrity -----------------------------------------------------

    #[test]
    fn hmac_tag_is_deterministic() {
        let body = b"hello world";
        assert_eq!(
            hmac_tag(KEY_A, body).unwrap(),
            hmac_tag(KEY_A, body).unwrap()
        );
        assert_eq!(hmac_tag(KEY_A, body).unwrap().len(), TAG_LEN);
    }

    #[test]
    fn hmac_tag_differs_per_key_and_body() {
        let body = b"hello world";
        assert_ne!(
            hmac_tag(KEY_A, body).unwrap(),
            hmac_tag(KEY_B, body).unwrap()
        );
        assert_ne!(
            hmac_tag(KEY_A, b"hello").unwrap(),
            hmac_tag(KEY_A, b"world").unwrap()
        );
    }

    // -- Base64 -------------------------------------------------------------

    #[test]
    fn base64_roundtrip() {
        let data = vec![0, 1, 2, 3, 4, 5, 127, 255, 254, 253];
        let encoded = base64_encode(&data);
        let decoded = base64_decode(&encoded).unwrap();
        assert_eq!(data, decoded);
    }

    #[test]
    fn base64_empty() {
        let encoded = base64_encode(&[]);
        let decoded = base64_decode(&encoded).unwrap();
        assert!(decoded.is_empty());
    }

    #[test]
    fn base64_invalid_char_fails() {
        assert!(base64_decode("!!!").is_err());
    }

    // -- Concurrency: multiple cursors from same position --------------------

    #[test]
    fn concurrent_cursor_generation_deterministic() {
        // Two cursors from the same position produce the same encoding
        // under the same key and issued-at timestamp.
        let c1 = Cursor::new("alice".into(), 1_700_000_000, 42).at(NOW);
        let c2 = Cursor::new("alice".into(), 1_700_000_000, 42).at(NOW);
        assert_eq!(enc(&c1), enc(&c2));
    }

    #[test]
    fn different_positions_different_cursors() {
        let c1 = Cursor::new("alice".into(), 1_700_000_000, 42).at(NOW);
        let c2 = Cursor::new("alice".into(), 1_700_000_000, 43).at(NOW);
        assert_ne!(enc(&c1), enc(&c2));
    }

    #[test]
    fn different_issued_at_different_cursors() {
        let c1 = Cursor::new("alice".into(), 1_700_000_000, 42).at(NOW);
        let c2 = Cursor::new("alice".into(), 1_700_000_000, 42).at(NOW + 1);
        // Encode each cursor with its own issued-at stamp so the
        // encoding (and therefore the tag input) differs.
        assert_ne!(
            c1.encode(KEY_A, c1.issued_at).unwrap(),
            c2.encode(KEY_A, c2.issued_at).unwrap()
        );
    }

    // -- Large result set pagination -----------------------------------------

    #[test]
    fn large_result_set_full_pagination() {
        let items = make_items("alice", 250, 1000);
        let mut sorted = items;
        sorted.sort_by(|a, b| (b.created_at, b.id).cmp(&(a.created_at, a.id)));

        let mut cursor: Option<Cursor> = None;
        let mut total_fetched = 0;
        let mut pages = 0;

        loop {
            let page = compute_page(
                &sorted,
                "alice",
                cursor.as_ref(),
                MAX_PAGE_SIZE,
                &ctx(),
                test_sort_key,
            )
            .unwrap();

            total_fetched += page.len();
            pages += 1;

            if !page.has_more {
                assert!(page.next_cursor.is_none());
                break;
            }
            cursor = page.next_cursor;
        }

        assert_eq!(total_fetched, 250);
        // 250 / 100 = 2.5 → 3 pages
        assert_eq!(pages, 3);
    }

    // -- Edge case: cursor past all items in DESC order returns all ----------

    #[test]
    fn cursor_after_all_items_returns_full_page() {
        let items = make_items("alice", 3, 1000);
        let mut sorted = items;
        sorted.sort_by(|a, b| (b.created_at, b.id).cmp(&(a.created_at, a.id)));

        // Cursor with timestamp after all items — all items have
        // (ts, id) < cursor, so all qualify.
        let cursor = make_cursor("alice", 2000, 0);
        let page =
            compute_page(&sorted, "alice", Some(&cursor), 10, &ctx(), test_sort_key).unwrap();
        assert_eq!(page.len(), 3);
        assert!(!page.has_more);
        assert!(page.next_cursor.is_none());
    }

    #[test]
    fn cursor_between_items_returns_remaining() {
        let items = make_items("alice", 5, 1000);
        let mut sorted = items;
        sorted.sort_by(|a, b| (b.created_at, b.id).cmp(&(a.created_at, a.id)));

        // Cursor at item 3 (created_at=1002, id=3). In DESC order,
        // items 1001/2 and 1000/1 come after it.
        let cursor = make_cursor("alice", 1002, 3);
        let page =
            compute_page(&sorted, "alice", Some(&cursor), 10, &ctx(), test_sort_key).unwrap();
        // Should get items with (ts, id) < (1002, 3): (1001,2) and (1000,1).
        assert_eq!(page.len(), 2);
        assert!(!page.has_more);
    }

    // -- Page error display --------------------------------------------------

    #[test]
    fn pagination_error_display() {
        let e = PaginationError::CursorInvalid("test".into());
        assert!(format!("{e}").contains("test"));

        let e = PaginationError::Tampered("test".into());
        assert!(format!("{e}").contains("test"));

        let e = PaginationError::Expired {
            issued_at: NOW,
            now: NOW + 10,
        };
        assert!(format!("{e}").contains("expired cursor"));

        let e = PaginationError::CursorScopeMismatch {
            expected: "alice".into(),
            actual: "bob".into(),
        };
        let msg = format!("{e}");
        assert!(msg.contains("alice"));
        assert!(msg.contains("bob"));

        let e = PaginationError::InvalidPageSize(0);
        assert!(format!("{e}").contains("0"));
    }
}
