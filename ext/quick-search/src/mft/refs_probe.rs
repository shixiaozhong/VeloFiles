//! Opt-in capability check. No filesystem contents or names are logged.
use super::windows::{handle, root_handle};
use ::windows::Win32::Storage::FileSystem::*;
use ::windows::Win32::System::{IO::DeviceIoControl, Ioctl::*};
use std::fs::OpenOptions;
use std::os::windows::fs::OpenOptionsExt;
use std::os::windows::io::FromRawHandle;

#[test]
#[ignore = "requires a ReFS volume specified by VELOFILES_REFS_TEST_ROOT"]
fn probe() {
    let root = std::env::var("VELOFILES_REFS_TEST_ROOT").unwrap();
    let hint = root_handle(&root).unwrap();
    let mut id = FILE_ID_INFO::default();
    unsafe {
        GetFileInformationByHandleEx(
            handle(&hint),
            FileIdInfo,
            std::ptr::from_mut(&mut id).cast(),
            size_of::<FILE_ID_INFO>() as u32,
        )
    }
    .unwrap();
    let fd = FILE_ID_DESCRIPTOR {
        dwSize: size_of::<FILE_ID_DESCRIPTOR>() as u32,
        Type: ExtendedFileIdType,
        Anonymous: FILE_ID_DESCRIPTOR_0 {
            ExtendedFileId: id.FileId,
        },
    };
    let opened = unsafe {
        OpenFileById(
            handle(&hint),
            &fd,
            FILE_READ_ATTRIBUTES.0 | FILE_LIST_DIRECTORY.0,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            None,
            FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS,
        )
    };
    println!(
        "FileIdInfo OK, OpenFileById {:?}",
        opened.as_ref().map(|_| ()).map_err(|e| e.code())
    );
    let mut buf = vec![0u64; 128 * 1024];
    if let Ok(raw) = opened {
        let dir = unsafe { std::fs::File::from_raw_handle(raw.0) };
        let read = unsafe {
            GetFileInformationByHandleEx(
                handle(&dir),
                FileIdExtdDirectoryInfo,
                buf.as_mut_ptr().cast(),
                65536,
            )
        };
        println!("FileIdExtdDirectoryInfo {:?}", read.map_err(|e| e.code()));
    }
    let name = format!(r"\\.\{}:", &root[..1]);
    let vol = OpenOptions::new().access_mode(0).open(&name).unwrap();
    let journal = crate::ntfs::journal_info(handle(&vol));
    println!("Query USN {:?}", journal.as_ref().map(|_| ()));
    let read_volume = OpenOptions::new().read(true).open(name);
    println!(
        "Read handle {:?}",
        read_volume.as_ref().map(|_| ()).map_err(|e| e.kind())
    );
    let file = read_volume.as_ref().unwrap_or(&vol);
    fn ioctl<T>(file: &std::fs::File, code: u32, data: &T, buf: &mut [u64]) {
        let mut n = 0;
        let result = unsafe {
            DeviceIoControl(
                handle(file),
                code,
                Some(std::ptr::from_ref(data).cast()),
                size_of::<T>() as u32,
                Some(buf.as_mut_ptr().cast()),
                std::mem::size_of_val(buf) as u32,
                Some(&mut n),
                None,
            )
        };
        println!(
            "control {code:x} {:?} bytes={n}",
            result.map_err(|e| e.code())
        );
        if n > 16 && (code == FSCTL_READ_USN_JOURNAL || code == FSCTL_ENUM_USN_DATA) {
            println!("First record version {}", (buf[1] >> 32) as u16);
        }
    }
    let mut journal = USN_JOURNAL_DATA_V2::default();
    let mut n = 0;
    let result = unsafe {
        DeviceIoControl(
            handle(file),
            FSCTL_QUERY_USN_JOURNAL,
            None,
            0,
            Some(std::ptr::from_mut(&mut journal).cast()),
            size_of::<USN_JOURNAL_DATA_V2>() as u32,
            Some(&mut n),
            None,
        )
    };
    println!(
        "V2 journal {:?} returned={n}, min={} max={}",
        result.map_err(|e| e.code()),
        journal.MinSupportedMajorVersion,
        journal.MaxSupportedMajorVersion
    );
    println!(
        "Read via V0 query supported={}",
        crate::ntfs::journal_info(handle(file)).is_some()
    );
    let read = READ_USN_JOURNAL_DATA_V1 {
        StartUsn: journal.FirstUsn,
        ReasonMask: u32::MAX,
        MinMajorVersion: 3,
        MaxMajorVersion: 3,
        UsnJournalID: journal.UsnJournalID,
        ..Default::default()
    };
    println!("Read USN");
    ioctl(file, FSCTL_READ_USN_JOURNAL, &read, &mut buf);
    println!("Enum USN");
    ioctl(
        file,
        FSCTL_ENUM_USN_DATA,
        &MFT_ENUM_DATA_V1 {
            HighUsn: journal.NextUsn,
            MinMajorVersion: 3,
            MaxMajorVersion: 3,
            ..Default::default()
        },
        &mut buf,
    );
    println!("Query file layout");
    ioctl(
        file,
        FSCTL_QUERY_FILE_LAYOUT,
        &QUERY_FILE_LAYOUT_INPUT {
            Flags: QUERY_FILE_LAYOUT_RESTART
                | QUERY_FILE_LAYOUT_INCLUDE_NAMES
                | QUERY_FILE_LAYOUT_INCLUDE_STREAMS
                | QUERY_FILE_LAYOUT_INCLUDE_STREAMS_WITH_NO_CLUSTERS_ALLOCATED,
            ..Default::default()
        },
        &mut buf,
    );
}
