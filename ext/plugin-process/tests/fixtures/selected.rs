use std::{
    fs::File,
    io::{self, Read},
    os::windows::io::FromRawHandle,
};

fn main() {
    let mut input = String::new();
    io::stdin().read_to_string(&mut input).unwrap();
    let (handle, other) = input.split_once('\n').unwrap();
    let mut text = String::new();
    let remote = handle.parse::<usize>().unwrap();
    // The broker transfers ownership of this read-only handle to our process.
    let mut selected = unsafe { File::from_raw_handle(remote as _) };
    selected.read_to_string(&mut text).unwrap();
    print!("{text} {}", File::open(other).is_err());
}
