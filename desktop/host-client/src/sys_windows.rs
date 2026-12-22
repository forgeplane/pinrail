//! The system calls the host makes on Windows, under the names `sys.rs`
//! gives them on Unix.

// The Windows API can only be called with `unsafe`; each call says why it
// is sound.
#![allow(unsafe_code)]

use std::os::windows::io::{FromRawHandle, OwnedHandle, RawHandle};

use windows_sys::Win32::Foundation::{STILL_ACTIVE, WAIT_OBJECT_0, WAIT_TIMEOUT};
use windows_sys::Win32::System::Registry::{HKEY_LOCAL_MACHINE, RRF_RT_REG_DWORD, RegGetValueW};
use windows_sys::Win32::System::SystemInformation::GetTickCount64;
use windows_sys::Win32::System::Threading::{
    GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE,
    WaitForSingleObject,
};

use crate::win::{raw, wide};

/// The id of the current boot: Windows counts its boots in the registry's
/// `BootId`. Where that is missing, the time the system started, to the
/// minute, from how long it has run.
pub fn boot_id() -> Option<String> {
    let key = wide(
        r"SYSTEM\CurrentControlSet\Control\Session Manager\Memory Management\PrefetchParameters"
            .as_ref(),
    );
    let name = wide("BootId".as_ref());
    let mut value = 0u32;
    let mut size = size_of::<u32>() as u32;
    // SAFETY: both names are NUL-terminated; `value` holds the DWORD asked
    // for, `size` its size.
    let found = unsafe {
        RegGetValueW(
            HKEY_LOCAL_MACHINE,
            key.as_ptr(),
            name.as_ptr(),
            RRF_RT_REG_DWORD,
            std::ptr::null_mut(),
            (&raw mut value).cast(),
            &mut size,
        )
    };
    if found == 0 {
        return Some(format!("boot-{value}"));
    }
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .ok()?
        .as_millis() as u64;
    // SAFETY: no preconditions.
    let up = unsafe { GetTickCount64() };
    Some(format!("started-{}", (now.saturating_sub(up)) / 60_000))
}

/// Whether a process with this id runs. One of another user, which cannot
/// be opened, is taken to run.
pub fn alive(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    // SAFETY: the handle is owned below.
    let handle = unsafe {
        OpenProcess(
            PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
            0,
            pid,
        )
    };
    if handle.is_null() {
        return std::io::Error::last_os_error().kind() == std::io::ErrorKind::PermissionDenied;
    }
    // SAFETY: `handle` is open and owned here.
    let handle = unsafe { OwnedHandle::from_raw_handle(handle as RawHandle) };
    // signalled once it has ended, whatever its exit code, 259 included,
    // which is the code a running process reports
    // SAFETY: waits on an open process handle without blocking.
    match unsafe { WaitForSingleObject(raw(&handle), 0) } {
        WAIT_TIMEOUT => true,
        WAIT_OBJECT_0 => false,
        _ => {
            let mut code = 0u32;
            // SAFETY: writes the exit code into `code`.
            unsafe {
                GetExitCodeProcess(raw(&handle), &mut code) != 0 && code == STILL_ACTIVE as u32
            }
        }
    }
}

/// Keeps this process's standard streams from the processes it starts:
/// Windows lets a child inherit every inheritable handle, and a host or a
/// holder that kept the pipes of whatever started it open would keep that
/// waiting for its output to end.
pub fn keep_own_output_from_children() {
    use windows_sys::Win32::Foundation::{
        HANDLE_FLAG_INHERIT, INVALID_HANDLE_VALUE, SetHandleInformation,
    };
    use windows_sys::Win32::System::Console::{
        GetStdHandle, STD_ERROR_HANDLE, STD_INPUT_HANDLE, STD_OUTPUT_HANDLE,
    };
    for which in [STD_INPUT_HANDLE, STD_OUTPUT_HANDLE, STD_ERROR_HANDLE] {
        // SAFETY: changes only whether a handle of this process is inherited.
        unsafe {
            let handle = GetStdHandle(which);
            if !handle.is_null() && handle != INVALID_HANDLE_VALUE {
                SetHandleInformation(handle, HANDLE_FLAG_INHERIT, 0);
            }
        }
    }
}

/// Stops every handle this process inherited from being inherited in
/// turn by the processes it starts, its standard streams included. A
/// program run by PowerShell over SSH inherits PowerShell's own handles to
/// the session's pipes, and a host that kept them would keep SSH waiting
/// for as long as it runs. It is to be called before any other thread
/// starts a process, since Rust passes a child its standard streams as
/// inheritable handles.
///
/// Windows is asked for the list of this process's handles, which takes
/// well under a millisecond. Where it does not give the list, every value a
/// handle can take in a process that has not opened many is tried, which
/// can take a quarter of a second.
pub fn stop_passing_on_inherited_handles() {
    use windows_sys::Win32::Foundation::{
        GetHandleInformation, HANDLE, HANDLE_FLAG_INHERIT, SetHandleInformation,
    };
    if let Some(handles) = inheritable_handles() {
        for handle in handles {
            // SAFETY: changes only whether the handle is inherited; one
            // closed since it was listed fails.
            unsafe { SetHandleInformation(handle, HANDLE_FLAG_INHERIT, 0) };
        }
        return;
    }
    for value in (4..0x0010_0000usize).step_by(4) {
        let handle = value as HANDLE;
        let mut flags = 0;
        // SAFETY: reads, then changes, only whether the handle is inherited;
        // a value that is no handle fails.
        unsafe {
            if GetHandleInformation(handle, &mut flags) != 0 && flags & HANDLE_FLAG_INHERIT != 0 {
                SetHandleInformation(handle, HANDLE_FLAG_INHERIT, 0);
            }
        }
    }
}

/// The handles of this process that the processes it starts inherit, or
/// `None` when Windows does not list them.
fn inheritable_handles() -> Option<Vec<windows_sys::Win32::Foundation::HANDLE>> {
    use windows_sys::Wdk::System::Threading::{
        NtQueryInformationProcess, ProcessHandleInformation,
    };
    use windows_sys::Win32::Foundation::{HANDLE, STATUS_INFO_LENGTH_MISMATCH};
    use windows_sys::Win32::System::Threading::GetCurrentProcess;

    // PROCESS_HANDLE_SNAPSHOT_INFORMATION and its entries, since Windows 8,
    // which windows-sys does not define
    #[repr(C)]
    struct Header {
        count: usize,
        reserved: usize,
    }
    #[repr(C)]
    struct Entry {
        handle: HANDLE,
        handle_count: usize,
        pointer_count: usize,
        access: u32,
        object_type: u32,
        attributes: u32,
        reserved: u32,
    }
    // OBJ_INHERIT, among an entry's attributes
    const INHERIT: u32 = 2;

    let mut room = 1024usize;
    // the process can open more handles between two tries
    for _ in 0..8 {
        let size = size_of::<Header>() + room * size_of::<Entry>();
        let mut buffer = vec![0u64; size.div_ceil(8)];
        let mut needed = 0u32;
        // SAFETY: the buffer holds `size` bytes, aligned for the header and
        // the entries.
        let status = unsafe {
            NtQueryInformationProcess(
                GetCurrentProcess(),
                ProcessHandleInformation,
                buffer.as_mut_ptr().cast(),
                size as u32,
                &mut needed,
            )
        };
        if status == STATUS_INFO_LENGTH_MISMATCH {
            room = (needed as usize / size_of::<Entry>()).max(room) * 2;
            continue;
        }
        if status < 0 {
            return None;
        }
        // SAFETY: the call wrote the header, then as many entries as it
        // counts, which are read no further than the buffer goes.
        let entries = unsafe {
            let count = (*buffer.as_ptr().cast::<Header>()).count.min(room);
            let first = buffer.as_ptr().cast::<u8>().add(size_of::<Header>());
            std::slice::from_raw_parts(first.cast::<Entry>(), count)
        };
        return Some(
            entries
                .iter()
                .filter(|entry| entry.attributes & INHERIT != 0)
                .map(|entry| entry.handle)
                .collect(),
        );
    }
    None
}

/// Starts `command` detached from this process: without a console, in a
/// process group of its own, and outside this process's job when the job
/// lets it out, so that it outlives an app that ends its job when it quits.
/// Its standard input and errors go nowhere, and it gets none of this
/// process's standard streams: what it inherited it would keep open for as
/// long as it runs, and whatever reads this process's output would wait
/// for it.
pub fn spawn_detached(mut command: std::process::Command) -> std::io::Result<std::process::Child> {
    use std::os::windows::process::CommandExt;
    use windows_sys::Win32::System::Threading::{
        CREATE_BREAKAWAY_FROM_JOB, CREATE_NEW_PROCESS_GROUP, DETACHED_PROCESS,
    };
    keep_own_output_from_children();
    command
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    command.creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP | CREATE_BREAKAWAY_FROM_JOB);
    match command.spawn() {
        // a job that does not let its processes out
        Err(error) if error.raw_os_error() == Some(5) => {
            command.creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP);
            command.spawn()
        }
        spawned => spawned,
    }
}

/// The executable of the process `pid`, or `None` when it cannot be read.
/// The core needs it as much as the host, to keep the host's copies that
/// still run.
pub fn executable_of(pid: u32) -> Option<std::path::PathBuf> {
    use windows_sys::Win32::System::Threading::{PROCESS_NAME_WIN32, QueryFullProcessImageNameW};
    // SAFETY: the handle is owned below.
    let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if handle.is_null() {
        return None;
    }
    // SAFETY: `handle` is open and owned here.
    let handle = unsafe { OwnedHandle::from_raw_handle(handle as RawHandle) };
    let mut path = vec![0u16; 32_768];
    let mut len = path.len() as u32;
    // SAFETY: the buffer holds `len` characters.
    if unsafe {
        QueryFullProcessImageNameW(
            raw(&handle),
            PROCESS_NAME_WIN32,
            path.as_mut_ptr(),
            &mut len,
        )
    } == 0
    {
        return None;
    }
    use std::os::windows::ffi::OsStringExt;
    Some(std::ffi::OsString::from_wide(&path[..len as usize]).into())
}

/// The executables of the running processes of this user. An error means
/// the list may be incomplete. A process that exits while the list is made
/// is left out.
pub fn running_executables() -> std::io::Result<Vec<std::path::PathBuf>> {
    use windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE;
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
        TH32CS_SNAPPROCESS,
    };
    let user = crate::win::current_user()?;
    // SAFETY: takes no pointers; the handle is owned below.
    let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
    if snapshot == INVALID_HANDLE_VALUE {
        return Err(std::io::Error::last_os_error());
    }
    // SAFETY: as above.
    let snapshot = unsafe { OwnedHandle::from_raw_handle(snapshot as RawHandle) };
    // SAFETY: PROCESSENTRY32W is plain data, its size set below.
    let mut entry: PROCESSENTRY32W = unsafe { std::mem::zeroed() };
    entry.dwSize = size_of::<PROCESSENTRY32W>() as u32;
    let mut pids = Vec::new();
    // SAFETY: `entry` is a PROCESSENTRY32W with its size set.
    let mut more = unsafe { Process32FirstW(raw(&snapshot), &mut entry) } != 0;
    while more {
        pids.push(entry.th32ProcessID);
        // SAFETY: as above.
        more = unsafe { Process32NextW(raw(&snapshot), &mut entry) } != 0;
    }
    Ok(pids
        .into_iter()
        .filter(|&pid| crate::win::user_of(pid).is_ok_and(|theirs| theirs == user))
        .filter_map(executable_of)
        // as the folders they are compared with are
        .map(|exe| exe.canonicalize().unwrap_or(exe))
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Puts this process in a new job, which lets its processes out when
    /// `breakaway`, spawns a program detached, and says whether the
    /// program is in the job.
    fn detached_in_a_job(breakaway: bool) -> bool {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::System::JobObjects::{
            AssignProcessToJobObject, CreateJobObjectW, IsProcessInJob,
            JOB_OBJECT_LIMIT_BREAKAWAY_OK, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
            JobObjectExtendedLimitInformation, SetInformationJobObject,
        };
        use windows_sys::Win32::System::Threading::GetCurrentProcess;
        // SAFETY: a job of this test's, which this process joins; the
        // limits are plain data of the size given.
        let job = unsafe {
            let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            assert!(!job.is_null());
            let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            if breakaway {
                limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_BREAKAWAY_OK;
            }
            assert_ne!(
                SetInformationJobObject(
                    job,
                    JobObjectExtendedLimitInformation,
                    (&raw const limits).cast(),
                    size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                ),
                0
            );
            assert_ne!(AssignProcessToJobObject(job, GetCurrentProcess()), 0);
            job
        };
        let mut command = std::process::Command::new("ping");
        command.args(["-n", "30", "127.0.0.1"]);
        let mut child = super::spawn_detached(command).unwrap();
        let mut inside = 0;
        // SAFETY: the child's handle is open until it is killed below.
        unsafe { IsProcessInJob(child.as_raw_handle() as _, job, &mut inside) };
        let _ = child.kill();
        let _ = child.wait();
        inside != 0
    }

    /// A program started over SSH by PowerShell inherits PowerShell's own
    /// handles to the session's pipes, beside its standard streams. A host
    /// it starts must not get them, or SSH waits for the host to end.
    #[test]
    fn a_detached_program_gets_none_of_the_handles_this_one_inherited() {
        use std::io::Read;
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Foundation::{HANDLE_FLAG_INHERIT, SetHandleInformation};
        let (mut reader, writer) = std::io::pipe().unwrap();
        // as a handle inherited from PowerShell is
        // SAFETY: changes only whether the handle is inherited.
        unsafe {
            SetHandleInformation(
                writer.as_raw_handle() as _,
                HANDLE_FLAG_INHERIT,
                HANDLE_FLAG_INHERIT,
            )
        };
        stop_passing_on_inherited_handles();
        let mut command = std::process::Command::new("ping");
        command.args(["-n", "30", "127.0.0.1"]);
        let mut child = super::spawn_detached(command).unwrap();
        drop(writer);
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let mut rest = Vec::new();
            let _ = tx.send(reader.read_to_end(&mut rest).map(|_| ()));
        });
        let closed = rx.recv_timeout(std::time::Duration::from_secs(10));
        let _ = child.kill();
        let _ = child.wait();
        assert!(closed.is_ok(), "the detached program kept the pipe open");
    }

    #[test]
    fn a_detached_program_leaves_a_job_that_lets_it() {
        assert!(!detached_in_a_job(true));
    }

    /// A job that keeps its processes in refuses a program that asks to
    /// leave it, which then starts in the job.
    #[test]
    fn a_detached_program_starts_in_a_job_that_keeps_it() {
        assert!(detached_in_a_job(false));
    }

    #[test]
    fn the_boot_id_stays_the_same_within_a_boot() {
        let id = boot_id().unwrap();
        assert!(!id.is_empty());
        assert_eq!(boot_id().unwrap(), id);
    }

    /// As the core builds the crate, without the host's server: it is the
    /// core that decides which of the host's copies are still in use.
    #[test]
    fn the_running_programs_include_this_one() {
        let this = std::env::current_exe().unwrap().canonicalize().unwrap();
        let running = running_executables().unwrap();
        assert!(
            running.contains(&this),
            "{} not in {running:?}",
            this.display()
        );
    }

    /// A program that ended with 259, which is what Windows says of one
    /// still running, while a handle keeps it known.
    #[test]
    fn a_program_that_ended_with_still_active_s_code_is_not_alive() {
        let mut child = std::process::Command::new("cmd")
            .args(["/C", "exit 259"])
            .spawn()
            .unwrap();
        child.wait().unwrap();
        assert!(!alive(child.id()));
    }

    #[test]
    fn this_process_is_alive_and_an_ended_one_is_not() {
        assert!(alive(std::process::id()));
        let mut child = std::process::Command::new("cmd")
            .args(["/C", "exit 0"])
            .spawn()
            .unwrap();
        let pid = child.id();
        child.wait().unwrap();
        drop(child);
        assert!(!alive(pid));
        assert!(!alive(0));
    }
}
