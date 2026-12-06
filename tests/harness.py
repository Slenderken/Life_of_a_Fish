"""Cross-platform test harness for spawning the backend server.

`select.select` on a subprocess stdout pipe is POSIX-only; on Windows it raises
`OSError: [WinError 10038]` (operation on a non-socket). `wait_for_announcement`
reads the first line with a timeout using a background reader, which works on both
platforms while preserving the behavioral assertion: the server announces
`Listening on http://127.0.0.1:PORT` and flushes it on startup.
"""
import threading


def wait_for_announcement(server, timeout=5):
    """Return the server's first stdout line (stripped), or raise AssertionError on timeout."""
    result = {}

    def reader():
        try:
            result["line"] = server.stdout.readline().strip()
        except Exception as exc:  # pragma: no cover - only on unexpected IO errors
            result["error"] = exc

    thread = threading.Thread(target=reader, daemon=True)
    thread.start()
    thread.join(timeout)
    if thread.is_alive():
        raise AssertionError("Server startup timed out")
    if "error" in result:
        raise result["error"]
    return result.get("line", "")
