# Windows Native (Docker-free) Install — Research Notes (tabled)

Researched **2026-09-13** against `main` @ `7de70b5`. This is a **research and
design reference only** — no code has been written, and the work is
**tabled** (not scheduled). If it's picked up later, follow the normal
workflow: add a ROADMAP.md row + a `*-todo.md` phase plan, then branch
(suggested: `feature/windows-native-install/base`).

## Why this came up

Some low-RAM machines run out of memory running Jukebox, and most of that
memory is attributed to Docker. A user asked whether Jukebox could run without
Docker. The goal studied here: a second install/run mode — **containerized**
(today) and **desktop install** — where the backend, FFmpeg, and SQLite run
directly on a Windows machine as a standalone application.

## TL;DR

- **Feasible.** The backend already runs natively on Windows: the full backend
  test suite passes natively and the app boots, migrates, and serves the API.
  The work is replacing the Linux-only pieces *around* the backend
  (supervisord, nginx, Avahi, entrypoint.sh) and fixing a handful of
  Windows-specific gaps.
- **The RAM win is Docker Desktop's overhead, not the app.** Native mode
  removes the WSL2 VM + Docker Desktop processes (~1–2+ GB). FFmpeg (~300 MB
  peak) and the backend (~90 MB idle) cost the same in either mode.
- **Try the zero-code fix first:** cap the WSL2 VM with `.wslconfig` (see
  [Immediate mitigation](#immediate-mitigation-no-code-changes)). If that
  resolves the affected machines, a native install may not be needed.
- **Real blockers found on Windows (both fixable):**
  1. FFmpeg can't delete old HLS segments while a reader holds them open
     without `FILE_SHARE_DELETE` → orphaned `.ts` files pile up (measured).
  2. Pause is a silent no-op on Windows (`SIGSTOP` doesn't exist) → FFmpeg
     keeps encoding while "paused" and can advance to the next track.

---

## Measured data

**Test machine:** Windows 11 Pro (10.0.26200), 32 GB RAM, Docker Desktop with
WSL2 backend and **no** `.wslconfig`. Native toolchain: Python 3.13.3,
uvicorn 0.47.0, FastAPI 0.136.1, psutil 7.0.0, FFmpeg 7.1.1 (Gyan full build
via winget).

### Where the RAM goes (Docker Desktop on Windows)

| Component | Memory | Removed by native mode? |
|---|---|---|
| WSL2 VM (`vmmemWSL`) | ~2,066 MB | **Yes** |
| Docker Desktop Windows processes (`com.docker.backend`, `Docker Desktop`) | ~757 MB combined | **Yes** |
| Backend (uvicorn), idle, measured **natively** | 93 MB working set / 75 MB private | No — same either way |
| FFmpeg 720p libx264 + AAC HLS encode, measured **natively** | ~306–309 MB peak working set | No — same either way |

Caveats: the test machine was running 12 *other* containers at the time
(the Jukebox container was not running), so the VM figure is not
Jukebox-specific. The Jukebox container's own footprint on a low-RAM machine
was **not** measured. The FFmpeg figure used a synthetic `testsrc2` 720p
source, which is a heavier-than-typical encode (real audio tracks encode a
still image).

By default WSL2 may allocate up to **50% of host RAM**, and the Linux kernel's
file cache (heavy during library scans and while FFmpeg reads media) is
returned to Windows slowly — so `vmmemWSL` looks large even when containers
are idle.

### Native Windows verification

| Check | Result |
|---|---|
| Full backend suite (`pytest`) natively on Windows | **228 passed, 8 skipped** in 12.7 s. Skips include the pause tests marked `skipif(sys.platform == "win32", reason="SIGSTOP/SIGCONT are POSIX-only")` (`tests/test_ffmpeg_watchdog.py:147`, `tests/test_playback.py:150`, `:250`). |
| `alembic upgrade head` on a fresh SQLite file | All 16 migrations (through `h8i9j0k1l2m3`) applied cleanly, incl. the FTS5 table. |
| `uvicorn app.main:app` natively | Starts immediately; generates JWT secret; bootstraps kiosk user; `GET /api/now-playing` → `200 null`. |
| asyncio event loop | Native Python uses `ProactorEventLoop` (supports subprocesses). uvicorn 0.47's `loops/asyncio.py` returns `ProactorEventLoop` on win32 **unless** `use_subprocess` (i.e. `--reload` or `--workers > 1`), where it returns `SelectorEventLoop` — which raises `NotImplementedError` from `asyncio.create_subprocess_exec`. **Native mode must run uvicorn without `--reload` and with one worker.** Production already uses `--workers 1` (`supervisord.conf:52`). |
| FFmpeg HLS with `delete_segments` + concurrent reader (probe script, Appendix B) | See next table. |

**HLS segment-lock probe** — FFmpeg run with the same HLS flags as
`FFmpegPlayer` (`-hls_time 0.5`, `-hls_flags delete_segments`, playlist
list size reduced to 6 so deletions happen quickly) for 20 s, while a reader
thread repeatedly opened the playlist, the newest segment, and the oldest
segment, holding each open ~250 ms like a slow client download:

| Reader open mode | FFmpeg errors | Leftover `.ts` files (expected ≈ 6) |
|---|---|---|
| Python builtin `open()` (no `FILE_SHARE_DELETE`) — what Starlette `FileResponse` / `StaticFiles` does | `failed to delete old segment ...stream00001.ts: Permission denied` | 8 (orphan never cleaned up) |
| `CreateFileW` with `FILE_SHARE_READ \| FILE_SHARE_WRITE \| FILE_SHARE_DELETE` | none | 7 (normal in-flight count) |

The playlist's temp-file-then-rename update did **not** fail in either mode —
only segment deletion is affected. On Linux, unlinking an open file always
succeeds, which is why this never shows up in the container. With many
clients and hours of playback, orphaned segments would accumulate without
bound in the HLS directory.

---

## Immediate mitigation (no code changes)

For users hitting RAM limits **today** with Docker Desktop, cap the WSL2 VM.
Create `%USERPROFILE%\.wslconfig`:

```ini
[wsl2]
memory=3GB
```

Then run `wsl --shutdown` and restart Docker Desktop. With the WSL2 backend,
Docker Desktop's own Resources sliders don't govern memory — `.wslconfig`
does. WSL also supports an `autoMemoryReclaim` setting (`gradual` /
`dropCache`) that returns cached file memory to Windows sooner; check
Microsoft's `.wslconfig` documentation for the section/defaults in the
installed WSL version. The Jukebox container should need well under 1 GB
(FFmpeg ~300 MB + backend ~100 MB + nginx/avahi), so 2–3 GB is a reasonable
cap to try — but this was **not** measured on a low-RAM machine; if the cap is
too low the VM will OOM-kill processes (large library scans are the most
memory-hungry operation).

---

## What the container does today

Everything that runs in `Dockerfile` / `entrypoint.sh` / `supervisord.conf`,
and what a native Windows install would need instead:

| Container piece | Role | Native Windows equivalent (proposed) |
|---|---|---|
| `supervisord` | Starts/restarts dbus, avahi, uvicorn, nginx | Windows service wrapper (Servy is actively maintained; NSSM and WinSW have stalled) **or** a tray/launcher app. |
| `entrypoint.sh` — `mkdir` runtime dirs | Create HLS/DB/covers dirs | Launcher creates dirs under `%LOCALAPPDATA%\Jukebox` (or `%PROGRAMDATA%` for a service). |
| `entrypoint.sh:12-25` — `openssl` self-signed cert | HTTPS on 443 | Generate with the Python `cryptography` package (already a dependency via `python-jose[cryptography]`); serve via uvicorn `--ssl-certfile/--ssl-keyfile` or the chosen web server. Note: uvicorn is HTTP/1.1 only (nginx gave HTTP/2). |
| `entrypoint.sh:28` — `dbus-uuidgen` | Avahi prerequisite | Not needed. |
| `entrypoint.sh:34` — `alembic upgrade head` | Migrations | Launcher runs Alembic programmatically before starting the app. |
| `entrypoint.sh:39-48` — `DELETE FROM queue` | Every session starts with an empty queue | Launcher replicates (or move into app startup so both modes share it). |
| `entrypoint.sh:53-55` — `pip install --upgrade yt-dlp` | Keep yt-dlp current | Launcher runs `yt-dlp -U` (standalone exe) or pip upgrade in the bundled Python; non-fatal. |
| `nginx` (`nginx/nginx.conf`) | Serves SPA + HLS, proxies `/api` `/ws` `/docs`, rewrites `#EXT-X-TARGETDURATION:10` → `1` (`nginx.conf:18-20`, `125-127`), no-cache headers, SPA `try_files` fallback | **Option A (recommended):** FastAPI serves the SPA and HLS itself (one process). Must replicate the TARGETDURATION rewrite, no-cache headers, SPA fallback, and open segments with `FILE_SHARE_DELETE` (see Gap 2). **Option B:** bundle nginx for Windows (officially "beta"; select/poll event model; share-mode behavior on open files **not verified**). **Option C:** Caddy (not evaluated). |
| `avahi-daemon` + `dbus` | Advertise `jukebox.local` via mDNS | `python-zeroconf` registering an `_http._tcp` service with `server="jukebox.local."`. This would actually *improve* on today: `docs/docker.md` notes mDNS doesn't propagate out of Docker Desktop on Windows. Needs verification alongside Windows' built-in mDNS responder on UDP 5353. |
| `ffmpeg` / `ffprobe` (Debian apt) | Encoding, probing, thumbnails | Bundle a Windows FFmpeg build (GPL build needed for libx264 — see Packaging). |
| `deno` (static binary) | yt-dlp YouTube signature JS runtime (`ytdlp_service.py:67`) | Bundle `deno.exe` on the app's PATH. |
| Docker volumes (`jukebox-db`, `jukebox-covers`, `jukebox-ssl`, backups) | Persistence | Plain directories under the app data folder. |
| `MEDIA_PATHS` + bind mounts / CIFS named volumes | Library locations | Real Windows paths, including UNC paths (`\\nas\Music`) — simpler than CIFS volumes (but see Gap 5). |

---

## Gaps to close

### Gap 1 — Pause is a no-op on Windows

`ffmpeg_player.py:46` resolves `SIGSTOP = getattr(signal, "SIGSTOP", None)`,
and `_send_signal()` (`ffmpeg_player.py:114-123`) returns early when it's
`None`. On Windows, pausing therefore does **not** freeze FFmpeg: it keeps
encoding in real time (`-re`), the watchdog is skipped while paused, and a
pause longer than the remaining track lets FFmpeg finish and the playback
loop advance — the exact bug fixed for Linux on 2026-06-12 (see CLAUDE.md →
"True pause via SIGSTOP + seek-restart on resume").

**Proposed fix:** on Windows, suspend via `psutil.Process(pid).suspend()`
(NtSuspendProcess). Resume needs no change — it already kills the suspended
process and respawns FFmpeg with `-ss <position>` rather than continuing it.
The skip/cleanup paths already `kill()` a paused process, which works on a
suspended Windows process too. Un-skip the three POSIX-only tests for a
Windows implementation. (psutil suspend is **not yet tested** against this
code path.)

### Gap 2 — HLS segment deletion fails while segments are being served

Measured above. **Proposed fix (both parts):**
1. Whatever serves `.ts`/`.m3u8` files opens them with `FILE_SHARE_DELETE`
   (e.g. a small custom FastAPI route using `CreateFileW` via `ctypes`/
   `msvcrt.open_osfhandle`, or a web server verified to do so).
2. A backend sweeper task that deletes `stream?????.ts` files older than the
   playlist window (`-hls_list_size 120` × 0.5 s = 60 s), as a backstop for any
   delete FFmpeg still misses.

Also consider an antivirus (Windows Defender) exclusion for the HLS directory:
real-time scanning of ~2 new files/second could hold transient locks or add
latency. **Not measured.**

### Gap 3 — Linux paths and binary names hardcoded

| Location | Issue |
|---|---|
| `backend/app/config.py:11-17` | Defaults `hls_dir=/tmp/hls`, `covers_dir=/tmp/covers`, `backup_path=/data/backups`, `media_browse_root=/media`. On Windows `/tmp/hls` silently resolves to the *current drive's root* (e.g. `P:\tmp\hls`). Need platform-aware defaults (e.g. `%LOCALAPPDATA%\Jukebox\...`). |
| `backend/app/services/ffmpeg_player.py:432, 452, 474` | Hardcode `"ffmpeg"` instead of `settings.ffmpeg_bin`. |
| `backend/app/services/scanner.py:54, 473` | Hardcode `"ffprobe"` / `"ffmpeg"`. Add an `ffprobe_bin` setting (or derive from `ffmpeg_bin`). |
| `backend/app/services/ytdlp_service.py:21, 58` | Default download path `/data/downloads`; invokes `yt-dlp` from PATH. |
| `backend/app/api/admin.py:195-198` | `browse-directories` assumes a single browse root (`/media`). Windows needs multiple drive letters and a case-insensitive prefix check. |
| `backend/app/main.py:257` | `MEDIA_PATHS` label derived via `path.rstrip("/").split("/")[-1]` — a `P:\Music` path gets the whole path as its label (cosmetic). |
| `Path(settings.hls_dir).mkdir(...)` at import (`ffmpeg_player.py:23`) | Fine on Windows, but creates the directory as a side effect of importing the module — keep in mind for test isolation (set `JUKEBOX_HLS_DIR` when running tests natively). |

### Gap 4 — uvicorn loop selection

Covered above: never run native mode with `--reload` or `--workers > 1`.
Consider an explicit startup guard that fails fast with a clear message if the
running loop can't spawn subprocesses, instead of failing on the first track.

### Gap 5 — Network shares under a Windows service

Native Windows reads UNC paths (`\\192.168.x.x\Media\Music`) directly — an
improvement over Docker's CIFS volumes and drive-letter mapping. But a service
running as `LocalSystem` can't see the logged-in user's mapped drive letters
or saved SMB credentials. The service must run as the user's account (or a
dedicated account with share access), and roots should be configured as UNC
paths rather than mapped drive letters.

### Gap 6 — Database portability between modes

`media_roots.path` and `media_files.file_path` store absolute paths as seen by
the backend (`/media/library1/...` in Docker vs `P:\Music\...` natively). A
database or backup moved between modes will show every file as missing. If
cross-mode migration matters, add an admin "remap root path" operation that
rewrites the prefix in both tables. (Whether a rescan would re-link existing
`media` rows via the multi-path dedup key — preserving play history — was
**not verified**.)

### Gap 7 — Port and firewall

Windows has no privileged-port restriction, so binding 80/443 doesn't need
admin rights — but port 80 is often held by `http.sys`/IIS (PID 4, "System").
The installer must add Windows Firewall inbound rules for TCP 80/443 (and UDP
5353 for mDNS) or LAN clients can't connect. The HTTPS cert matters for PWA
install-to-home-screen.

### Pre-existing issue that applies to both modes

The `%05d` segment filename vs `stream?????.ts` glob overflow (CLAUDE.md →
Known Risks → "Output-pipe drain" note) is not Windows-specific; it affects a
native install identically.

Minor: `backup_service.py:96` calls `tar.extractall()` without a `filter`
argument, which emits a `DeprecationWarning` (default behavior changes in
Python 3.14). Relevant if a native bundle ships Python ≥ 3.14.

---

## Packaging & distribution

- **Python runtime:** Windows embeddable Python + pre-installed wheels, or
  PyInstaller. Embeddable Python keeps Alembic migrations and `pip`-style
  yt-dlp upgrades simple; PyInstaller complicates both.
- **FFmpeg:** ship a Windows build with libx264. GPL builds carry
  redistribution obligations (source offer / license notices) — review before
  distributing.
- **deno.exe** and **yt-dlp** alongside.
- **Frontend:** ship the prebuilt `frontend/dist/` produced in CI — no Node on
  the user's machine.
- **Installer:** e.g. Inno Setup — installs files, creates data dirs, registers
  the service or startup shortcut, adds firewall rules, optionally adds an AV
  exclusion for the HLS dir.
- **Updates:** Docker mode updates via `scripts/update-jukebox.sh` + rebuild;
  native mode needs its own updater (download new installer, stop service,
  replace, migrate, restart).
- **Logs:** supervisord routes all output to Docker logs today; native mode
  needs rotating log files in the data dir.

---

## Trade-offs of supporting two install modes

| | Docker (today) | Native Windows |
|---|---|---|
| RAM overhead | WSL2 VM + Docker Desktop (~1–2+ GB) | App only |
| Prerequisites | Docker Desktop, virtualization/WSL2 | Installer only |
| `jukebox.local` on LAN | Unreliable on Docker Desktop for Windows | Works via zeroconf (to verify) |
| NAS libraries | CIFS named volumes / drive-letter mounts | UNC paths directly (service account caveat) |
| Isolation | Container | None — shares the host |
| Toolchain consistency | Pinned Debian FFmpeg/Python in image | Must pin bundled versions or behavior (encodes, flags) drifts |
| Pause / file semantics | POSIX (`SIGSTOP`, unlink-while-open) | Windows-specific code paths required |
| Updates | Rebuild image | Custom updater |
| Testing burden | One target | Two targets on every release |

### Keeping the Windows-specific surface small

If implemented, confine platform differences to a few seams so the rest of the
codebase stays shared:

1. **Process control** — suspend/kill in `FFmpegPlayer` (SIGSTOP vs
   psutil suspend).
2. **Paths/defaults** — platform-aware defaults in `config.py`; use
   `settings.ffmpeg_bin` / `ffprobe_bin` everywhere.
3. **Static + HLS serving** — a FastAPI serving layer usable in native mode
   (Docker keeps nginx), with share-delete opens and the segment sweeper.
4. **mDNS** — zeroconf in native mode (Docker keeps Avahi).
5. **Launcher** — native equivalent of `entrypoint.sh` (migrations, queue
   clear, yt-dlp update, cert generation), ideally with startup steps moved
   into shared Python so both modes run the same code.

Add a `windows-latest` CI job running `pytest` (already green natively) plus a
short HLS smoke test based on the Appendix B probe.

---

## Proposed implementation phases (if un-tabled)

1. **Shared hardening (helps both modes):** platform-aware config defaults;
   `ffmpeg_bin`/`ffprobe_bin` used everywhere; Windows pause via psutil
   suspend + tests; startup guard for subprocess-capable event loop.
2. **Native serving:** FastAPI serves SPA + HLS (TARGETDURATION rewrite,
   no-cache headers, SPA fallback, `FILE_SHARE_DELETE` opens) + stale-segment
   sweeper; Windows CI job with HLS smoke test.
3. **Native runtime:** launcher (migrations, queue clear, cert, yt-dlp
   update), zeroconf `jukebox.local`, Windows service registration, log files,
   multi-drive folder browser, root-path remap tool.
4. **Distribution:** installer (bundled Python/FFmpeg/deno/yt-dlp/dist),
   firewall rules, updater, licensing review, docs
   (`docs/development-setup.md`, `docs/environment-variables.md`, a new
   `docs/windows-native.md`).

## Open questions / not yet verified

- Jukebox container's actual memory on a low-RAM machine, and whether a
  `.wslconfig` cap alone resolves the reports.
- End-to-end native playback of real library files (only a synthetic encode
  was tested), including video tracks and cover-art stills.
- psutil `suspend()` behavior with the pause → seek-restart flow.
- nginx-for-Windows / Caddy file share modes vs FFmpeg segment deletion.
- Windows Defender impact on the HLS directory.
- `python-zeroconf` coexistence with Windows' built-in mDNS responder.
- Whether rescanning a moved database re-links existing `media` rows.

---

## Appendix A — Reproducing the native checks

From PowerShell, with Python 3.11+, FFmpeg on PATH, and backend dependencies
installed (`pip install -e ".[dev]"` in `backend/`). Point every writable path
at a scratch directory so nothing lands in the repo or at a drive root:

```powershell
$sp = "$env:TEMP\jukebox-native"; New-Item -ItemType Directory -Force $sp | Out-Null
$env:PYTHONDONTWRITEBYTECODE = "1"
$env:JUKEBOX_DB_PATH    = "$sp\jukebox.db"
$env:JUKEBOX_HLS_DIR    = "$sp\hls"
$env:JUKEBOX_COVERS_DIR = "$sp\covers"
$env:JUKEBOX_BACKUP_PATH = "$sp\backups"

# 1. Test suite
cd backend
python -m pytest -q -p no:cacheprovider

# 2. Migrations + boot (single worker, no --reload)
alembic upgrade head
python -m uvicorn app.main:app --host 127.0.0.1 --port 8765
# in another shell: Invoke-WebRequest http://127.0.0.1:8765/api/now-playing

# 3. HLS segment-lock probe (Appendix B saved as hls_win_test.py)
python hls_win_test.py            # runs both reader modes
python hls_win_test.py py_open    # or a single mode
```

## Appendix B — HLS segment-lock probe script

<details>
<summary><code>hls_win_test.py</code> (Windows only)</summary>

```python
"""Native-Windows HLS feasibility probe for Jukebox.

Runs FFmpeg with the same HLS flags FFmpegPlayer uses (0.5s segments,
delete_segments, temp-file playlist rename) while a reader thread holds the
playlist / newest segment open the way a web server would. Reports FFmpeg
delete/rename errors, leftover segment count, and FFmpeg peak memory.

Mode "py_open":    reader uses builtin open() (no FILE_SHARE_DELETE) — what
                   Starlette FileResponse / StaticFiles would do.
Mode "share_del":  reader uses CreateFileW with FILE_SHARE_DELETE — what a
                   Windows-aware server does.
"""
import ctypes
import ctypes.wintypes as wt
import re
import shutil
import subprocess
import sys
import threading
import time
from pathlib import Path

BASE = Path(__file__).parent / "hls_test"
DURATION = 20
LIST_SIZE = 6

k32 = ctypes.WinDLL("kernel32", use_last_error=True)
k32.CreateFileW.restype = wt.HANDLE
k32.CreateFileW.argtypes = [wt.LPCWSTR, wt.DWORD, wt.DWORD, wt.LPVOID, wt.DWORD, wt.DWORD, wt.HANDLE]
k32.ReadFile.argtypes = [wt.HANDLE, wt.LPVOID, wt.DWORD, ctypes.POINTER(wt.DWORD), wt.LPVOID]
k32.CloseHandle.argtypes = [wt.HANDLE]
INVALID = wt.HANDLE(-1).value


class PMC(ctypes.Structure):
    _fields_ = [("cb", wt.DWORD), ("PageFaultCount", wt.DWORD),
                ("PeakWorkingSetSize", ctypes.c_size_t), ("WorkingSetSize", ctypes.c_size_t),
                ("QuotaPeakPagedPoolUsage", ctypes.c_size_t), ("QuotaPagedPoolUsage", ctypes.c_size_t),
                ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t), ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                ("PagefileUsage", ctypes.c_size_t), ("PeakPagefileUsage", ctypes.c_size_t)]


def peak_ws_mb(pid: int) -> float:
    psapi = ctypes.WinDLL("psapi")
    h = k32.OpenProcess(0x0400 | 0x0010, False, pid)
    if not h:
        return -1
    pmc = PMC()
    pmc.cb = ctypes.sizeof(PMC)
    psapi.GetProcessMemoryInfo(h, ctypes.byref(pmc), pmc.cb)
    k32.CloseHandle(h)
    return pmc.PeakWorkingSetSize / 1048576


def read_share_delete(path: Path) -> None:
    # GENERIC_READ, share READ|WRITE|DELETE, OPEN_EXISTING
    h = k32.CreateFileW(str(path), 0x80000000, 0x1 | 0x2 | 0x4, None, 3, 0, None)
    if h == INVALID or h is None:
        return
    try:
        buf = ctypes.create_string_buffer(65536)
        n = wt.DWORD()
        k32.ReadFile(h, buf, 65536, ctypes.byref(n), None)
        time.sleep(0.25)  # hold open like a slow client download
        k32.ReadFile(h, buf, 65536, ctypes.byref(n), None)
    finally:
        k32.CloseHandle(h)


def read_py_open(path: Path) -> None:
    try:
        with open(path, "rb") as f:
            f.read(65536)
            time.sleep(0.25)
            f.read()
    except OSError:
        pass


def reader(hls: Path, mode: str, stop: threading.Event) -> None:
    fn = read_share_delete if mode == "share_del" else read_py_open
    while not stop.is_set():
        fn(hls / "stream.m3u8")
        segs = sorted(hls.glob("stream?????.ts"))
        if segs:
            fn(segs[-1])   # newest (still being written / about to be listed)
            fn(segs[0])    # oldest (next to be deleted)


def run(mode: str) -> dict:
    hls = BASE / mode
    shutil.rmtree(hls, ignore_errors=True)
    hls.mkdir(parents=True)
    cmd = [
        "ffmpeg", "-y", "-hide_banner",
        "-re", "-f", "lavfi", "-i", "testsrc2=s=1280x720:r=25",
        "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100",
        "-t", str(DURATION),
        "-c:v", "libx264", "-preset", "fast", "-crf", "23",
        "-c:a", "aac", "-b:a", "128k",
        "-g", "13", "-keyint_min", "13", "-sc_threshold", "0",
        "-f", "hls", "-hls_time", "0.5", "-hls_list_size", str(LIST_SIZE),
        "-hls_flags", "delete_segments",
        "-hls_segment_filename", str(hls / "stream%05d.ts"),
        "-start_number", "0",
        str(hls / "stream.m3u8"),
    ]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    stop = threading.Event()
    t = threading.Thread(target=reader, args=(hls, mode, stop), daemon=True)
    t.start()
    peak = 0.0
    out_chunks = []
    drain = threading.Thread(target=lambda: out_chunks.append(proc.stdout.read()), daemon=True)
    drain.start()
    while proc.poll() is None:
        peak = max(peak, peak_ws_mb(proc.pid))
        time.sleep(0.5)
    stop.set()
    t.join(timeout=5)
    drain.join(timeout=5)
    out = b"".join(out_chunks).decode(errors="replace")
    errs = [l for l in out.splitlines()
            if re.search(r"fail|denied|error|cannot|could not", l, re.I)]
    leftover = len(list(hls.glob("stream?????.ts")))
    return {"mode": mode, "exit": proc.returncode, "ffmpeg_peak_ws_mb": round(peak),
            "error_lines": len(errs), "sample_errors": errs[:6],
            "leftover_segments": leftover, "expected_about": LIST_SIZE}


if __name__ == "__main__":
    modes = sys.argv[1:] or ["py_open", "share_del"]
    for m in modes:
        r = run(m)
        print(r)
```

</details>

Output from the 2026-09-13 run:

```
{'mode': 'py_open', 'exit': 0, 'ffmpeg_peak_ws_mb': 309, 'error_lines': 1, 'sample_errors': ['[hls muxer @ ...] failed to delete old segment ...\\py_open/stream00001.ts: Permission denied'], 'leftover_segments': 8, 'expected_about': 6}
{'mode': 'share_del', 'exit': 0, 'ffmpeg_peak_ws_mb': 306, 'error_lines': 0, 'sample_errors': [], 'leftover_segments': 7, 'expected_about': 6}
```

---

## Sources

- [uvicorn discussion #2346 — `create_subprocess_exec` NotImplementedError with `--reload` on Windows](https://github.com/Kludex/uvicorn/discussions/2346)
- [FastAPI discussion #7770 — asyncio subprocess from BackgroundTask](https://github.com/fastapi/fastapi/discussions/7770)
- [Docker on Windows is eating your RAM — `.wslconfig` limits](https://www.rostand.dev/blog/docker-memory-limit-windows-wsl2)
- [Configuring Docker Desktop memory and CPU limits on Windows](https://oneuptime.com/blog/post/2026-02-08-how-to-configure-docker-desktop-memory-and-cpu-limits-on-windows/view)
- [Vmmem / VmmemWSL high memory fix (`autoMemoryReclaim`)](https://blog.gridinsoft.com/vmmem-high-memory-and-cpu-solved/)
- [FFmpeg ticket #4900 — HLS `delete_segments` errors](https://fftrac-bg.ffmpeg.org/ticket/4900)
- [`-hls_flags delete_segments` broken on Windows (locking issue)](https://ffmpeg.zeranoe.com/forum/viewtopic.php?t=4916)
- [nginx for Windows (beta status, select/poll)](https://nginx.org/en/docs/windows.html)
- [python-zeroconf](https://github.com/python-zeroconf/python-zeroconf)
- [zeroconf-local-hostnames — advertising custom `.local` names](https://github.com/Winand/zeroconf-local-hostnames)
- [Servy vs. NSSM vs. WinSW](https://dev.to/aelassas/servy-vs-nssm-vs-winsw-2k46)
