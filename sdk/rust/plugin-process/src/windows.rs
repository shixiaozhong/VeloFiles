use std::io;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use windows_sys::Win32::System::JobObjects::*;

pub fn create_job(max_processes: u32) -> io::Result<OwnedHandle> {
    // A non-inheritable handle owned only by VeloFiles. Closing it also cleans up
    // descendants that inherited pipe handles, even if the app itself exits.
    let job = unsafe {
        let handle = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if handle.is_null() {
            return Err(io::Error::last_os_error());
        }
        OwnedHandle::from_raw_handle(handle)
    };
    let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        | JOB_OBJECT_LIMIT_JOB_MEMORY
        | JOB_OBJECT_LIMIT_ACTIVE_PROCESS;
    limits.JobMemoryLimit = 1024 * 1024 * 1024;
    limits.BasicLimitInformation.ActiveProcessLimit = max_processes;
    // SAFETY: the job handle and the correctly sized limits live through the call.
    if unsafe {
        SetInformationJobObject(
            job.as_raw_handle(),
            JobObjectExtendedLimitInformation,
            (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
            std::mem::size_of_val(&limits) as u32,
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }

    Ok(job)
}

pub fn create_tool_job() -> io::Result<OwnedHandle> {
    let job = unsafe {
        let handle = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if handle.is_null() {
            return Err(io::Error::last_os_error());
        }
        OwnedHandle::from_raw_handle(handle)
    };
    let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    if unsafe {
        SetInformationJobObject(
            job.as_raw_handle(),
            JobObjectExtendedLimitInformation,
            (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
            std::mem::size_of_val(&limits) as u32,
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    Ok(job)
}

pub fn assign_process_to_job(
    job: &OwnedHandle,
    process: std::os::windows::io::BorrowedHandle<'_>,
) -> io::Result<()> {
    if unsafe { AssignProcessToJobObject(job.as_raw_handle(), process.as_raw_handle()) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

use std::time::Instant;
use windows_sys::Win32::System::ProcessStatus::{K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS};

pub struct Sampler {
    job: std::sync::Weak<OwnedHandle>,
    child: Option<OwnedHandle>,
    previous: Option<(Instant, i64, Option<f64>)>,
}

impl Sampler {
    pub fn from_handles(
        job: &std::sync::Arc<OwnedHandle>,
        child: std::os::windows::io::BorrowedHandle<'_>,
    ) -> Self {
        Self {
            job: std::sync::Arc::downgrade(job),
            child: child.try_clone_to_owned().ok(),
            previous: None,
        }
    }

    pub fn terminate(&self) {
        if let Some(job) = self.job.upgrade() {
            // SAFETY: the owning sandbox keeps the job handle valid for this call.
            unsafe { TerminateJobObject(job.as_raw_handle(), 1) };
        }
    }

    pub fn read(&mut self) -> Option<crate::monitor::Usage> {
        let job = self.job.upgrade()?;
        let child = self.child.as_ref()?;
        let mut info = JOBOBJECT_BASIC_AND_IO_ACCOUNTING_INFORMATION::default();
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        let mut mem = PROCESS_MEMORY_COUNTERS::default();
        mem.cb = std::mem::size_of_val(&mem) as u32;
        // The child and job handles stay alive for all three typed output buffers.
        unsafe {
            if QueryInformationJobObject(
                job.as_raw_handle(),
                JobObjectBasicAndIoAccountingInformation,
                (&raw mut info).cast(),
                std::mem::size_of_val(&info) as u32,
                std::ptr::null_mut(),
            ) == 0
                || QueryInformationJobObject(
                    job.as_raw_handle(),
                    JobObjectExtendedLimitInformation,
                    (&raw mut limits).cast(),
                    std::mem::size_of_val(&limits) as u32,
                    std::ptr::null_mut(),
                ) == 0
                || K32GetProcessMemoryInfo(child.as_raw_handle(), &mut mem, mem.cb) == 0
            {
                return None;
            }
        }
        let now = Instant::now();
        let ticks = info.BasicInfo.TotalKernelTime + info.BasicInfo.TotalUserTime;
        let cpu = match self.previous {
            Some((time, _, cached)) if now.duration_since(time).as_millis() < 250 => cached,
            previous => {
                let value = previous.map(|(time, before, _)| {
                    let cores = std::thread::available_parallelism().map_or(1, |v| v.get());
                    ((ticks - before) as f64
                        / (100_000. * now.duration_since(time).as_secs_f64() * cores as f64))
                        .clamp(0., 100.)
                });
                self.previous = Some((now, ticks, value));
                value
            }
        };
        Some(crate::monitor::Usage {
            cpu,
            working_set: mem.WorkingSetSize,
            peak_commit: limits.PeakJobMemoryUsed,
            read: info.IoInfo.ReadTransferCount,
            written: info.IoInfo.WriteTransferCount,
        })
    }
}
