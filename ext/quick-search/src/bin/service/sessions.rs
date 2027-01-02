// The pipe supplies process identities. A client cannot turn off another
// process's search by closing a window or changing its own preferences.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct Demand {
    search: bool,
    sizes: bool,
}

#[derive(Default)]
struct Sessions {
    clients: HashMap<u32, (Demand, bool, u64)>,
    current: Demand,
    next_retry_ms: u64,
}
impl Sessions {
    fn update(&mut self, now: u64, client: Option<(u32, Demand, bool)>) -> (Demand, bool) {
        self.clients
            .retain(|_, (_, _, last)| now.saturating_sub(*last) < IDLE_STANDBY_MS);
        if let Some((pid, d, idle)) = client {
            if d == Demand::default() {
                self.clients.remove(&pid);
            } else {
                self.clients.insert(pid, (d, idle, now));
            }
        }
        let mut all = Demand::default();
        let mut idle = true;
        for (d, quiet, _) in self.clients.values() {
            all.search |= d.search;
            all.sizes |= d.sizes;
            idle &= *quiet;
        }
        (all, idle)
    }
}

impl SharedService {
    fn status_reply(&self) -> PipeResponse {
        let guard = self.corpus.read().unwrap_or_else(|e| e.into_inner());
        PipeResponse::Status {
            state: guard.state.clone(),
            indexed_files: guard.volumes.iter().map(|v| v.live_count).sum(),
            indexed_volumes: guard
                .volumes
                .iter()
                .filter(|v| !v.is_resyncing())
                .map(|v| v.root.clone())
                .collect(),
            resyncing_volumes: VolumeIndex::resyncing_roots(&guard.volumes),
            recovery_revision: VolumeIndex::recovery_revision(&guard.volumes),
            folder_size_index: self
                .want_sizes
                .load(Ordering::Acquire)
                .then(|| Box::new(quick_search::svc_runtime::size_index_status(&guard.volumes))),
            scan_ms: guard.scan_ms,
            usn_watching: guard.usn_watching,
            error: guard.error.clone(),
            filtered_search: true,
            service_build: Some(quick_search::svc_runtime::BUNDLED_SERVICE_BUILD),
            service_version: Some(quick_search::svc_runtime::BUNDLED_SERVICE_VERSION.to_owned()),
        }
    }

    fn session(&self, client: &File, search: bool, sizes: bool, idle: bool) {
        let mut pid = 0;
        if unsafe {
            windows::Win32::System::Pipes::GetNamedPipeClientProcessId(
                HANDLE(client.as_raw_handle()),
                &mut pid,
            )
        }
        .is_err()
        {
            return;
        }
        self.reconcile(Some((pid, Demand { search, sizes }, idle)));
    }

    fn reconcile(&self, change: Option<(u32, Demand, bool)>) {
        let mut sessions = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        let now = monotonic_ms(self.boot);
        let (next, idle) = sessions.update(now, change);
        let old = std::mem::replace(&mut sessions.current, next);
        if next == Demand::default() {
            if old != next
                || (change.is_none()
                    && now.saturating_sub(self.last_activity_ms.load(Ordering::Acquire))
                        >= IDLE_STANDBY_MS)
            {
                self.enter_standby();
            }
            return;
        }
        if change.is_some() {
            self.touch_activity();
            self.ui_idle.store(idle, Ordering::Release);
        }
        self.want_sizes.store(next.sizes, Ordering::Release);
        // Throttle retries across all clients. A failed scan must not pin a
        // session to a permanently empty "ready" index.
        let retry = change.is_some()
            && now >= sessions.next_retry_ms
            && self.corpus.read().unwrap_or_else(|e| e.into_inner()).state == "error";
        if retry || old.search != next.search || self.is_standby.load(Ordering::Acquire) {
            sessions.next_retry_ms = now.saturating_add(30_000);
            self.trigger_scan(Vec::new(), false, next.search);
        } else if (old.sizes && !next.sizes)
            || self
                .corpus
                .read()
                .unwrap_or_else(|e| e.into_inner())
                .volumes
                .iter()
                .any(VolumeIndex::is_resyncing)
        {
            // Continue pending work during light sleep and size-only sessions.
            let mut guard = self.corpus.write().unwrap_or_else(|e| e.into_inner());
            for vol in &mut guard.volumes {
                vol.progress_resync();
                if old.sizes && !next.sizes {
                    vol.release_sizes();
                }
            }
        }
    }
}

#[cfg(test)]
#[test]
fn leases_combine_modes_and_expire_independently() {
    let mut s = Sessions::default();
    let names = Demand {
        search: true,
        sizes: false,
    };
    let totals = Demand {
        search: false,
        sizes: true,
    };
    let off = Demand::default();
    assert_eq!(s.update(0, Some((1, names, true))), (names, true));
    assert_eq!(
        s.update(1, Some((2, totals, false))),
        (
            Demand {
                search: true,
                sizes: true
            },
            false
        )
    );
    assert_eq!(s.update(2, Some((1, off, true))), (totals, false));
    assert_eq!(s.update(3, Some((2, off, true))), (off, true));
    s.update(4, Some((1, names, true)));
    s.update(10, Some((2, totals, true)));
    assert_eq!(s.update(IDLE_STANDBY_MS + 4, None), (totals, true));
    assert_eq!(s.update(IDLE_STANDBY_MS + 10, None), (off, true));
}
