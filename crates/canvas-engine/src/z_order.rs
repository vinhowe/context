//! Bounded lexicographic `z_order` allocator (`z_after` / `z_before`).
//!
//! Replaces ad-hoc string concatenation (`format!("{max}z{seq:06}")` / `format!("0{min}")`) with
//! fixed-width base-62 in-place counters (`62^6 ≈ 56.8B` steps per prefix) and minimal-prefix
//! promotion so keys stay strictly monotonic in UTF-8 byte order while remaining `O(1)` length —
//! and immediately collapsing legacy bloated keys back down to ~8 bytes on the next insert.

const BASE62: &[u8; 62] = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const COUNTER_LEN: usize = 6;
const MAX_INLINE_LEN: usize = 24;

fn b62_index(b: u8) -> Option<usize> {
    match b {
        b'0'..=b'9' => Some(usize::from(b - b'0')),
        b'A'..=b'Z' => Some(10 + usize::from(b - b'A')),
        b'a'..=b'z' => Some(36 + usize::from(b - b'a')),
        _ => None,
    }
}

fn next_b62(b: u8) -> Option<u8> {
    BASE62.iter().copied().find(|&c| c > b)
}

fn step_b62_tail(s: &str, forward: bool) -> Option<String> {
    if !s.is_ascii() || s.len() <= COUNTER_LEN {
        return None;
    }
    let split = s.len().checked_sub(COUNTER_LEN)?;
    let prefix = s.get(..split)?;
    let tail = s.as_bytes().get(split..)?;
    let mut digits = [0_usize; COUNTER_LEN];
    for (slot, &b) in digits.iter_mut().zip(tail.iter()) {
        *slot = b62_index(b)?;
    }

    let mut carry = true;
    for d in digits.iter_mut().rev() {
        if !carry {
            break;
        }
        if forward {
            if *d + 1 < BASE62.len() {
                *d += 1;
                carry = false;
            } else {
                *d = 0;
            }
        } else if *d > 0 {
            *d -= 1;
            carry = false;
        } else {
            *d = BASE62.len() - 1;
        }
    }
    if carry {
        return None;
    }

    let mut out = String::with_capacity(s.len());
    out.push_str(prefix);
    for d in digits {
        out.push(char::from(*BASE62.get(d)?));
    }
    Some(out)
}

/// Allocate a `z_order` strictly greater than `max_z` (in UTF-8 byte order) with bounded length.
#[must_use]
pub fn z_after(max_z: Option<&str>, seq: u64) -> String {
    let cand = format!("a{seq:06}");
    let Some(m) = max_z else {
        return cand;
    };
    if m < cand.as_str() {
        return cand;
    }
    if m.len() <= MAX_INLINE_LEN
        && let Some(next) = step_b62_tail(m, true)
    {
        return next;
    }
    let bytes = m.as_bytes();
    let scan_limit = bytes.len().min(MAX_INLINE_LEN);
    for i in 0..scan_limit {
        let Some(&b) = bytes.get(i) else {
            break;
        };
        if !b.is_ascii() {
            break;
        }
        if let Some(bumped) = next_b62(b)
            && let Some(head) = m.get(..i)
        {
            return format!("{head}{}000000", char::from(bumped));
        }
    }
    format!("{m}000000")
}

/// Allocate a `z_order` strictly less than `min_z` (in UTF-8 byte order) with bounded length.
#[must_use]
pub fn z_before(min_z: Option<&str>) -> String {
    let Some(m) = min_z else {
        return "0zzzzzz".to_owned();
    };
    if m.is_empty() {
        return "0zzzzzz".to_owned();
    }
    if m.len() <= MAX_INLINE_LEN
        && let Some(prev) = step_b62_tail(m, false)
    {
        return prev;
    }
    let bytes = m.as_bytes();
    let zeros = bytes.iter().take_while(|&&b| b == b'0').count();
    if bytes.get(zeros).is_some_and(|&b| b > b'0') {
        let mut out = String::with_capacity(zeros + 1 + COUNTER_LEN);
        for _ in 0..=zeros {
            out.push('0');
        }
        out.push_str("zzzzzz");
        return out;
    }
    if let Some(&first) = bytes.first()
        && first > b'!'
    {
        return format!("{}zzzzzz", char::from(first - 1));
    }
    format!("!{m}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sequential_foreground_inserts_stay_monotonic_and_bounded_even_after_zwidget() {
        let mut cur = "zwidget-mcp-1796149495372-1".to_owned();
        for seq in 1_u64..=1_500 {
            let next = z_after(Some(&cur), seq);
            assert!(
                next > cur,
                "z_after must be strictly monotonic at step {seq}: {next:?} <= {cur:?}"
            );
            assert!(
                next.len() <= 16,
                "z_after key must stay O(1) bounded, got len={} ({next:?})",
                next.len()
            );
            cur = next;
        }
    }

    #[test]
    fn legacy_bloated_z_order_heals_immediately_to_short_key() {
        let bloated = format!("zwidget-mcp-1{}", "z000001".repeat(200));
        assert!(bloated.len() > 1_300);
        let healed = z_after(Some(&bloated), 1);
        assert!(healed > bloated);
        assert_eq!(healed, "zx000000");
        assert_eq!(z_after(Some(&healed), 2), "zx000001");
    }

    #[test]
    fn handles_all_z_and_non_ascii_and_normal_a_keys() {
        assert_eq!(z_after(None, 1), "a000001");
        assert_eq!(z_after(Some("a000000z1764490123456000000"), 1), "a000001");

        let after_all_z = z_after(Some("zzzz"), 1);
        assert!(after_all_z.as_str() > "zzzz");
        let after_all_z2 = z_after(Some(&after_all_z), 2);
        assert!(after_all_z2 > after_all_z);
        assert_eq!(after_all_z2.len(), after_all_z.len());

        let after_overflow = z_after(Some("zxzzzzzz"), 1);
        assert!(after_overflow.as_str() > "zxzzzzzz");
        assert_eq!(after_overflow, "zy000000");

        let after_utf8 = z_after(Some("αbeta"), 1);
        assert!(after_utf8.as_str() > "αbeta");
    }

    #[test]
    fn sequential_background_inserts_stay_strictly_decreasing_and_bounded() {
        let mut cur = "a000001".to_owned();
        for step in 1..=1_500 {
            let prev = z_before(Some(&cur));
            assert!(
                prev < cur,
                "z_before must be strictly decreasing at step {step}: {prev:?} >= {cur:?}"
            );
            assert!(
                prev.len() <= 16,
                "z_before key must stay O(1) bounded, got len={} ({prev:?})",
                prev.len()
            );
            cur = prev;
        }

        let before_zeros = z_before(Some("0000000"));
        assert!(before_zeros.as_str() < "0000000");
        assert_eq!(before_zeros.len(), 7);
    }
}
