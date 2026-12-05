//! OS-native locale-aware logical filename sorting.
//!
//! On Windows this uses `CompareStringEx` with `LOCALE_NAME_USER_DEFAULT`,
//! `NORM_IGNORECASE`, and `SORT_DIGITSASNUMBERS` so Chinese pinyin order
//! (e.g. `百度网盘` < `飞书` < `雷神加速器`) and natural numeric order
//! (e.g. `file2` < `file10`) match Windows File Explorer.

use std::cmp::Ordering;

#[cfg(windows)]
fn compare_windows_logical(a: &[u16], b: &[u16]) -> Ordering {
    const NORM_IGNORECASE: u32 = 0x0000_0001;
    const SORT_DIGITSASNUMBERS: u32 = 0x0000_0008;
    const CSTR_LESS_THAN: i32 = 1;
    const CSTR_GREATER_THAN: i32 = 3;

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn CompareStringEx(
            lp_locale_name: *const u16,
            dw_cmp_flags: u32,
            lp_string1: *const u16,
            cch_count1: i32,
            lp_string2: *const u16,
            cch_count2: i32,
            lp_version_information: *const std::ffi::c_void,
            lp_reserved: *const std::ffi::c_void,
            l_param: isize,
        ) -> i32;
    }

    let res = unsafe {
        CompareStringEx(
            std::ptr::null(),
            NORM_IGNORECASE | SORT_DIGITSASNUMBERS,
            a.as_ptr(),
            a.len() as i32,
            b.as_ptr(),
            b.len() as i32,
            std::ptr::null(),
            std::ptr::null(),
            0,
        )
    };
    match res {
        CSTR_LESS_THAN => Ordering::Less,
        CSTR_GREATER_THAN => Ordering::Greater,
        _ => Ordering::Equal,
    }
}

#[cfg(not(windows))]
fn compare_natural_fallback(a: &str, b: &str) -> Ordering {
    let mut ai = a.chars().peekable();
    let mut bi = b.chars().peekable();

    loop {
        match (ai.peek().copied(), bi.peek().copied()) {
            (None, None) => return Ordering::Equal,
            (None, Some(_)) => return Ordering::Less,
            (Some(_), None) => return Ordering::Greater,
            (Some(ac), Some(bc)) if ac.is_ascii_digit() && bc.is_ascii_digit() => {
                let mut an = String::new();
                while let Some(&c) = ai.peek() {
                    if c.is_ascii_digit() {
                        an.push(c);
                        ai.next();
                    } else {
                        break;
                    }
                }
                let mut bn = String::new();
                while let Some(&c) = bi.peek() {
                    if c.is_ascii_digit() {
                        bn.push(c);
                        bi.next();
                    } else {
                        break;
                    }
                }
                let at = an.trim_start_matches('0');
                let bt = bn.trim_start_matches('0');
                let cmp = at
                    .len()
                    .cmp(&bt.len())
                    .then_with(|| at.cmp(bt))
                    .then_with(|| an.len().cmp(&bn.len()));
                if cmp != Ordering::Equal {
                    return cmp;
                }
            }
            (Some(ac), Some(bc)) => {
                ai.next();
                bi.next();
                let al = ac.to_lowercase().next().unwrap_or(ac);
                let bl = bc.to_lowercase().next().unwrap_or(bc);
                let cmp = al.cmp(&bl);
                if cmp != Ordering::Equal {
                    return cmp;
                }
            }
        }
    }
}

/// Computes the 0-based sorted rank of each filename in `names` using OS-native
/// locale + logical number ordering.
pub fn name_sort_ranks(names: &[String]) -> Vec<u32> {
    let n = names.len();
    if n == 0 {
        return Vec::new();
    }

    let mut order: Vec<usize> = (0..n).collect();

    #[cfg(windows)]
    {
        let wide: Vec<Vec<u16>> = names.iter().map(|s| s.encode_utf16().collect()).collect();
        order.sort_by(|&a, &b| {
            compare_windows_logical(&wide[a], &wide[b]).then_with(|| names[a].cmp(&names[b]))
        });
    }

    #[cfg(not(windows))]
    {
        order.sort_by(|&a, &b| {
            compare_natural_fallback(&names[a], &names[b]).then_with(|| names[a].cmp(&names[b]))
        });
    }

    let mut ranks = vec![0u32; n];
    for (rank, &orig_idx) in order.iter().enumerate() {
        ranks[orig_idx] = rank as u32;
    }
    ranks
}
