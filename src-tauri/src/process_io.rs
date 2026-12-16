//! Low-level process I/O helpers shared by the job store and the streaming
//! provider execution path.
//!
//! Provider CLIs (claude/codex/copilot) spawn their own grandchildren (node,
//! MCP servers). To avoid orphaning those on cancel or app exit we spawn each
//! child in its own process group (unix) and kill the whole group. On Windows,
//! cancellation uses `taskkill /T /F` for the child PID so descendants are
//! terminated when the platform tool can inspect the process tree.

use std::io;
use std::process::{Child, Command};
#[cfg(unix)]
use std::{thread, time::Duration};

#[cfg(unix)]
const EXECUTABLE_BUSY_RETRIES: u32 = 8;

/// Spawn a child process, retrying transient `ExecutableFileBusy` (`ETXTBSY`)
/// errors on Unix. On Linux, a concurrent `fork()` in a multi-threaded process
/// can briefly retain a writable descriptor to a freshly written script until
/// `exec()` closes `O_CLOEXEC` handles.
pub fn spawn_command(command: &mut Command) -> io::Result<Child> {
    #[cfg(unix)]
    {
        spawn_with_retry(|| command.spawn(), thread::sleep)
    }
    #[cfg(not(unix))]
    {
        command.spawn()
    }
}

#[cfg(unix)]
fn spawn_with_retry<T>(
    mut spawn: impl FnMut() -> io::Result<T>,
    mut sleep: impl FnMut(Duration),
) -> io::Result<T> {
    for attempt in 0..EXECUTABLE_BUSY_RETRIES {
        match spawn() {
            Ok(child) => return Ok(child),
            Err(error)
                if error.kind() == io::ErrorKind::ExecutableFileBusy
                    && attempt + 1 < EXECUTABLE_BUSY_RETRIES =>
            {
                sleep(Duration::from_millis(10 * u64::from(attempt + 1)));
            }
            Err(error) => return Err(error),
        }
    }
    unreachable!("retry loop always returns on the final attempt")
}

/// Place the child in its own process group so that killing it also kills the
/// grandchildren it spawns (node, MCP servers, ...).
pub fn configure_process_group(command: &mut Command) {
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        // A group id of 0 tells the OS to put the child in a new process group
        // whose group id equals the child's pid.
        command.process_group(0);
    }
    #[cfg(not(unix))]
    {
        let _ = command;
    }
}

/// Kill a child process. On unix the whole process group is signalled (the
/// child was spawned via [`configure_process_group`], so its pgid equals its
/// pid), which also terminates grandchildren. On Windows, `taskkill /T` asks
/// the OS tool to terminate the child and its descendants. On other platforms
/// only the direct child is killed.
///
/// This does not reap the child; the owner must still `wait()` on it.
pub fn kill_child_group(child: &mut Child) {
    #[cfg(unix)]
    {
        // SAFETY: `killpg` with a valid pgid is safe; a stale pgid simply
        // returns ESRCH which we ignore. We fall back to the direct kill if the
        // group signal fails for any reason.
        let pid = child.id() as libc::pid_t;
        let killed_group = unsafe { libc::killpg(pid, libc::SIGKILL) == 0 };
        if !killed_group {
            let _ = child.kill();
        }
    }
    #[cfg(windows)]
    {
        let pid = child.id().to_string();
        let killed_tree = Command::new("taskkill")
            .args(["/PID", &pid, "/T", "/F"])
            .status()
            .map(|status| status.success())
            .unwrap_or(false);
        if !killed_tree {
            let _ = child.kill();
        }
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = child.kill();
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn spawn_with_retry_recovers_from_transient_executable_busy() {
        let mut attempts = 0;
        let mut sleeps = Vec::new();
        let result = spawn_with_retry(
            || {
                attempts += 1;
                if attempts < 3 {
                    Err(io::Error::from(io::ErrorKind::ExecutableFileBusy))
                } else {
                    Ok("spawned")
                }
            },
            |delay| sleeps.push(delay),
        );
        assert_eq!(result.unwrap(), "spawned");
        assert_eq!(attempts, 3);
        assert_eq!(
            sleeps,
            vec![Duration::from_millis(10), Duration::from_millis(20)]
        );
    }

    #[test]
    fn spawn_with_retry_returns_non_busy_errors_immediately() {
        let mut attempts = 0;
        let mut sleeps = 0;
        let error = spawn_with_retry::<()>(
            || {
                attempts += 1;
                Err(io::Error::from(io::ErrorKind::NotFound))
            },
            |_| sleeps += 1,
        )
        .unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::NotFound);
        assert_eq!(attempts, 1);
        assert_eq!(sleeps, 0);
    }
}
