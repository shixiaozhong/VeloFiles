//! A failed journal read retires just that drive. The replacement is built
//! without the corpus lock. Dropping the slot cancels its worker and also
//! makes it impossible for an old generation to publish into a new one.
use crate::{ntfs::FixedDrive, search_snapshot, volume::VolumeIndex};
use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    thread::JoinHandle,
    time::{Duration, Instant},
};

const MAX_RECOVERY_CATCHUPS: u32 = 3;

#[derive(Debug)]
pub(crate) struct Recovery {
    drive: FixedDrive,
    ticket: Arc<()>,
    job: Option<JoinHandle<Option<(VolumeIndex, u64)>>>,
    // ReFS name notifications cannot be applied to the empty recovery slot.
    // If one races publication, replay only the new tail on the worker.
    names_changed: Arc<AtomicBool>,
    catchups: u32,
    retry_at: Instant,
    failures: u32,
    started: Instant,
}

impl Recovery {
    fn retry(&mut self) {
        self.failures = self.failures.saturating_add(1);
        let delay = (1 << self.failures.min(6)).min(60);
        self.retry_at = Instant::now() + Duration::from_secs(delay);
        crate::diagnostics::record(
            &self.drive.root,
            format_args!("recovery=retry attempt={} delay_s={delay}", self.failures),
        );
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
        crate::diagnostics::record(
            &self.root,
            format_args!("recovery=start sizes_only={}", self.sizes_only),
        );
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
            names_changed: Arc::default(),
            catchups: 0,
            retry_at: Instant::now(),
            failures: 0,
            started: Instant::now(),
        };
        if failed {
            state.retry();
        }
        slot.recovery = Some(state);
        slot
    }

    pub(crate) fn defer_path_update(&mut self) -> bool {
        self.progress_resync();
        if let Some(state) = &self.recovery {
            state.names_changed.store(true, Ordering::Release);
            return true;
        }
        false
    }

    pub fn progress_resync(&mut self) {
        let Some(state) = &mut self.recovery else {
            return;
        };
        let prepared = if let Some(job) = &state.job {
            if !job.is_finished() {
                return;
            }
            let Some((mut fresh, serial)) = state.job.take().unwrap().join().ok().flatten() else {
                state.retry();
                return;
            };
            // Serialized with the path watcher. No filesystem access, journal
            // replay or traversal of the rebuilt volume under the corpus lock.
            // Cap consecutive tail catch-ups so continuous writes cannot livelock publication.
            if !state.names_changed.load(Ordering::Acquire)
                || state.catchups >= MAX_RECOVERY_CATCHUPS
            {
                fresh.recoveries = self.recoveries.wrapping_add(1);
                crate::diagnostics::record(
                    &self.root,
                    format_args!(
                        "recovery=complete retries={} elapsed_ms={} files={} sizes_only={}",
                        state.failures,
                        state.started.elapsed().as_millis(),
                        fresh.live_count,
                        fresh.sizes_only
                    ),
                );
                *self = fresh;
                return;
            }
            state.catchups = state.catchups.saturating_add(1);
            Some((fresh, serial))
        } else {
            if Instant::now() < state.retry_at {
                return;
            }
            None
        };
        let ticket = Arc::downgrade(&state.ticket);
        let changed = Arc::clone(&state.names_changed);
        let drive = state.drive.clone();
        let sizes_only = self.sizes_only;
        match std::thread::Builder::new()
            .name(format!("resync-{}", drive.root))
            .spawn(move || {
                let active = || ticket.strong_count() != 0;
                let (mut fresh, serial) = match prepared {
                    Some(ready) => ready,
                    None => search_snapshot::rebuild(&drive, sizes_only, &active)?,
                };
                // Everything notified before this point is covered by the
                // following journal read. NTFS continues from its USN cursor.
                changed.store(false, Ordering::Release);
                search_snapshot::finish_recovery(&drive, &mut fresh, serial, &active)?;
                Some((fresh, serial))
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
    fn publication_never_waits_for_replay_or_ignores_late_notifications() {
        let drive = FixedDrive {
            root: String::from("invalid"),
            is_ntfs: false,
        };
        let mut slot = VolumeIndex::pending_drive(drive, false, false);
        let (send, wait) = std::sync::mpsc::channel();
        slot.recovery.as_mut().unwrap().job = Some(std::thread::spawn(move || {
            wait.recv_timeout(Duration::from_secs(3)).unwrap();
            Some((VolumeIndex::new("prepared".into()), 1))
        }));
        assert!(slot.defer_path_update());
        send.send(()).unwrap();
        while !slot
            .recovery
            .as_ref()
            .unwrap()
            .job
            .as_ref()
            .unwrap()
            .is_finished()
        {
            std::thread::yield_now();
        }
        slot.progress_resync();
        // An update arrived during replay, so this result must stay private.
        assert!(slot.is_resyncing());
        assert!(slot.recovery.as_ref().unwrap().job.is_some());
        let state = slot.recovery.as_mut().unwrap();
        state.job.take().unwrap().join().unwrap();
        state.names_changed.store(false, Ordering::Release);
        state.job = Some(std::thread::spawn(|| {
            Some((VolumeIndex::new("prepared".into()), 1))
        }));
        while !state.job.as_ref().unwrap().is_finished() {
            std::thread::yield_now();
        }
        slot.progress_resync();
        // Publishing an already checked result requires no access to this fictitious drive.
        assert_eq!(slot.root, "prepared");
        assert_eq!(slot.recoveries, 1);
    }

    #[test]
    fn continuous_writes_do_not_livelock_recovery_publication() {
        let drive = FixedDrive {
            root: String::from("invalid"),
            is_ntfs: false,
        };
        let mut slot = VolumeIndex::pending_drive(drive, false, false);
        for _ in 0..MAX_RECOVERY_CATCHUPS {
            let state = slot.recovery.as_mut().unwrap();
            state.names_changed.store(true, Ordering::Release);
            state.job = Some(std::thread::spawn(|| {
                Some((VolumeIndex::new("prepared".into()), 1))
            }));
            while !state.job.as_ref().unwrap().is_finished() {
                std::thread::yield_now();
            }
            slot.progress_resync();
            assert!(slot.is_resyncing());
            let _ = slot.recovery.as_mut().unwrap().job.take().unwrap().join();
        }
        // After exhausting bounded catch-up passes, publication succeeds even if writes continue.
        let state = slot.recovery.as_mut().unwrap();
        state.names_changed.store(true, Ordering::Release);
        state.job = Some(std::thread::spawn(|| {
            Some((VolumeIndex::new("prepared".into()), 1))
        }));
        while !state.job.as_ref().unwrap().is_finished() {
            std::thread::yield_now();
        }
        slot.progress_resync();
        assert!(!slot.is_resyncing());
        assert_eq!(slot.root, "prepared");
    }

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
