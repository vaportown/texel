# Texel

Turn a short recording into a playable instrument. Texel fits a small neural network to the changing tones and noise in one example. You can play the patch in [your browser](https://tune.build/texel), a [VST3 host](plugin/README.md), or JavaScript.

[![Texel editor with the Shoreline texture, seven dials, and two octaves of keys](docs/texel.png)](https://tune.build/texel)

Try **Shoreline**. Hold a key past the seven-second mark and turn **Time** down. The swells pass faster while the noise keeps changing. Switch to **Note** to play the pitched part up and down the keyboard.

| Mode | What the keys do | Try it with |
| --- | --- | --- |
| Hit | Play once, even after you let go | A cup, a closing latch, or a drum |
| Note | Transpose the sound and sustain its body until release | A reed, a bowed string, or a motor |
| Texture | Scan the whole shape back and forth at the source pitch | Water, rain, or a room tone |

The browser and the macOS plug-in share an editor. All three players use the [same eight-voice C++ synthesizer](core/Texel.h). A patch stores 12,480 bytes of model and control data in the VST3 component. It needs no sample folder, model download, or account.

## Fit your own sound

1. Open [tune.build/texel](https://tune.build/texel) or save `Texel.html` from the [release](https://github.com/vaportown/texel/releases/latest) and open it offline.
2. Choose **Open file** and pick a WAV of one sound. The first eight seconds become a patch. On the website you can move **Start**, adjust **Length**, and fit a different passage.
3. Play on the screen or type A through K. Drag a dial, hold Shift to fine-tune, or double-click to reset it. Press Escape to stop.
4. Save a Texel JSON patch to edit later, a VST3 preset for a host, or a stereo WAV. The website also exports an Ableton Live 12 Set with the patch on a MIDI track. Install [Texel VST3](plugin/README.md) on each computer that opens the Set.

The fit runs on your device. Use material you have permission to share. A patch can preserve recognizable details from the recording.

## Use the command line

Run from a clone with Node.js 22 or later. The checked-in WebAssembly build has no runtime dependencies.

```sh
node cli.mjs presets
node cli.mjs render Porcelain cup.wav
node cli.mjs fit cup.wav cup.texel.json --mode hit --root 60
node cli.mjs preset cup.texel.json Cup.vstpreset
node cli.mjs render Cup.vstpreset higher.wav --key 67
```

`fit` accepts mono or stereo PCM16, PCM24, PCM32, and float32 WAV at 8 to 192 kHz. Select 40 ms to eight seconds with `--start` and `--seconds`. Omit `--root` and `--mode` for estimates. Run `node cli.mjs --help` for the other options. Each output needs a fresh path.

## Use JavaScript

Install the versioned tarball from the [GitHub release](https://github.com/vaportown/texel/releases/tag/v0.1.0).

```sh
npm install https://github.com/vaportown/texel/releases/download/v0.1.0/vaportown-texel-0.1.0.tgz
```

Fit a sound in Node or render a factory patch from any ES module.

```js
import {readFileSync, writeFileSync} from 'node:fs'
import {readWav, fit, render, encodeWav, vstPreset} from '@vaportown/texel'

const {channels, sampleRate} = readWav(readFileSync('water.wav'), {seconds: 4})
const patch = fit(channels, sampleRate, {mode: 'texture', name: 'Water'})
const audio = render({...patch, motion: .7}, {seconds: 16, gate: 15.8})
writeFileSync('long.wav', encodeWav(audio), {flag: 'wx'})
writeFileSync('Water.vstpreset', vstPreset(patch), {flag: 'wx'})
```

For live input, load the ES modules from HTTPS or localhost. Start audio from a click or key press and send MIDI keys to the player. The four browser files are also available in the [TuneBuild SDK](https://tune.build/sdk#texel).

```js
import {createTexel, presets} from './index.mjs'

async function start() {
  const context = new AudioContext()
  await context.resume()
  const player = await createTexel(context, {patch: presets[2]})
  player.on(60, .7)
  setTimeout(() => player.off(60), 500)
  return {context, player}
}
```

Call `player.dispose()` and `context.close()` when finished. For an `OfflineAudioContext`, pass `note: {key: 60}` alongside `patch` to start on frame zero. For browser fitting, `fitAsync(channels, sampleRate, {signal})` runs in a worker. If your bundler moves assets, pass `workletURL` to `createTexel` and `workerURL` to `fitAsync`. See the [TypeScript declarations](index.d.mts) for buffer processing, editor binding, cancellation, and file formats.

## What a patch learns

The [analyzer](src/analysis.mjs) follows up to twelve moving tones and measures the remaining energy in ten noise bands per channel. The [fitter](src/train.mjs) trains a layer of 48 sine units and a linear readout on that one example. The decoder samples the network on a control clock, interpolates each frame, and drives oscillators and filtered noise. The six factory patches use hand-authored weights. See the [patch format](docs/patch.md) for the data layout and synthesis controls.

This works best on one isolated sound. Fast attacks can soften, tones can trade places, and noise above 13.5 kHz is outside the filter bank. A dense mix can lose its individual instruments. Keep the original audio for exact playback.

## Build and verify

```sh
npm ci --ignore-scripts
npm test
npm run test:package
npm run test:core
npx --no-install playwright-core install chromium webkit
npm run test:browser
```

`test:core` needs a native C++17 compiler with address and undefined-behavior sanitizers, Clang with WebAssembly support, and `wasm-ld`. It compares native output to a fresh WebAssembly build and the module in the package. Set `WASM_CXX` and `WASM_LD` to choose the tools. Run `npm run build` to update that module after editing C++. Run `npm run build:editor` to write `dist/Texel.html`.

The [plug-in build guide](plugin/README.md) covers the pinned Steinberg SDK, validation, host tests, and Mac packaging. To publish a release from a clean main checkout, maintainers run `bash tools/release.sh --check` and `bash tools/release.sh --publish` with a GitHub CLI login that can read repository settings. GitHub Actions rebuilds the candidate, checks the uploaded digests, and publishes the immutable release.

If publication stops after the tag is created, leave the tag in place. Compare the draft assets to the workflow’s SHA256SUMS and check that the tag names the exact tested commit. Recover a matching draft by publishing it and verifying it with `gh release verify`. If the bytes or source differ, leave the draft unpublished, investigate, and choose a fresh version.

## License

[MIT](LICENSE). The plug-in bundle also carries the [Steinberg VST3 SDK](https://github.com/steinbergmedia/vst3sdk) license.
