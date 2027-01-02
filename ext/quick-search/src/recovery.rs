//! A failed journal read retires just that drive. The replacement is built
//! without the corpus lock. Dropping the slot cancels its worker and also
//! makes it impossible for an old generation to publish into a new one.
use crate::{ntfs::FixedDrive, search_snapshot, volume::VolumeIndex};
use std::{
    sync::Arc,
    thread::JoinHandle,
    time::{Duration, Instant},
};

#[derive(Debug)]
pub(crate) struct Recovery {
    drive: FixedDrive,
    ticket: Arc<()>,
    job: Option<JoinHandle<Option<(VolumeIndex, u64)>>>,
    retry_at: Instant,
    failures: u32,
}

impl Recovery {
    fn retry(&mut self) {
        self.failures = self.failures.saturating_add(1);
        #[cfg(feature = "service-tests")]
        eprintln!("{} scheduling retry #{}", self.drive.root, self.failures);
        self.retry_at = Instant::now() + Duration::from_secs((1 << self.failures.min(6)).min(60));
    }
}

impl VolumeIndex {
    pub fn request_resync(&mut self) {
        if self.journal_id == 0 || self.is_resyncing() {
            return;
        }
        let drive = FixedDrive {
            root: self.root.clone(),
            is_ntfs: self.refs_serial.is_none(),
        };
        self.size_changes.reset();
        let mut slot = Self::pending_drive(drive, self.sizes_only, false);
        slot.recoveries = self.recoveries;
        *self = slot;
        self.progress_resync();
    }

    pub(crate) fn pending_drive(drive: FixedDrive, sizes_only: bool, failed: bool) -> Self {
        let mut slot = Self::new(drive.root.clone());
        slot.sizes_only = sizes_only;
        let mut state = Recovery {
            drive,
            ticket: Arc::new(()),
            job: None,
            retry_at: Instant::now(),
            failures: 0,
        };
        if failed {
            state.retry();
        }
        slot.recovery = Some(state);
        slot
    }

    pub fn progress_resync(&mut self) {
        let Some(state) = &mut self.recovery else {
            return;
        };
        if let Some(job) = &state.job {
            if !job.is_finished() {
                return;
            }
            let result = state.job.take().unwrap().join().ok().flatten();
            #[cfg(feature = "service-tests")]
            eprintln!(
                "{} rebuild ready for publication: {}",
                state.drive.root,
                result.is_some()
            );
            if let Some((mut fresh, serial)) = result
                && search_snapshot::finish_recovery(&state.drive, &mut fresh, serial).is_some()
            {
                fresh.recoveries = self.recoveries.wrapping_add(1);
                *self = fresh;
            } else {
                state.retry();
            }
            return;
        }
        if Instant::now() < state.retry_at {
            return;
        }
        let ticket = Arc::downgrade(&state.ticket);
        let drive = state.drive.clone();
        let sizes_only = self.sizes_only;
        match std::thread::Builder::new()
            .name(format!("resync-{}", drive.root))
            .spawn(move || {
                #[cfg(feature = "service-tests")]
                eprintln!("{} rebuilding, sizes only: {sizes_only}", drive.root);
                search_snapshot::rebuild(&drive, sizes_only, &|| ticket.strong_count() != 0)
            }) {
            Ok(job) => state.job = Some(job),
            Err(_) => state.retry(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reject_overwritten_replaced_or_future_cursor() {
        let j = windows::Win32::System::Ioctl::USN_JOURNAL_DATA_V0 {
            UsnJournalID: 9,
            FirstUsn: 40,
            LowestValidUsn: 50,
            NextUsn: 100,
            ..Default::default()
        };
        for (id, from) in [(9, 0), (9, 49), (9, 101), (10, 90)] {
            assert!(!crate::ntfs::covers(&j, id, from));
        }
        assert!(crate::ntfs::covers(&j, 9, 50));
        assert!(crate::ntfs::covers(&j, 9, 100));
        let wrapped = windows::Win32::System::Ioctl::USN_JOURNAL_DATA_V0 { FirstUsn: 88, ..j };
        assert!(!crate::ntfs::covers(&wrapped, 9, 87));
        assert!(crate::ntfs::covers(&wrapped, 9, 88));
    }

    #[test]
    fn failed_rebuild_is_throttled_and_dropping_slot_cancels_it() {
        let mut v = VolumeIndex::new(String::from("invalid"));
        v.journal_id = 1;
        v.live_count = 12;
        let old = v.size_changes.since(1, 7, "").cursor;
        v.request_resync();
        assert!(v.size_changes.since(1, 8, &old).reset);
        let ticket = Arc::downgrade(&v.recovery.as_ref().unwrap().ticket);
        v.request_resync();
        assert_eq!(v.live_count, 0);
        assert_eq!(ticket.strong_count(), 1);
        let start = Instant::now();
        while v.recovery.as_ref().unwrap().job.is_some() {
            v.progress_resync();
            assert!(start.elapsed() < Duration::from_secs(5));
            std::thread::yield_now();
        }
        v.progress_resync();
        let state = v.recovery.as_ref().unwrap();
        assert!(state.job.is_none());
        assert_eq!(state.failures, 1);
        drop(v);
        assert!(ticket.upgrade().is_none());
    }
}
