"""
FFmpegPlayer — replaces Liquidsoap as the streaming backend.

Each track is encoded by a separate FFmpeg subprocess. HLS segment numbers
keep incrementing across track restarts (via -start_number) so hls.js sees
a continuous stream despite the per-track subprocess boundary.
"""
import asyncio
import hashlib
import logging
import os
import re
import signal
import tempfile
import time
from collections import deque
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

from app.config import settings

logger = logging.getLogger(__name__)

# Ensure HLS output directory exists on import
Path(settings.hls_dir).mkdir(parents=True, exist_ok=True)

# Watchdog tuning: if FFmpeg stops writing new HLS segments for this long
# (e.g. because the source file lives on a NAS share that hung mid-read),
# treat the process as wedged and kill it so the playback loop can advance.
STALL_TIMEOUT = 20.0       # seconds without a new segment before declaring a stall
STALL_GRACE_PERIOD = 20.0  # seconds to allow FFmpeg to produce its first segment
STALL_CHECK_INTERVAL = 5.0 # how often the watchdog checks

# How many bytes of FFmpeg output (stdout+stderr merged) to retain for error
# logging. The output pipe MUST be drained continuously during playback (see
# _drain_output) — an unread pipe fills after ~200KB (measured: OS pipe +
# asyncio StreamReader buffers) and FFmpeg then blocks on write() and stops
# encoding entirely, which the stall watchdog eventually kills, cutting long /
# high-output (e.g. VFR music video) tracks off mid-song.
OUTPUT_TAIL_BYTES = 262144  # keep ~last 256KB (well over the 1500 chars we log)

# HLS segment files are named stream%05d.ts — the padding is a minimum, so
# the counter can grow past 5 digits.
_SEGMENT_NAME = re.compile(r"stream(\d+)\.ts")

# Segments to keep on disk behind the newest one when pruning leftovers from
# finished tracks: 2x the -hls_list_size window (240 × 0.5s = 2 min), so a
# client lagging behind the live edge never 404s on a segment it was handed.
SEGMENT_RETAIN_COUNT = 240

# SIGSTOP is POSIX-only (used to truly suspend the FFmpeg subprocess on
# pause). It doesn't exist in the `signal` module on native Windows. The
# production container is always Linux, but the test suite may run natively
# on Windows during development — fall back to `None` so `_send_signal`
# becomes a harmless no-op there instead of raising AttributeError on
# attribute access.
SIGSTOP = getattr(signal, "SIGSTOP", None)

# Output frame size. Cover art is pre-rendered to exactly this size.
VIDEO_FILTER = (
    "scale=1280:720:force_original_aspect_ratio=decrease,"
    "pad=1280:720:(ow-iw)/2:(oh-ih)/2"
)

# Pre-rendered covers (see _prepare_cover). Kept small: one per recent album.
COVER_CACHE_DIR = Path(tempfile.gettempdir()) / "jukebox-covers"
COVER_CACHE_MAX_FILES = 64
COVER_PRERENDER_TIMEOUT = 15.0


@dataclass
class TrackInfo:
    queue_item_id: int
    media_id: int
    duration: float
    started_at: float  # monotonic clock


class FFmpegPlayer:
    def __init__(self) -> None:
        self._process: Optional[asyncio.subprocess.Process] = None
        self._skip_event: asyncio.Event = asyncio.Event()
        self._stall_event: asyncio.Event = asyncio.Event()
        self._restart_event: asyncio.Event = asyncio.Event()
        self._segment_counter: int = 0
        self._current: Optional[TrackInfo] = None
        self._paused: bool = False
        self._paused_at: Optional[float] = None
        self._cumulative_paused_duration: float = 0.0
        self._resumed_at: Optional[float] = None
        # Position when the last run_track() returned, for play history
        # (get_position() is None by then).
        self.last_position: Optional[float] = None
        # Rolling tail of the current FFmpeg process's merged stdout/stderr,
        # filled by _drain_output(). Bounded to ~OUTPUT_TAIL_BYTES.
        self._output_tail: deque[bytes] = deque()

    @property
    def now_playing(self) -> Optional[TrackInfo]:
        return self._current

    @property
    def paused(self) -> bool:
        return self._paused

    @paused.setter
    def paused(self, value: bool) -> None:
        if value == self._paused:
            return  # No state change

        if value:
            # Transitioning to paused: suspend FFmpeg (SIGSTOP) so it stops
            # reading input and writing HLS segments entirely, then record
            # when the pause started for position bookkeeping.
            self._send_signal(SIGSTOP)
            self._paused_at = time.monotonic()
            self._paused = True
            return

        # Transitioning to resumed.
        if self._process is None or self._process.returncode is not None:
            # Nothing actively playing — just clear bookkeeping.
            if self._paused_at is not None:
                self._cumulative_paused_duration += time.monotonic() - self._paused_at
                self._paused_at = None
            self._paused = False
            return

        # A SIGSTOPped `-re` FFmpeg process doesn't account for time spent
        # suspended — its real-time pacing clock keeps running while
        # stopped, so simply SIGCONTing it makes it think it's far "behind
        # schedule" and race through the rest of the file as fast as
        # possible to catch up. Instead, request run_track() to restart
        # FFmpeg with a fresh process seeked (-ss) to the current position,
        # which gets a fresh real-time clock. `_paused` stays True until
        # run_track() actually performs the restart.
        self._restart_event.set()

    @property
    def holding_pause(self) -> bool:
        """Paused with no resume in flight — what clients should be told.

        `paused` stays True until run_track() finishes the restart, but a client
        that re-syncs in that window must not think playback is still paused.
        """
        return self._paused and not self._restart_event.is_set()

    def _send_signal(self, sig: Optional[int]) -> None:
        """Send a signal to the current FFmpeg process, if any and still alive."""
        if sig is None:
            return  # SIGSTOP/SIGCONT unavailable on this platform (e.g. native Windows)
        if self._process is None or self._process.returncode is not None:
            return
        try:
            os.kill(self._process.pid, sig)
        except ProcessLookupError:
            pass

    def get_position(self) -> Optional[float]:
        """Estimate playback position from elapsed wall-clock time, accounting for pause duration."""
        if self._current is None:
            return None

        elapsed = time.monotonic() - self._current.started_at

        # Account for cumulative paused time (time we've already paused for)
        adjusted_elapsed = elapsed - self._cumulative_paused_duration

        # If currently paused, don't advance beyond current pause start
        if self._paused and self._paused_at is not None:
            adjusted_elapsed -= (time.monotonic() - self._paused_at)

        return min(adjusted_elapsed, self._current.duration)

    async def skip(self) -> None:
        """Signal the current track to stop immediately."""
        self._skip_event.set()
        if self._process is not None and self._process.returncode is None:
            try:
                # SIGKILL, never SIGTERM. On SIGTERM FFmpeg writes a final
                # playlist, which left stream.m3u8 empty (or ending in
                # EXT-X-ENDLIST) for the ~0.9 s until the next track's first
                # segment: players reloading then hit a fatal parse error or
                # were told the stream had ended. Killed, it leaves the last
                # live playlist in place. (SIGKILL also works on a SIGSTOPped
                # process, and a skipped track's output is discarded anyway.)
                self._process.kill()
            except ProcessLookupError:
                pass

    async def run_track(
        self,
        queue_item_id: int,
        media_id: int,
        file_path: str,
        media_type: str,          # "AUDIO" or "VIDEO"
        cover_art_path: Optional[str],
        duration: float,
    ) -> bool:
        """
        Encode one track to HLS via FFmpeg.
        Returns True if the track completed naturally, False if it was skipped,
        stalled or FFmpeg failed.
        """
        self.last_position = None
        # Number on from whatever is on disk. A fresh player (the backend
        # restarted without the container) otherwise started again at 0:
        # players saw a playlist older than what they'd loaded, never took
        # it for the next track, and old segment files were overwritten.
        self._update_segment_counter()
        self._skip_event.clear()
        self._stall_event.clear()
        self._restart_event.clear()
        self._paused = False
        self._paused_at = None
        self._cumulative_paused_duration = 0.0
        self._resumed_at = None
        self._current = TrackInfo(
            queue_item_id=queue_item_id,
            media_id=media_id,
            duration=duration,
            started_at=time.monotonic(),
        )
        if cover_art_path:
            # After _current is set (now-playing must report this track, and
            # a skip meanwhile still lands), but the clock restarts after it:
            # a slow pre-render isn't played time.
            cover_art_path = await self._prepare_cover(cover_art_path)
            self._current.started_at = time.monotonic()

        seek_offset = 0.0
        skipped = False
        stalled = False
        drain_task: Optional[asyncio.Task] = None

        while True:
            spawn_start = self._segment_counter
            cmd = self._build_cmd(file_path, media_type, cover_art_path, seek_offset)
            logger.info("FFmpeg start  media_id=%d  %s  (seek=%.1fs)", media_id, file_path, seek_offset)
            logger.debug("FFmpeg command: %s", " ".join(cmd))

            try:
                self._process = await asyncio.create_subprocess_exec(
                    *cmd,
                    stdout=asyncio.subprocess.PIPE,
                    stderr=asyncio.subprocess.STDOUT,
                )
            except Exception as exc:
                logger.error("Failed to start FFmpeg: %s", exc)
                self._current = None
                return False

            # Drain the output pipe continuously so FFmpeg never blocks on a full
            # pipe (which would freeze encoding). Fresh task + tail per spawn.
            self._output_tail.clear()
            drain_task = asyncio.create_task(self._drain_output(self._process.stdout))

            proc_task = asyncio.create_task(self._process.wait())
            skip_task = asyncio.create_task(self._skip_event.wait())
            watchdog_task = asyncio.create_task(self._watchdog(time.time()))
            restart_task = asyncio.create_task(self._restart_event.wait())
            done, pending = await asyncio.wait(
                {proc_task, skip_task, watchdog_task, restart_task},
                return_when=asyncio.FIRST_COMPLETED,
            )
            for t in pending:
                t.cancel()

            skipped = self._skip_event.is_set()
            stalled = self._stall_event.is_set()

            if not skipped and not stalled and proc_task not in done and restart_task in done:
                # Resume requested while paused: tear down this (SIGSTOPped)
                # process and restart fresh, seeked to the current (frozen)
                # position. See the `paused` setter for why we can't just
                # SIGCONT. Restart where the last finished segment ends, which
                # is where every player's buffer ends: the clock position is
                # ~1 s further on (the segment in progress at the pause is
                # never published), so seeking there skipped ~1 s of the song.
                # (Not checked against the clock: FFmpeg's output trails it
                # by its startup time after every restart, so a "sanity"
                # fallback to the clock re-opened the hole.)
                published = self._published_end(spawn_start, seek_offset)
                if published is not None:
                    seek_offset, last_sn = published
                else:
                    seek_offset, last_sn = self.get_position() or 0.0, None

                if self._process.returncode is None:
                    try:
                        self._process.kill()
                    except ProcessLookupError:
                        pass
                    try:
                        await asyncio.wait_for(self._process.wait(), timeout=5.0)
                    except asyncio.TimeoutError:
                        pass

                # This process is done; its drain task will hit EOF and finish.
                # A fresh one starts on the next spawn.
                if drain_task is not None:
                    drain_task.cancel()

                self._update_segment_counter()
                if last_sn is not None:
                    self._continue_after_segment(last_sn)

                if self._paused_at is not None:
                    self._cumulative_paused_duration += time.monotonic() - self._paused_at
                    self._paused_at = None
                self._paused = False
                self._restart_event.clear()
                self._cumulative_paused_duration = 0.0
                self._resumed_at = time.time()
                self._current.started_at = time.monotonic() - seek_offset

                continue  # respawn FFmpeg at the new seek offset

            break

        if stalled:
            logger.error(
                "FFmpeg stalled (no new HLS segment for >%.0fs)  media_id=%d  %s",
                STALL_TIMEOUT, media_id, file_path,
            )

        if (skipped or stalled) and self._process.returncode is None:
            try:
                # SIGKILL: see skip() for why not SIGTERM. skip() and the
                # watchdog already sent it; this covers a process object
                # whose returncode hasn't been reaped yet. (A second SIGTERM
                # here used to land mid-way through FFmpeg writing its final
                # playlist, leaving stream.m3u8 empty.)
                self._process.kill()
                await asyncio.wait_for(self._process.wait(), timeout=5.0)
            except (ProcessLookupError, asyncio.TimeoutError):
                try:
                    self._process.kill()
                except ProcessLookupError:
                    pass

        # The process has now exited (or been killed), so its output pipe is at
        # EOF and the drain task will finish on its own. Wait briefly for the
        # final bytes to land in the rolling tail, then log it on failure.
        if drain_task is not None:
            try:
                await asyncio.wait_for(asyncio.shield(drain_task), timeout=2.0)
            except asyncio.TimeoutError:
                # Don't catch CancelledError: if run_track itself is being
                # cancelled (e.g. app shutdown), that must propagate.
                drain_task.cancel()

        if self._process and self._process.returncode not in (0, None) and not skipped:
            output_str = self._output_tail_text()
            if output_str:
                # Log last 1500 chars of FFmpeg output for debugging
                logger.error("FFmpeg output (last 1500 chars):\n%s", output_str[-1500:])

        logger.info(
            "FFmpeg done   media_id=%d  exit=%s  skipped=%s  stalled=%s",
            media_id, self._process.returncode, skipped, stalled,
        )

        failed = self._process.returncode != 0 and not skipped and not stalled
        if failed:
            logger.error("FFmpeg failed  media_id=%d  exit=%s", media_id, self._process.returncode)

        self.last_position = self.get_position()
        self._process = None
        self._current = None
        self._update_segment_counter()
        return not skipped and not stalled and not failed

    async def _prepare_cover(self, cover_art_path: str) -> Optional[str]:
        """
        Return a 1280x720 JPEG of the cover, rendered once and cached.

        The encode loops the cover image as its video input and decodes it
        again for every output frame (25 a second). A 4–13 MP cover held the
        encoder at 0.4–0.7x real time, so the music stuttered. Some covers are
        also GIF data under a .jpg name, which FFmpeg opens with the gif
        demuxer, and that has no -loop option, so the track failed instantly.
        Pre-rendering fixes both.

        Returns None (play over the plain background) if the cover can't be
        rendered, so a bad cover never stops the music.
        """
        try:
            st = os.stat(cover_art_path)
        except OSError:
            logger.warning("Cover art not found: %s", cover_art_path)
            return None
        key = hashlib.sha1(f"{cover_art_path}|{st.st_size}|{st.st_mtime_ns}".encode()).hexdigest()[:20]
        out = COVER_CACHE_DIR / f"{key}.jpg"
        if out.exists():
            os.utime(out)  # keep recently used covers in the cache
            return str(out)

        COVER_CACHE_DIR.mkdir(parents=True, exist_ok=True)
        tmp = out.with_suffix(".tmp.jpg")
        cmd = [
            "ffmpeg", "-y", "-v", "error",
            "-i", cover_art_path,
            "-frames:v", "1",
            "-vf", VIDEO_FILTER,
            "-q:v", "3",
            str(tmp),
        ]
        try:
            proc = await asyncio.create_subprocess_exec(
                *cmd, stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.PIPE,
            )
            try:
                _, err = await asyncio.wait_for(proc.communicate(), timeout=COVER_PRERENDER_TIMEOUT)
            except asyncio.TimeoutError:
                proc.kill()
                await proc.wait()
                logger.warning("Cover pre-render timed out: %s", cover_art_path)
                tmp.unlink(missing_ok=True)
                return None
        except OSError as exc:
            logger.warning("Cover pre-render could not start: %s", exc)
            return None
        if proc.returncode != 0 or not tmp.exists():
            logger.warning(
                "Cover pre-render failed (exit %s): %s %s",
                proc.returncode, cover_art_path, (err or b"").decode(errors="replace")[-300:],
            )
            tmp.unlink(missing_ok=True)
            return None
        os.replace(tmp, out)
        self._prune_cover_cache()
        return str(out)

    @staticmethod
    def _prune_cover_cache() -> None:
        try:
            files = sorted(COVER_CACHE_DIR.glob("*.jpg"), key=lambda p: p.stat().st_mtime)
        except OSError:
            return
        for path in files[:-COVER_CACHE_MAX_FILES]:
            path.unlink(missing_ok=True)

    @staticmethod
    def _published_end(start_number: int, seek_offset: float) -> Optional[tuple[float, int]]:
        """
        Where the current process's published stream ends, from stream.m3u8:
        (track position, last segment number). The position is its seek offset
        plus the duration of every segment it has listed; segments that slid
        out of the playlist window count at the listed segments' average
        length. None if the playlist isn't this process's.
        """
        try:
            text = (Path(settings.hls_dir) / "stream.m3u8").read_text()
        except OSError:
            return None
        seq = re.search(r"#EXT-X-MEDIA-SEQUENCE:(\d+)", text)
        durations = [float(d) for d in re.findall(r"#EXTINF:([\d.]+)", text)]
        if seq is None or not durations or int(seq.group(1)) < start_number:
            return None
        first = int(seq.group(1))
        slid_out = first - start_number
        position = seek_offset + slid_out * (sum(durations) / len(durations)) + sum(durations)
        return position, first + len(durations) - 1

    def _continue_after_segment(self, last_sn: int) -> None:
        """
        Number the restarted process's segments straight on from `last_sn`,
        the last published one, and delete anything after it (the segment
        FFmpeg was writing when it was frozen is on disk but never listed).

        hls.js lines up a live playlist with no segments in common with the
        last one it saw only when its first sequence number is exactly the
        old last + 1. Past a gap it guesses each missing segment at the
        target duration (1 s, against 0.52 s real), placing the new segments
        seconds out: players stalled, waited, or jumped a hole after resume.
        """
        hls_dir = Path(settings.hls_dir)
        for path in hls_dir.iterdir():
            match = _SEGMENT_NAME.fullmatch(path.name)
            if match and int(match.group(1)) > last_sn:
                path.unlink(missing_ok=True)
        self._segment_counter = last_sn + 1

    async def _drain_output(self, stream: asyncio.StreamReader) -> None:
        """
        Continuously read FFmpeg's merged stdout/stderr so it never blocks on
        write() (see OUTPUT_TAIL_BYTES). Retains only a bounded rolling tail of
        the output for error logging. Exits when the pipe reaches EOF (i.e. the
        process has closed its output, which happens when it exits or is killed).
        """
        total = 0
        while True:
            chunk = await stream.read(65536)
            if not chunk:
                break
            self._output_tail.append(chunk)
            total += len(chunk)
            while total > OUTPUT_TAIL_BYTES and len(self._output_tail) > 1:
                total -= len(self._output_tail.popleft())

    def _output_tail_text(self) -> str:
        return b"".join(self._output_tail).decode(errors="replace")

    def _latest_segment_mtime(self) -> Optional[float]:
        """
        Return the time the most recent HLS segment was written, if any.

        FFmpeg rewrites stream.m3u8 every time it finishes a segment, so the
        playlist's mtime tracks the newest segment. Stat'ing that one file
        keeps this O(1) — it runs on the event loop every STALL_CHECK_INTERVAL,
        and globbing a directory of thousands of segments blocked the loop for
        ~100ms per check in production.
        """
        try:
            return (Path(settings.hls_dir) / "stream.m3u8").stat().st_mtime
        except FileNotFoundError:
            return None

    async def _watchdog(self, started_at: float) -> None:
        """
        Kill the current FFmpeg process if it stops writing new HLS segments.

        FFmpeg normally writes a new segment every ~0.5s (see -hls_time). If a
        source file is on a stalled NAS share (or FFmpeg otherwise wedges),
        the process can sit forever in `process.wait()`, freezing the playback
        loop on the current track. After STALL_GRACE_PERIOD has elapsed, if no
        new segment has appeared in STALL_TIMEOUT seconds, treat the process as
        hung: set `_stall_event` and kill it so `run_track` can return.
        """
        while True:
            await asyncio.sleep(STALL_CHECK_INTERVAL)
            if self._process is None or self._process.returncode is not None:
                return

            if self._paused:
                # FFmpeg is SIGSTOPped — it's expected to write no segments
                # while paused. Don't treat this as a stall.
                continue

            now = time.time()

            # If we just resumed, treat that moment as the new activity
            # reference and give FFmpeg a fresh grace period to write its
            # first post-resume segment — otherwise a stale pre-pause
            # segment mtime could immediately look like a stall.
            effective_reference_start = started_at
            if self._resumed_at is not None:
                effective_reference_start = max(started_at, self._resumed_at)
                if now - self._resumed_at < STALL_GRACE_PERIOD:
                    continue

            if now - effective_reference_start < STALL_GRACE_PERIOD:
                continue

            latest = self._latest_segment_mtime()
            reference = latest if latest is not None else effective_reference_start
            if now - reference > STALL_TIMEOUT:
                self._stall_event.set()
                try:
                    self._process.kill()
                except ProcessLookupError:
                    pass
                return

    def _update_segment_counter(self) -> None:
        """
        Advance the segment counter past any .ts files already on disk, and
        prune segments that have fallen far behind the live edge.

        `stream%05d.ts` is only zero-padded to 5 digits — past 99999 FFmpeg
        writes 6+ digit names, so match any number of digits (a fixed
        `stream?????.ts` glob went blind after ~14h of cumulative streaming).

        `-hls_flags delete_segments` only cleans up while that FFmpeg process
        is running, so every finished track leaves its last ~hls_list_size
        segments behind. A fresh FFmpeg's playlist never references a previous
        process's segments, so anything more than SEGMENT_RETAIN_COUNT behind
        the newest one is unreachable and safe to delete.
        """
        hls_dir = Path(settings.hls_dir)
        segments: list[tuple[int, Path]] = []
        for path in hls_dir.iterdir():
            match = _SEGMENT_NAME.fullmatch(path.name)
            if match:
                segments.append((int(match.group(1)), path))
        if not segments:
            return

        max_num = max(num for num, _ in segments)
        self._segment_counter = max_num + 1

        for num, path in segments:
            if num <= max_num - SEGMENT_RETAIN_COUNT:
                path.unlink(missing_ok=True)

    def _build_cmd(
        self,
        file_path: str,
        media_type: str,
        cover_art_path: Optional[str],
        seek_offset: float = 0.0,
    ) -> list[str]:
        # -ss before -i seeks the input itself, giving the new process a
        # fresh real-time (-re) pacing clock starting at this position —
        # used when restarting FFmpeg after a pause (see `paused` setter).
        seek_flags = ["-ss", f"{seek_offset:.3f}"] if seek_offset > 0 else []
        # A seeked process starts its timestamps at zero again. Players that
        # were paused mid-track would get segments far behind where they
        # stopped, which hls.js appends out of reach: playback stalls until the
        # stall watchdog resets the stream. Offsetting by the seek keeps the
        # track's timeline continuous, so a paused player just carries on.
        # make_zero would undo the offset, so a seeked video uses
        # make_non_negative (B-frame timestamps are positive after the offset).
        ts_flags = ["-output_ts_offset", f"{seek_offset:.3f}"] if seek_offset > 0 else []
        negative_ts = "make_non_negative" if seek_offset > 0 else "make_zero"
        hls_dir = settings.hls_dir
        segment_filename = f"{hls_dir}/stream%05d.ts"
        playlist = f"{hls_dir}/stream.m3u8"
        vf = VIDEO_FILTER
        common_hls = [
            *ts_flags,
            "-f", "hls",
            "-hls_time", "0.5",        # 0.5 s segments → ~1–3 s latency
            "-hls_list_size", "120",   # keep 60 s of segments in the playlist (120 × 0.5 s)
            # 120 segments (60 s window) gives hls.js enough time to fetch segments
            # even after retrying a 404 several times (hls.js default: 6 retries × 1 s
            # each = 6 s). A 10 s window (20 segments) was too short — by the time
            # hls.js finished retrying a segment, it was already gone from the window.
            # omit_endlist: a track's natural end mustn't tell players the
            # stream is over while the next track's FFmpeg starts.
            "-hls_flags", "delete_segments+omit_endlist",
            "-hls_segment_filename", segment_filename,
            "-start_number", str(self._segment_counter),
            playlist,
        ]

        # Force a keyframe every 13 video frames (= 0.52 s at 25 fps) so HLS can
        # actually split at the requested 0.5 s boundary.  Without this, libx264
        # uses its default GOP (~250 frames = 10 s) and segments end up 10 s long.
        gop_flags = ["-g", "13", "-keyint_min", "13", "-sc_threshold", "0"]

        # Always stereo. AAC can't signal some layouts in its ADTS header: a
        # 5.1(side) source (common with AC-3 music videos) gets channel_config=0,
        # the browser rejects the audio SourceBuffer, and hls.js stalls with a
        # black screen and no sound.
        audio_flags = ["-c:a", "aac", "-b:a", "128k", "-ac", "2"]

        # 4 s of trailing silence, paced in real time by arealtime. -re only
        # paces reading the input file, so apad's silence used to come out
        # all at once: FFmpeg exited ~0.6 s after the music ended, and players
        # (1.5–3 s behind) froze on the track change with the song's last
        # seconds unplayed. The live edge also jumped ~5 s, past hls.js's
        # latency limit, so it skipped ahead.
        pad = "apad=pad_dur=4,arealtime"

        if media_type == "VIDEO":
            # -tune zerolatency (no look-ahead, no B-frames): a new video
            # reached the 4 segments players wait for after 5.6–7.5 s by
            # default, 2.4–4.7 s with it, which is that much less silence
            # between songs. A resume restart publishes its first segment in
            # ~0.9–1.3 s instead of 3.4–4.5 s, inside what players buffered.
            # Bitrate is ~33–50% higher (1–2.3 Mb/s), fine on a LAN. (Pacing
            # a restart with realtime/arealtime instead of -re was tried:
            # on an MPEG-PS file arealtime held the first segment 8 s, then
            # burst.)
            return [
                "ffmpeg", "-y",
                *seek_flags,
                "-re", "-i", file_path,
                "-c:v", "libx264", "-preset", "fast", "-tune", "zerolatency", "-crf", "23",
                # 4:2:0 always: cover JPEGs are often yuvj444p and libx264 would keep
                # that ("High 4:4:4"), which TVs/phones can't decode -> silent track.
                "-pix_fmt", "yuv420p",
                "-r", "25",                          # force CFR output — VFR sources drift without this
                *audio_flags,
                # Hold the last frame + 4s of trailing silence. The player
                # intentionally stays ~1.5-2s behind the live edge
                # (liveSyncDurationCount), so when this track ends and the
                # client freezes playback on the now_playing_changed event,
                # it lands inside this padding instead of clipping real
                # content from the last couple of seconds.
                "-af", f"aresample=async=1000,{pad}",  # resync audio to video timestamps, then pad
                "-avoid_negative_ts", negative_ts,   # B-frame timestamps can break TS muxing
                "-vf", f"{vf},tpad=stop_mode=clone:stop_duration=4",
                *gop_flags,
                *common_hls,
            ]
        elif cover_art_path:
            return [
                "ffmpeg", "-y",
                # A pre-rendered 1280x720 JPEG (see _prepare_cover), so
                # decoding it for every frame is cheap.
                "-loop", "1", "-framerate", "25", "-i", cover_art_path,
                *seek_flags,
                "-re", "-i", file_path,
                "-c:v", "libx264", "-preset", "fast", "-tune", "stillimage", "-crf", "28",
                "-pix_fmt", "yuv420p",
                *audio_flags,
                # Pad 4s of trailing silence so -shortest's cutoff lands inside
                # the padding rather than mid-GOP-segment in the real audio,
                # and so the client's post-track-end freeze (which lands
                # ~1.5-2s behind the live edge) doesn't clip real audio.
                # Also buys the next track's FFmpeg extra startup time before
                # the live edge stalls.
                "-af", pad,
                "-shortest",
                "-vf", vf,
                *gop_flags,
                *common_hls,
            ]
        else:
            # No cover art — dark solid-colour background
            color_filter = "color=c=0x1a1a2e:s=1280x720:r=25"
            return [
                "ffmpeg", "-y",
                "-f", "lavfi", "-i", color_filter,
                *seek_flags,
                "-re", "-i", file_path,
                "-c:v", "libx264", "-preset", "fast", "-crf", "28",
                "-pix_fmt", "yuv420p",
                *audio_flags,
                "-af", pad,
                "-shortest",
                "-vf", vf,
                *gop_flags,
                *common_hls,
            ]


# Singleton used across the app lifetime
ffmpeg_player = FFmpegPlayer()
