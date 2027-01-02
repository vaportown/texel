# Texel VST3

Use **TuneBuild → Texel** on a MIDI track. Load a `.vstpreset` from
[tune.build/texel](https://tune.build/texel) through a host that supports VST3
presets, or try the 72 factory sounds in the macOS editor. Saving a session
stores the patch, including its name, fitted model, and control values. You
can reopen it without the source audio or a network connection.

Play **Hit** for one pass through the sound. Hold a **Note** to sustain its
body at the pitch you play. Hold **Texture** to scan the shape back and forth
at its original pitch. The Tune control shifts all three modes. Changing
patches stops active voices, so save edits before switching. To let notes
decay under a held key, switch off **Loop** on the Keys tab. At full
**Key speed**, playing an octave higher doubles the speed and raises
the pitched and noisy parts of the sound together.

Drag up or right to turn a dial. **Tune** moves in semitones.
Hold Shift for fine adjustments, including pitches between semitones.
Double-click a continuous dial to reset it. Click **Loop** to switch it
on or off. With a dial focused, use the arrow keys for single steps.

Tune and Color light up from their center marks. The other dials fill
clockwise. While you drag, the pointer controls that dial and the host
can automate the others. Releasing the pointer restores the host value.

## Play a movement or a mapped instrument

Choose **Metal pulse** in the macOS menu and sustain a chord. Turn Motion
to change the path speed and Noise to change the coupling between bodies.
Under Modulation, turn **Source** up to hear the exciter. Hosts list this
control as **Neural** (ID 21). For phase sounds, Noise adjusts feedback.
For grain clouds, it adjusts scatter. The wheel adds to these amounts.
Color controls the material, frequency ratio, or grain length. Pressure
raises the vertical position. Each of the four voices follows its own path.

Load a full keyboard or kit preset from the [instrument builder](../README.md#build-a-playable-instrument).
These instruments have twelve voices. Set Motion below center for tremolo
or above center for vibrato. Time changes pitch and speed together.
Color, Noise, and pressure adjust brightness. Neural has no effect on
prepared layers and is disabled in the Mac editor. The host saves the
controls and audio data together. Use the browser builder to edit the
mapping, sources, or gesture itself.

## Change the strike

Choose **Deep kick** and open **Strike**. Play a key after each change to compare **Soft mallet**, **Captured**, and **Hard stick**. **Contact hardness** moves between them. **Body damping** shortens the ring. The Damping dial under Space affects reverb separately.

The tab appears in **Hit** mode for detailed patches with a single quick impact and a decaying tone up to five seconds long. Each edit stops active voices and updates the detailed curves. The plug-in keeps the automation assignments for the 36 sound parameters. You can use **Reset strike** after closing and reopening the panel. Loading a saved preset or session makes the saved sound the starting point for further edits.

## Build on macOS

Run these commands from the repository root with Xcode, CMake 3.25 or later,
and Node.js 22 or later. The script builds a universal plug-in for macOS 13
or later and leaves the host's plug-in folders untouched.

```sh
git clone --depth 1 --branch v3.8.1_build_84 https://github.com/steinbergmedia/vst3sdk.git ../vst3sdk
git -C ../vst3sdk submodule update --init --depth 1 base cmake pluginterfaces public.sdk
export VST3_SDK="$PWD/../vst3sdk"
npm ci --ignore-scripts
bash plugin/build-mac.sh
build/vst3/texel-check "$PWD/build/vst3/VST3/Release/Texel.vst3" --editor
```

The build runs Steinberg's validator, loads the compiled module in an SDK
host, and compares stereo output against the WebAssembly renderer for each
factory sound, a fitted test signal, and two edited taps. The final command exercises the
embedded editor in an offscreen WebKit view. These checks use memory buffers
and leave audio devices alone.

To try the build in a DAW, copy `build/vst3/VST3/Release/Texel.vst3` to
`~/Library/Audio/Plug-Ins/VST3/` and rescan plug-ins. Use one copy per
machine to avoid conflicts with the system installer.

## Change the Mac dials

The Mac build verifies and embeds the [compiled dials](blood/dials.wasm).
You only need Blood 0.0.29 and `wasm-ld` on your path to rebuild them.
Run these commands from the repository root after changing
[the renderer](blood/dials.blood).

```sh
sh plugin/blood/build.sh
node --test test/dials.test.mjs
npm run test:browser
```

The first command runs the Blood checks offline and updates the module
and [checksums](blood/SHA256SUMS). Include both with source changes.
The browser test needs the [Playwright builds](../AGENTS.md). It drags
outside a dial and checks the browser controls with WebAssembly disabled.
Rebuild the plug-in and run `texel-check` with `--editor` to inspect all
35 dials, two views of one controller, host automation, and interruptions.

Each editor has a separate Blood WebAssembly instance. It computes values
from pointer movement and paints the visible dials into a shared scratch
buffer. [The adapter](blood/adapter.js) copies each tile into a canvas.
The [editor](../web/editor.js) supplies the text, focus, preset browser,
spectrum, and keyboard. If WebKit disables WebAssembly, it draws the
browser dials. The [host bridge](Panel.mm) brackets each drag with
`beginEdit` and `endEdit`. The C++ processor renders audio independently.

## Package for macOS

Build the universal plug-in with its validator first. Use a private build
directory on a local Mac volume that supports hard links. The commands
below run from the repository root. They create a per-user disk image and
an optional system installer without installing either.

```sh
bash plugin/package-mac.sh --local-dmg
bash plugin/package-mac.sh --local
(cd build/vst3 && shasum -a 256 -c Texel-0.4.1-macOS-local.dmg.sha256)
node --test plugin/package-release.test.mjs
```

Local builds have ad hoc signatures. Keep them for development. The script
validates a copy of both plug-in slices, checks the class ID and licenses,
runs the Steinberg validator, and compares the mounted or extracted plug-in
byte for byte. It also runs `texel-check` and compares native and web renders.
Disk images mount read-only without opening Finder.
The test suite uses synthetic certificates and mock Apple tools.

For a separate packaging folder, export `VST3_BUNDLE` with the path to
the built `Texel.vst3` and `VST3_TOOLS` with the build directory containing
`bin/Release/validator`, `texel-check`, and `Steinberg-LICENSE.txt`. Pass the fresh output directory as the final
argument to each command. Keep the selected inputs and output folder
together for recovery.

### Release a disk image

On an authorized release Mac, export `APPLE_DEVELOPER_ID` with a full
Developer ID Application identity or its 40-digit SHA-1 certificate
identifier. For a SHA-1 identifier, also export `APPLE_TEAM_ID` with the
10-character team ID. Export `NOTARY_PROFILE` with the name of a saved
Keychain profile for `notarytool`. This path needs only the Application
identity.

```sh
bash plugin/package-mac.sh --sign-dmg
bash plugin/package-mac.sh --release-dmg
bash plugin/package-mac.sh --verify-dmg
```

`--sign-dmg` signs the hardened plug-in and disk image with a secure
timestamp and keeps the candidate private. `--release-dmg` signs if needed,
submits the image once, and waits up to 30 minutes. It checks the submission
ID and SHA-256 against Apple's decision, staples a copy, validates the
ticket, and asks Gatekeeper to assess the image. `--verify-dmg` checks the
packaged copy again. After release review and a test on a separate Mac,
distribute only `Texel-0.4.1-macOS.dmg` and its `.sha256` file.

To install, quit the audio host and open the disk image. In Finder, choose
**Go > Go to Folder** and enter `~/Library/Audio/Plug-Ins/VST3/`. Create
the folder if needed. Back up any earlier version, drag `Texel.vst3` into
the folder, and eject the disk image. Reopen the host and rescan. Keep
one copy across all plug-in search paths.

### Resume a submission

```sh
bash plugin/package-mac.sh --resume-dmg
```

The resume command reuses the saved ID and never uploads. Keep the hidden
release receipt and the private signing folder printed by the script. If
the upload response was lost, find the ID with
`xcrun notarytool history --keychain-profile "$NOTARY_PROFILE"` and pass
`NOTARY_ID="$submission_id"` to the resume command. The service must
confirm the exact candidate digest before the script adopts that ID.
If no record exists, confirm there is no pending upload before starting
in a fresh directory. For a rejection, inspect `notarization.json`, correct
the cause, and package a new build.

### Release a system installer

Use the same commands without the `-dmg` suffix. Export
`APPLE_INSTALLER_ID` with the full Developer ID Installer identity for
the same team. The installer targets
`/Library/Audio/Plug-Ins/VST3/Texel.vst3`. The script rejects installer
scripts and relocation. Verify an upgrade on a disposable Mac before
publishing `Texel-0.4.1-macOS.pkg` and its `.sha256` file.

## Build on Linux

Use the same SDK checkout, Node.js, CMake, and a C++17 compiler. Linux hosts
use their own parameter controls. The shared WebKit view requires macOS.

```sh
cmake -S plugin -B build/vst3 -DVST3_SDK="$PWD/../vst3sdk" -DCMAKE_BUILD_TYPE=Release
cmake --build build/vst3 --target Texel validator texel-check -j 3
bundle="$PWD/build/vst3/VST3/Release/Texel.vst3"
build/vst3/bin/Release/validator "$bundle"
build/vst3/texel-check "$bundle"
node plugin/compare.mjs build/vst3/texel-check "$bundle"
```

## Host contract

Texel accepts MIDI notes and writes 32-bit floating-point stereo at 8 to
384 kHz. The VST3 class ID is `544558454C314A7D996C8D734EC251A3`. The
component state for one patch comes from [`encodePatch`](../src/patch.mjs).
The processor accepts 12,480-byte TXL1 patches and TXL2 states up to
199,206 bytes. Editing an extended parameter in a compact patch promotes
it to TXL2.

Full instruments use [`performanceState`](../src/performance.mjs) (TXP1,
up to 22 MiB). The plug-in validates the playback data and allocates
voices on the control thread. It plays prepared stereo layers, a cloud
of grains, coupled resonators, or a phase oscillator with feedback.
The embedded JSON is for reopening the instrument in the builder. The
processor never evaluates it. A rejected recall leaves the previous
sound in place. An accepted recall takes effect at the next audio block.

Parameter IDs 0 through 7 are Level, Tune, Color, Motion, Time, Width, Noise,
and Mode. [IDs 8 through 35](../docs/patch.md#parameters) cover shaping,
modulation, space, and keyboard response. IDs 36 through 39 accept pitch
bend (±2 semitones), modulation wheel, sustain pedal, and channel pressure.
The patch excludes these four performance values. Hosts that support VST3
note expression can also send per-note tuning and pressure.

The processor interpolates continuous host automation between sample
offsets. Mode and Loop step at the event offset and affect new voices.
Single patches use the same [C++ renderer](../core/Texel.h) in native
and WebAssembly builds. [Full instrument tests](compare-performances.mjs)
compare the native and JavaScript players on overlapping notes at 48 kHz.
The bundle includes the Texel and Steinberg licenses.
The Mac bundle also includes the [Blood runtime notices](blood/Blood-LICENSE.txt).
