"""
FFmpegPlayer — replaces Liquidsoap as the streaming backend.

Each track is encoded by a separate FFmpeg subprocess. HLS segment numbers
keep incrementing across track restarts (via -start_number) so hls.js sees
a continuous stream despite the per-track subprocess boundary.
"""
import asyncio
import logging
import os
import re
import signal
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
                if self._paused:
                    # A SIGSTOPped process won't respond to SIGTERM until
                    # continued — SIGKILL works on stopped processes too,
                    # and we're discarding this process's output anyway.
                    self._process.kill()
                else:
                    self._process.terminate()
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
        Returns True if the track completed naturally, False if skipped.
        """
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

        seek_offset = 0.0
        skipped = False
        stalled = False
        drain_task: Optional[asyncio.Task] = None

        while True:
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
                # SIGCONT.
                self._restart_event.clear()
                seek_offset = self.get_position() or 0.0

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

                if self._paused_at is not None:
                    self._cumulative_paused_duration += time.monotonic() - self._paused_at
                    self._paused_at = None
                self._paused = False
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
                if stalled or self._paused:
                    # A wedged process (e.g. blocked on a stalled NAS read) may not
                    # respond to SIGTERM — go straight to SIGKILL. The watchdog
                    # already called kill() once; this covers the case where the
                    # process object's returncode hasn't been reaped yet. A
                    # SIGSTOPped process also won't respond to SIGTERM until
                    # continued, so SIGKILL it directly too.
                    self._process.kill()
                else:
                    self._process.terminate()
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

        if self._process and self._process.returncode not in (0, None):
            output_str = self._output_tail_text()
            if output_str:
                # Log last 1500 chars of FFmpeg output for debugging
                logger.error("FFmpeg output (last 1500 chars):\n%s", output_str[-1500:])

        logger.info(
            "FFmpeg done   media_id=%d  exit=%s  skipped=%s  stalled=%s",
            media_id, self._process.returncode, skipped, stalled,
        )

        self._process = None
        self._current = None
        self._update_segment_counter()
        return not skipped and not stalled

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
        hls_dir = settings.hls_dir
        segment_filename = f"{hls_dir}/stream%05d.ts"
        playlist = f"{hls_dir}/stream.m3u8"
        vf = (
            "scale=1280:720:force_original_aspect_ratio=decrease,"
            "pad=1280:720:(ow-iw)/2:(oh-ih)/2"
        )
        common_hls = [
            "-f", "hls",
            "-hls_time", "0.5",        # 0.5 s segments → ~1–3 s latency
            "-hls_list_size", "120",   # keep 60 s of segments in the playlist (120 × 0.5 s)
            # 120 segments (60 s window) gives hls.js enough time to fetch segments
            # even after retrying a 404 several times (hls.js default: 6 retries × 1 s
            # each = 6 s). A 10 s window (20 segments) was too short — by the time
            # hls.js finished retrying a segment, it was already gone from the window.
            "-hls_flags", "delete_segments",
            "-hls_segment_filename", segment_filename,
            "-start_number", str(self._segment_counter),
            playlist,
        ]

        # Force a keyframe every 13 video frames (= 0.52 s at 25 fps) so HLS can
        # actually split at the requested 0.5 s boundary.  Without this, libx264
        # uses its default GOP (~250 frames = 10 s) and segments end up 10 s long.
        gop_flags = ["-g", "13", "-keyint_min", "13", "-sc_threshold", "0"]

        if media_type == "VIDEO":
            return [
                "ffmpeg", "-y",
                *seek_flags,
                "-re", "-i", file_path,
                "-c:v", "libx264", "-preset", "fast", "-crf", "23",
                # 4:2:0 always: cover JPEGs are often yuvj444p and libx264 would keep
                # that ("High 4:4:4"), which TVs/phones can't decode -> silent track.
                "-pix_fmt", "yuv420p",
                "-r", "25",                          # force CFR output — VFR sources drift without this
                "-c:a", "aac", "-b:a", "128k",
                # Hold the last frame + 4s of trailing silence. The player
                # intentionally stays ~1.5-2s behind the live edge
                # (liveSyncDurationCount), so when this track ends and the
                # client freezes playback on the now_playing_changed event,
                # it lands inside this padding instead of clipping real
                # content from the last couple of seconds.
                "-af", "aresample=async=1000,apad=pad_dur=4",  # resync audio to video timestamps, then pad
                "-avoid_negative_ts", "make_zero",   # B-frame timestamps can break TS muxing
                "-vf", f"{vf},tpad=stop_mode=clone:stop_duration=4",
                *gop_flags,
                *common_hls,
            ]
        elif cover_art_path:
            return [
                "ffmpeg", "-y",
                "-loop", "1", "-i", cover_art_path,
                *seek_flags,
                "-re", "-i", file_path,
                "-c:v", "libx264", "-preset", "fast", "-tune", "stillimage", "-crf", "28",
                "-pix_fmt", "yuv420p",
                "-c:a", "aac", "-b:a", "128k",
                # Pad 4s of trailing silence so -shortest's cutoff lands inside
                # the padding rather than mid-GOP-segment in the real audio,
                # and so the client's post-track-end freeze (which lands
                # ~1.5-2s behind the live edge) doesn't clip real audio.
                # Also buys the next track's FFmpeg extra startup time before
                # the live edge stalls.
                "-af", "apad=pad_dur=4",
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
                "-c:a", "aac", "-b:a", "128k",
                "-af", "apad=pad_dur=4",
                "-shortest",
                "-vf", vf,
                *gop_flags,
                *common_hls,
            ]


# Singleton used across the app lifetime
ffmpeg_player = FFmpegPlayer()
