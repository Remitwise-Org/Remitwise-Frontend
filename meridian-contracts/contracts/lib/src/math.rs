//! Checked arithmetic and time helpers for Stellar Insured smart contracts.
//!
//! Every monetary, vote-weight, counter, and timestamp computation across the
//! workspace should route through these helpers so overflows, underflows,
//! division by zero, and non-positive inputs surface as typed contract errors
//! rather than silently wrapping.

/// Number of seconds in a single calendar day.
pub const SECONDS_PER_DAY: u64 = 86_400;

/// Typed arithmetic error returned by checked math helpers.
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
pub enum MathError {
    /// Result exceeded the representable upper bound (or `i128::MIN / -1`).
    Overflow,
    /// Result fell below the representable lower bound.
    Underflow,
    /// Attempted division by zero.
    DivisionByZero,
    /// Input value was zero or negative where a strictly positive value is required.
    NonPositive,
}

/// Validates that an `i128` amount or weight is strictly positive (`> 0`).
#[inline]
pub fn require_positive_i128(value: i128) -> Result<i128, MathError> {
    if value <= 0 {
        Err(MathError::NonPositive)
    } else {
        Ok(value)
    }
}

/// Checked `i128` addition returning [`MathError::Overflow`] or [`MathError::Underflow`].
#[inline]
pub fn checked_add_i128(a: i128, b: i128) -> Result<i128, MathError> {
    a.checked_add(b).ok_or(if b < 0 {
        MathError::Underflow
    } else {
        MathError::Overflow
    })
}

/// Checked `i128` subtraction returning [`MathError::Underflow`] or [`MathError::Overflow`].
#[inline]
pub fn checked_sub_i128(a: i128, b: i128) -> Result<i128, MathError> {
    a.checked_sub(b).ok_or(if b < 0 {
        MathError::Overflow
    } else {
        MathError::Underflow
    })
}

/// Checked `i128` multiplication returning [`MathError::Overflow`].
#[inline]
pub fn checked_mul_i128(a: i128, b: i128) -> Result<i128, MathError> {
    a.checked_mul(b).ok_or(MathError::Overflow)
}

/// Checked `i128` division returning [`MathError::DivisionByZero`] or [`MathError::Overflow`].
#[inline]
pub fn checked_div_i128(a: i128, b: i128) -> Result<i128, MathError> {
    if b == 0 {
        return Err(MathError::DivisionByZero);
    }
    a.checked_div(b).ok_or(MathError::Overflow)
}

/// Checked multiply-then-divide `(a * b) / denom` on `i128`.
///
/// Rejects `denom == 0` with [`MathError::DivisionByZero`] and any intermediate
/// or division overflow with [`MathError::Overflow`].
#[inline]
pub fn checked_mul_div(a: i128, b: i128, denom: i128) -> Result<i128, MathError> {
    if denom == 0 {
        return Err(MathError::DivisionByZero);
    }
    let product = checked_mul_i128(a, b)?;
    checked_div_i128(product, denom)
}

/// Checked `u64` addition for timestamps, durations, and counters.
#[inline]
pub fn checked_add_u64(a: u64, b: u64) -> Result<u64, MathError> {
    a.checked_add(b).ok_or(MathError::Overflow)
}

/// Checked `u64` subtraction for timestamps and durations.
#[inline]
pub fn checked_sub_u64(a: u64, b: u64) -> Result<u64, MathError> {
    a.checked_sub(b).ok_or(MathError::Underflow)
}

/// Checked `u64` multiplication for time unit conversions.
#[inline]
pub fn checked_mul_u64(a: u64, b: u64) -> Result<u64, MathError> {
    a.checked_mul(b).ok_or(MathError::Overflow)
}

/// Converts a duration in days (`u32`) into seconds (`u64`) using checked multiplication.
#[inline]
pub fn checked_days_to_seconds(days: u32) -> Result<u64, MathError> {
    checked_mul_u64(u64::from(days), SECONDS_PER_DAY)
}

/// Computes `start_time + duration_days * 86_400` without wrapping.
#[inline]
pub fn checked_add_days(start_time: u64, duration_days: u32) -> Result<u64, MathError> {
    let duration_secs = checked_days_to_seconds(duration_days)?;
    checked_add_u64(start_time, duration_secs)
}

/// Checked `u32` addition for durations and counters.
#[inline]
pub fn checked_add_u32(a: u32, b: u32) -> Result<u32, MathError> {
    a.checked_add(b).ok_or(MathError::Overflow)
}

/// Checked increment (`n + 1`) for `u64` counters and nonces.
#[inline]
pub fn checked_inc_u64(n: u64) -> Result<u64, MathError> {
    checked_add_u64(n, 1)
}

/// Checked increment (`n + 1`) for `u32` counters.
#[inline]
pub fn checked_inc_u32(n: u32) -> Result<u32, MathError> {
    checked_add_u32(n, 1)
}

#[cfg(test)]
mod tests {
    extern crate std;
    use super::*;
    use proptest::prelude::*;
    use std::format;

    #[test]
    fn require_positive_rejects_zero_and_negative() {
        assert_eq!(require_positive_i128(0), Err(MathError::NonPositive));
        assert_eq!(require_positive_i128(-1), Err(MathError::NonPositive));
        assert_eq!(
            require_positive_i128(i128::MIN),
            Err(MathError::NonPositive)
        );
        assert_eq!(require_positive_i128(1), Ok(1));
        assert_eq!(require_positive_i128(i128::MAX), Ok(i128::MAX));
    }

    #[test]
    fn checked_add_sub_i128_boundaries() {
        assert_eq!(checked_add_i128(i128::MAX, 1), Err(MathError::Overflow));
        assert_eq!(checked_add_i128(i128::MIN, -1), Err(MathError::Underflow));
        assert_eq!(checked_add_i128(i128::MAX, 0), Ok(i128::MAX));
        assert_eq!(checked_add_i128(i128::MIN, 0), Ok(i128::MIN));

        assert_eq!(checked_sub_i128(i128::MIN, 1), Err(MathError::Underflow));
        assert_eq!(checked_sub_i128(i128::MAX, -1), Err(MathError::Overflow));
        assert_eq!(checked_sub_i128(0, i128::MIN), Err(MathError::Overflow));
        assert_eq!(checked_sub_i128(i128::MAX, i128::MAX), Ok(0));
    }

    #[test]
    fn checked_mul_div_boundaries() {
        assert_eq!(checked_mul_div(100, 50, 0), Err(MathError::DivisionByZero));
        assert_eq!(
            checked_mul_div(i128::MAX, 2, 2),
            Err(MathError::Overflow)
        );
        assert_eq!(
            checked_mul_div(i128::MIN, 1, -1),
            Err(MathError::Overflow)
        );
        assert_eq!(checked_mul_div(1_000, 100, 10_000), Ok(10));
        assert_eq!(checked_mul_div(0, i128::MAX, 1), Ok(0));
    }

    #[test]
    fn checked_u64_and_time_boundaries() {
        assert_eq!(checked_add_u64(u64::MAX, 1), Err(MathError::Overflow));
        assert_eq!(checked_sub_u64(0, 1), Err(MathError::Underflow));
        assert_eq!(checked_mul_u64(u64::MAX, 2), Err(MathError::Overflow));
        assert_eq!(
            checked_days_to_seconds(u32::MAX),
            Ok(u64::from(u32::MAX) * SECONDS_PER_DAY)
        );
        assert_eq!(checked_add_days(u64::MAX, 1), Err(MathError::Overflow));
        assert_eq!(checked_add_days(u64::MAX, 0), Ok(u64::MAX));
        assert_eq!(checked_add_u32(u32::MAX, 1), Err(MathError::Overflow));
        assert_eq!(checked_inc_u64(u64::MAX), Err(MathError::Overflow));
        assert_eq!(checked_inc_u32(u32::MAX), Err(MathError::Overflow));
    }

    proptest! {
        #![proptest_config(ProptestConfig::with_cases(512))]

        #[test]
        fn prop_checked_add_i128_matches_stdlib(a in any::<i128>(), b in any::<i128>()) {
            match a.checked_add(b) {
                Some(expected) => prop_assert_eq!(checked_add_i128(a, b), Ok(expected)),
                None => prop_assert!(matches!(
                    checked_add_i128(a, b),
                    Err(MathError::Overflow | MathError::Underflow)
                )),
            }
        }

        #[test]
        fn prop_checked_sub_i128_matches_stdlib(a in any::<i128>(), b in any::<i128>()) {
            match a.checked_sub(b) {
                Some(expected) => prop_assert_eq!(checked_sub_i128(a, b), Ok(expected)),
                None => prop_assert!(matches!(
                    checked_sub_i128(a, b),
                    Err(MathError::Overflow | MathError::Underflow)
                )),
            }
        }

        #[test]
        fn prop_checked_add_sub_roundtrip(
            a in -1_000_000_000_000i128..=1_000_000_000_000i128,
            b in -1_000_000_000_000i128..=1_000_000_000_000i128,
        ) {
            let sum = checked_add_i128(a, b).unwrap();
            prop_assert_eq!(checked_sub_i128(sum, b), Ok(a));
        }

        #[test]
        fn prop_checked_mul_div_matches_stdlib(
            a in any::<i128>(),
            b in any::<i128>(),
            denom in any::<i128>(),
        ) {
            if denom == 0 {
                prop_assert_eq!(checked_mul_div(a, b, denom), Err(MathError::DivisionByZero));
            } else {
                match a.checked_mul(b).and_then(|p| p.checked_div(denom)) {
                    Some(expected) => prop_assert_eq!(checked_mul_div(a, b, denom), Ok(expected)),
                    None => prop_assert_eq!(checked_mul_div(a, b, denom), Err(MathError::Overflow)),
                }
            }
        }

        #[test]
        fn prop_checked_add_days_never_wraps(start in any::<u64>(), days in any::<u32>()) {
            let secs = u64::from(days) * SECONDS_PER_DAY;
            match start.checked_add(secs) {
                Some(expected) => {
                    let res = checked_add_days(start, days).unwrap();
                    prop_assert_eq!(res, expected);
                    prop_assert!(res >= start);
                }
                None => {
                    prop_assert_eq!(checked_add_days(start, days), Err(MathError::Overflow));
                }
            }
        }

        #[test]
        fn prop_checked_u64_add_sub_matches_stdlib(a in any::<u64>(), b in any::<u64>()) {
            match a.checked_add(b) {
                Some(expected) => prop_assert_eq!(checked_add_u64(a, b), Ok(expected)),
                None => prop_assert_eq!(checked_add_u64(a, b), Err(MathError::Overflow)),
            }
            match a.checked_sub(b) {
                Some(expected) => prop_assert_eq!(checked_sub_u64(a, b), Ok(expected)),
                None => prop_assert_eq!(checked_sub_u64(a, b), Err(MathError::Underflow)),
            }
        }

        #[test]
        fn prop_require_positive_partition(v in any::<i128>()) {
            if v > 0 {
                prop_assert_eq!(require_positive_i128(v), Ok(v));
            } else {
                prop_assert_eq!(require_positive_i128(v), Err(MathError::NonPositive));
            }
        }
    }
}
