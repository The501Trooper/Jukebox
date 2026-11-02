# Research: muted video in the Now Playing card (#88)

> **Built (2026-11-01):** a canvas mirror in `components/VideoPreview.tsx`. It's on by default. Each person can turn it off in Display settings; the admin decides for the kiosk (Admin → App → Kiosk). See the "Measured in Docker" section below.

**Question:** when a video is playing, could the Now Playing card on remotes (phones, tablets, the kiosk) show the video, without sound, in place of the cover? What would it cost the server and the clients?

**Short answer:** yes, and cheaply.
- **Server:** no extra work.
- **Network:** no extra traffic. Every remote already downloads the stream today.
- **Phones, tablets and PCs:** the only new cost is actually showing the frames, which their hardware decoders handle easily.
- **Weak machines:** the one real risk is a low-power kiosk with no hardware video decoding. That can be handled with an off switch and an automatic fallback to the cover.

## What happens today

- **Remotes already download the stream.** Every page except `/player` already runs the stream, in a hidden, muted, 0×0 `<video>` (`StreamPlayer`, `audioEnabled=false`). That's what makes switching to `/player` gap-free. So every open remote tab is already pulling the same HLS stream as the TV.
- **Bitrate**, measured on the production container with the real encode settings (0.5 s segments, 720p, 128k AAC):

  | What's playing | Bitrate |
  |---|---|
  | Audio track (still cover + AAC) | about 1.1 Mbit/s |
  | Music video ("Eat It", standard definition, low motion) | about 1.5 Mbit/s |
  | Busier HD video | probably 2–4 Mbit/s (the encoder uses CRF 23, a quality setting, not a fixed bitrate) |

- **Server cost of a preview: none.** It's the same segments, served as static files by nginx. There's no second encode or rendition.

## What a preview would add

| | Today (hidden) | With preview |
|---|---|---|
| Server CPU | — | **no change** |
| Network per remote | the full stream | **no change** (the same stream; nothing downloaded twice) |
| Decode on the remote | the browser may skip work for a video nobody can see (not measured) | 720p H.264 at 25 fps, decoded for real |
| Drawing | none | a ~200 px thumbnail, about 10–15 redraws a second |

- **Phones, tablets and PCs from the last decade:** 720p H.264 is hardware-decoded, so this is negligible. There is a small battery cost while a video plays and the page is on screen.
- **Low-power kiosk:** without hardware decoding, for example a Raspberry Pi-class board running Chromium, 720p decoding in software can take most of a core. Mitigations:
  - Draw only while the page is visible (`document.hidden`).
  - Watch `getVideoPlaybackQuality().droppedVideoFrames` and fall back to the cover if the device can't keep up.
  - Add a per-device "Video preview" on/off switch in Display settings.
- **Measured in Docker** (later, on a test container built from the branch, with a 720p test video, in Google Chrome):
  - Chrome already fully decodes the hidden video on a remote page: the stream played in real time (6 s in 6 s) at 25 fps with 0 dropped frames.
  - The canvas preview changed at every sample.
  - So the "hidden" column above is really "decoded" today, and the preview's only added cost is drawing the thumbnail.

## How to build it (options)

1. **Canvas mirror (recommended).**
   - A `<canvas>` in the card draws frames from the existing hidden `<video>`, using `requestVideoFrameCallback` and `drawImage`, at about 10–15 fps.
   - Nothing is downloaded or decoded twice, and the never-unmount `StreamPlayer` stays untouched.
   - It works in Chrome, Edge, Firefox and Safari. The stream is same-origin, so the canvas isn't blocked.
2. **`video.captureStream()` into a second `<video>`.** Also no second download, but Safari/iOS doesn't support `captureStream` on media elements.
3. **A second hls.js player.** This doubles the download and the decode. Rejected.
4. **Move or reposition the one `<video>` over the card.** Fragile: the card scrolls with the queue column, and `StreamPlayer` must never unmount.

## Details to settle when building

- **Timing:** the preview shows the remote's own copy of the stream, about 2–3 s behind live, like the TV. It can drift from the TV by about a second, which is fine for a thumbnail.
- **Shape:** videos are 16:9, but the card's cover slot is square. Either letterbox the video or widen the slot while a video plays.
- **Track changes:** `StreamPlayer` already freezes on `now_playing_changed`. The canvas should go back to the cover until the new track's first frame arrives.
- **Bumpers:** decide whether the short videos between songs get a preview too. The cards already treat them separately.

## Side note

Because remotes already pull the stream continuously, 10 open phones mean about 11–15 Mbit/s of LAN traffic from the jukebox. That's fine on a home network. If it ever matters, remotes could stop loading the stream until someone opens `/player`, at the cost of a short gap when they do.
