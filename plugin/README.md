# Texel VST3

Use **TuneBuild → Texel** on a MIDI track. Load a `.vstpreset` from
[tune.build/texel](https://tune.build/texel) through a host that supports VST3
presets, or try the 60 factory sounds in the macOS editor. Saving a session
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
factory sound and a fitted test signal. The final command exercises the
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

```sh
bash plugin/package-mac.sh --local
(cd build/vst3 && shasum -a 256 -c Texel-0.2.0-macOS-local.pkg.sha256)
```

The local installer contains an ad hoc signed build for development. The
script checks the staged plug-in and compares the unpacked payload. The
installer targets `/Library/Audio/Plug-Ins/VST3/Texel.vst3`. Running the
packaging script does not install it. Both scripts accept a final argument
to select a fresh build directory and refuse to replace a package.

For distribution, use a fresh build, set `APPLE_DEVELOPER_ID` and
`APPLE_INSTALLER_ID` to the full Developer ID Application and Installer
identities for one team, and set `NOTARY_PROFILE` to the saved Keychain
profile for `notarytool`. Run `bash plugin/package-mac.sh --release`.
The script signs the plug-in and installer, submits the package to Apple,
checks acceptance, staples the ticket, and verifies it with Gatekeeper.
Publish only the resulting `Texel-0.2.0-macOS.pkg` and its `.sha256` file.

If notarization stalls, the hidden `.Texel-0.2.0-macOS.pkg.notary` directory
under the build directory holds the candidate and request records. Check the
submission ID in `request.plist` with `xcrun notarytool info` or consult
`xcrun notarytool history` before retrying. Keep this directory private.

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
component state is the same payload as [`encodePatch`](../src/patch.mjs).
The processor accepts 12,480-byte TXL1 patches and TXL2 states up to
199,206 bytes. Editing an extended parameter in a compact patch promotes
it to TXL2. Invalid state leaves the last patch in place. A recall takes
effect at the next audio block.

Parameter IDs 0 through 7 are Level, Tune, Color, Motion, Time, Width, Noise,
and Mode. [IDs 8 through 35](../docs/patch.md#parameters) cover shaping,
modulation, space, and keyboard response. IDs 36 through 39 accept pitch
bend (±2 semitones), modulation wheel, sustain pedal, and channel pressure.
The patch excludes these four performance values. Hosts that support VST3
note expression can also send per-note tuning and pressure.

The processor interpolates continuous host automation between sample
offsets. Mode and Loop step at the event offset and affect new voices.
The same [C++ renderer](../core/Texel.h) handles voice smoothing in native
and WebAssembly builds. The bundle includes the Texel and Steinberg licenses.
The Mac bundle also includes the [Blood runtime notices](blood/Blood-LICENSE.txt).
