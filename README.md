# StreamPulse

Live stream statistics, Wi-Fi smoothing and keyboard-to-controller for cloud gaming in Microsoft Edge.

StreamPulse is an Edge extension for cloud games played in the browser. It puts a live overlay on top of the game with frame rate, ping, packet loss, the video codec with its profile and level, whether your graphics card decodes the stream in hardware, and a bandwidth viewer with graphs and data usage. It can also smooth out Wi-Fi jitter, and it lets you play controller-only games with a keyboard and mouse.

It is made for JioGames Cloud. Because it reads Edge's own WebRTC statistics instead of anything specific to one site, it should also work with other services that stream to the browser over WebRTC, such as Xbox Cloud Gaming, GeForce NOW, Boosteroid and Amazon Luna.

![The Full detail overlay on a game stream, with keyboard-to-controller on and Wi-Fi smoothing at 70 ms](docs/screenshots/hero.png)

## Features

**Stream statistics overlay**

- Four views: Mini (one line), Compact, Full detail and Graphs. Alt+Shift+M switches between them.
- Codec with profile and level (H.264, H.265, AV1, VP9, VP8), the codecs the server offers next to the ones Edge accepts, and loss repair (NACK, RTX, RED, FEC).
- Decoder: hardware or software, the GPU's video engine (NVIDIA NVDEC, AMD VCN, Intel Quick Sync), the GPU model and decode time.
- Bandwidth viewer: live download and upload graph, session average and peak, data used and data per hour.
- Network: ping, jitter, packet loss, retransmissions, route (direct or relay, UDP or TCP) and encryption.
- Latency budget: how many milliseconds the network, buffer, decoder and display each add.
- A grade from A to F, and tips for problems such as Wi-Fi lag spikes, VPNs, relayed routes and software decoding.
- Stays on top of fullscreen games, and works when the game plays inside a frame from another site.

**Wi-Fi smoothing**

- A video buffer from 0 to 300 ms, with presets and an adaptive mode that grows when the link gets rough and shrinks once it is clean.
- Requests to the game server for a bitrate ceiling, a preferred video codec and stereo audio.
- Applies only on game sites, so video calls are never changed.

**Keyboard to controller**

- A virtual standard gamepad driven by your keys, with mouse aim on the right stick.
- Profiles for shooters, racing and arcade games, a visual editor to rebind any button, and profile import and export.

**Also**

- Keeps the screen awake during a stream and asks before you leave the page.
- Blocks F5, Ctrl+R and Alt+Left or Right while you play.
- Toolbar badge with live bitrate, frame rate or ping; CSV and JSON export; summaries of your last 30 sessions.

## Screenshots

<table>
  <tr>
    <td valign="top"><img src="docs/screenshots/overlay-compact.png" width="268" alt="Compact view: grade, frame rate, bitrate graph, ping, packet loss, jitter, buffer, decode time, codec and decoder"><br><sub>Compact</sub></td>
    <td valign="top"><img src="docs/screenshots/overlay-graphs.png" width="354" alt="Graphs view: download and upload, ping and jitter, frame rate and the latency budget"><br><sub>Graphs, the bandwidth viewer</sub></td>
  </tr>
  <tr>
    <td colspan="2"><img src="docs/screenshots/overlay-mini.png" width="372" alt="Mini view: one line with grade, frame rate, ping, bitrate, packet loss and codec"><br><sub>Mini</sub></td>
  </tr>
</table>

The toolbar popup has live readings, codec, decoder, data used and the latency budget, with quick switches for the overlay, Wi-Fi smoothing, the controller and the current site, plus CSV and JSON export.

<img src="docs/screenshots/popup.png" width="300" alt="Toolbar popup with live readings, codec, decoder, data used, latency budget and quick switches">

![Settings page: the controller map, where you select a button and press the key you want for it](docs/screenshots/settings-controller.png)

More settings: [Network](docs/screenshots/settings-network.png) and [This PC](docs/screenshots/settings-pc.png), which shows the codecs your graphics card decodes in hardware.

These screenshots come from the test page described under [Development and tests](#development-and-tests): a simulated stream that the same PC sends and receives, so ping is near zero and upload matches download.

## Install

StreamPulse isn't in the Edge Add-ons store, so you load it in developer mode. It takes about a minute.

1. Download **StreamPulse-1.1.0.zip** from the [latest release](https://github.com/abhiramgcos/StreamPulse/releases/latest) and extract it to a folder you'll keep, for example `Documents\StreamPulse`. Edge runs the extension from that folder, so leave it in place. You can also clone this repository and use its `StreamPulse` folder.
2. Open `edge://extensions`.
3. Turn on **Developer mode**.
4. Select **Load unpacked** and choose the folder that contains `manifest.json`.
5. Optional: select the Extensions button in the toolbar, then the eye icon next to StreamPulse, to pin it.

A welcome page opens with the keyboard shortcuts. To update, replace the files in the folder and select **Reload** on the StreamPulse card in `edge://extensions`.

Requires Microsoft Edge 120 or newer.

## Use

Open your game, for example `https://cloudplay.jiogames.com`, and start playing. The overlay appears in the top-left corner as soon as the video stream starts. Select the StreamPulse button in the toolbar for live readings, quick switches and export.

| Shortcut | What it does |
| --- | --- |
| Alt+Shift+H | Show or hide the overlay |
| Alt+Shift+M | Switch the view: Mini, Compact, Full detail, Graphs |
| Alt+Shift+K | Turn keyboard to controller on or off |
| Alt+Shift+N | Switch the smoothing profile |

The shortcuts also work while a game holds the keyboard in fullscreen. Change them at `edge://extensions/shortcuts`. To move the overlay, pick a corner in the popup or select **Drag to place**.

## What the overlay shows

<img src="docs/screenshots/overlay-full.png" width="620" alt="Full detail view with sections for video, codec, decoder, audio, bandwidth, network, latency, controls and tips">

**Full detail** shows everything Edge reports:

| Section | Readings |
| --- | --- |
| Video | Resolution; frames decoded, received and actually shown on screen; frame pacing; drops and freezes; key frames; quantizer |
| Codec | Format with profile and level, payload type and clock, the codecs the server offers and the ones Edge accepts, loss repair (NACK, RTX, RED, ULPFEC, PLI), rate control |
| Decoder | Hardware or software, the video engine (NVIDIA NVDEC, AMD VCN, Intel Quick Sync through Direct3D 11), GPU model, decode time |
| Audio | Codec, bitrate, jitter, concealed audio, buffer |
| Bandwidth | Live download and upload graph, session average and peak, data used, data per hour at the current rate, input messages per second |
| Network | Ping, jitter, packet loss, retransmissions, route (direct or relay, UDP or TCP), encryption |
| Latency | Where the milliseconds go between the server and your screen: network, buffer, decode, display |
| Controls | Smoothing, codec and bitrate requests, and the virtual controller with live input |
| Tips | Automatic diagnosis: TCP or relay routes, VPNs, regular Wi-Fi lag spikes, bufferbloat, packet loss, software decoding, slow decoding, freezes, Wi-Fi roaming, a preferred codec the server doesn't offer, H.265 turned off in Edge |

**Mini** is one line: grade, frame rate, ping, bitrate, loss and codec. **Compact** adds a bitrate graph, jitter, buffer, decode time and the decoder. **Graphs** is the bandwidth viewer: download and upload, ping and jitter, and frame rate over the last minute (up to 5 minutes in settings), with average, peak and data used.

The grade (A to F) sums up loss, jitter, ping, frame rate, freezes and decode time. Problems carry a shape as well as a color: a triangle for a warning, a diamond for serious, a square for critical.

The same data is also in the toolbar badge (live bitrate, frame rate or ping), in **Export CSV** and **Export JSON** in the popup, and in **Settings, Sessions**, which keeps a summary of your last 30 streams.

## Wi-Fi smoothing

Smoothing applies only on game sites (**Settings, Network, Game sites**), so video calls are never changed. JioGames Cloud, Xbox Cloud Gaming, GeForce NOW, Boosteroid, Amazon Luna, Blacknut, Ubitus, Shadow and now.gg are on the list by default.

| Profile | Effect |
| --- | --- |
| Lowest latency | Default. Edge and the game server decide. |
| Light | Holds about 30 ms of video to absorb small hiccups. |
| Wi-Fi | Holds about 70 ms. Evens out typical Wi-Fi jitter. |
| Maximum | Holds about 150 ms. For crowded networks and slow-paced games. |
| Adaptive | Raises the buffer when jitter, loss or freezes appear, and lowers it by 5 ms a second once the link is clean. |
| Custom | A fixed buffer from 0 to 300 ms. |

Also in **Settings, Network**:

- **Bitrate request** asks the server to stay under a rate so a busy Wi-Fi link doesn't overflow.
- **Preferred video codec** asks for H.264, H.265, AV1, VP9 or VP8 first. **Settings, This PC** shows which codecs your graphics card decodes in hardware. If the stream uses another codec, a tip in the overlay says why: the server doesn't offer it, the server picked something else, or Edge has it turned off.
- **Ask for stereo audio**.

**H.265 in Edge.** Edge leaves H.265 out of game streams unless it starts with a switch, even when your graphics card decodes H.265 in hardware. Settings shows **Off in Edge** next to H.265 in that case. To turn it on, close every Edge window and run:

```powershell
msedge --enable-features=WebRtcAllowH265Receive
```

Edge then accepts H.265 until you close it. If Edge keeps running in the background, turn off **Startup boost** in `edge://settings/system` first. Whether you get H.265 still depends on the service: the overlay's Codec section shows what the server offers.

These three are requests that the server may ignore, and they take effect when the next stream starts. A browser extension can't change your router or Windows networking. For the biggest Wi-Fi gains, use 5 GHz or 6 GHz, stay near the router, and turn on SQM or Smart Queue on the router if it has it.

## Keyboard to controller

Turn it on with Alt+Shift+K or in the popup. StreamPulse presents a standard gamepad to the game page and drives it from your keys. Bound keys go to the virtual controller only; every other key still reaches the game.

Default profile, **Shooter and action**:

| Controller | Keys |
| --- | --- |
| Left stick | W A S D |
| Right stick | Mouse (click the game to lock the mouse, Esc to release), or I J K L |
| A, B, X, Y | Space; C or Backspace; R or E; F |
| LT, RT | Right click, left click |
| LB, RB | Q, G |
| Left and right stick press | Left Shift, V |
| D-pad | Arrow keys or 1 2 3 4 |
| View, Menu | Tab or M; Enter or P |

There are also **Racing** (W and S on the triggers, steering that ramps up smoothly) and **Arcade and fighting** profiles. In **Settings, Controller** you can:

- Rebind any button by selecting it and pressing a key or mouse button.
- Tune mouse aim: sensitivity, anti-deadzone, curve and smoothing.
- Duplicate, import and export profiles.

Esc is never bound because it leaves fullscreen and mouse lock. Ctrl+W closes the tab no matter what, so keep Ctrl out of profiles.

## Session guard

- Keeps the screen awake while a stream is live.
- Asks before you leave the page during a stream.
- Blocks F5, Ctrl+R and Alt+Left or Right while you play. The toolbar buttons still work.

## Privacy and permissions

- StreamPulse has no servers, accounts or analytics, and makes no network requests of its own. Settings and session history stay in Edge's extension storage on your PC.
- It runs on all sites because a game's video often plays in a frame from another domain. JioGames Cloud, for example, runs games through partner players. On pages without a WebRTC video stream it stays idle.
- Permissions: `storage` for settings, `power` to keep the screen awake, `alarms` for a periodic cleanup.

## Troubleshooting

- **No overlay**: the stream hasn't started yet, the overlay is hidden (Alt+Shift+H), or the site is paused (popup, **Pause StreamPulse here**).
- **Decoder says "by capability test"**: Edge hides the decoder name from pages that aren't using a camera or microphone. StreamPulse then asks Edge whether this codec decodes in hardware on your graphics card.
- **Software decoding**: turn on **Use graphics acceleration when available** in `edge://settings/system`, or pick a preferred codec marked Hardware in **Settings, This PC**.
- **The game doesn't see the controller**: turn on **Connect the controller before the stream starts** in **Settings, Controller**, and check that the site is in the game sites list. Some games want a button press (Space for A) before they switch to controller input.
- **The stream uses H.264 although you picked H.265 or AV1**: open Full detail. **Server** lists the codecs the game server offers and **Edge** the ones Edge accepts; the tip below says which side is missing it.
- **More detail**: **Settings, This PC** has buttons for `edge://webrtc-internals`, `edge://gpu` and `edge://media-internals`.

## How it works

- `inject/page-hook.js` runs in the page before the game's own scripts. It wraps `RTCPeerConnection`, polls `getStats()` once a second, sets the receive buffer (`RTCRtpReceiver.jitterBufferTarget`) and codec order (`setCodecPreferences`), writes the bitrate and stereo requests into the session description, and serves the virtual gamepad through `navigator.getGamepads()`.
- `content/metrics.js` turns raw statistics into per-second rates, codec and decoder descriptions, the grade, the latency budget and the tips.
- `content/hud.js` draws the overlay in a closed shadow root, shown as a popover in the browser's top layer so it stays above fullscreen video.
- `content/content.js` connects the page hook to settings, the overlay, session history and shortcuts. When the game plays in a frame from another site, its statistics go through the service worker to the overlay in the top frame.
- `background/service-worker.js` handles the shortcuts, the frame relay, the toolbar badge and keep-awake.

Plain JavaScript, Manifest V3, no build step and no dependencies.

## Project layout

```text
StreamPulse/              the extension: load this folder in Edge
  manifest.json
  inject/page-hook.js     runs in the game page (WebRTC, smoothing, virtual gamepad)
  content/                metrics, overlay and glue code
  background/             service worker
  popup/  options/        toolbar popup and settings page
  shared/                 settings, presets, formatting and shared styles
  icons/
tests/
  run-edge.mjs            end-to-end tests in a headless Edge
  pages/                  a simulated game stream and a cross-origin frame host
  make-icons.mjs          draws the toolbar icons
docs/screenshots/         the images in this README
```

## Development and tests

Edit the files, then select **Reload** on the StreamPulse card in `edge://extensions`.

`tests/run-edge.mjs` starts a headless Edge with the extension loaded and drives it over the Chrome DevTools Protocol. The test page `tests/pages/loopback.html` plays a simulated game stream through a real WebRTC connection inside the page: a canvas racing scene, a tone and a 125 Hz input channel. Every check runs against Edge's real `getStats()` data: the overlay over fullscreen video, a stream inside a cross-origin frame, the smoothing buffer, the bitrate request reaching the sender, the virtual controller, shortcuts, export, the popup and the settings page.

You need Microsoft Edge and Node.js 22 or newer.

```powershell
node tests/run-edge.mjs
```

```powershell
node tests/run-edge.mjs hud remap
```

```powershell
node tests/run-edge.mjs docs
```

The first runs every check (about 4 minutes), the second only the steps you name (`hud`, `modes`, `fullscreen`, `keys`, `move`, `smoothing`, `remap`, `export`, `popup`, `netcontrols`, `codecs`, `iframe`, `options`), and the third refreshes the images in `docs/screenshots`. Set `SP_EDGE` to the path of `msedge.exe` if Edge isn't in its default Windows location, and `SP_EDGE_FLAGS` to add Edge switches, for example `--enable-features=WebRtcAllowH265Receive` to run the codec checks with H.265 on. Screenshots from test runs go to `tests/shots`, which isn't committed.

`node tests/make-icons.mjs StreamPulse/icons` redraws the toolbar icons.

## Known limits

- Tested in Edge 158 on Windows 11 against the simulated stream above.
- Edge hides the decoder's name from web pages, so hardware or software decoding comes from Edge's own capability check for the codec, resolution and frame rate in use.
- The bitrate, codec and stereo settings are requests, and the game server decides whether to follow them. The smoothing buffer is applied by Edge itself.
- A game player that streams without WebRTC shows no overlay.
- Keyboard to controller works with games that read the browser's Gamepad API.

## Credits

The feature list was inspired by the roadmap of [JCloudPlay](https://github.com/1nv1sibl3/JCloudPlay), a desktop client for JioGames Cloud. StreamPulse is a separate implementation for Edge and shares no code with it.

## License

[MIT](LICENSE).

StreamPulse is an independent project. It isn't affiliated with Microsoft, Reliance Jio, JioGames or any game streaming service.
