# Texel

Turn recordings into a playable instrument for [Web Audio](https://tune.build/texel), [VST3](plugin/README.md), or Node.js. Texel learns how the tones, noise, and stereo image change over time.

[![Texel editor with five control tabs, seven dials, and two octaves of keys](docs/texel.png)](https://tune.build/texel)

Try **Shoreline**. Hold a key past the seven-second mark and turn **Time** down. The swells pass faster while the noise keeps changing. Switch to **Note** to play the pitched part up and down the keyboard.

| Mode | What the keys do | Try it with |
| --- | --- | --- |
| Hit | Play once, even after you let go | A cup, a closing latch, or a drum |
| Note | Transpose the sound and sustain its body until release | A reed, a bowed string, or a motor |
| Texture | Scan the whole shape back and forth at the source pitch | Water, rain, or a room tone |

The browser and the macOS plug-in share the patch editor. All three players use the [same eight-voice C++ synthesizer](core/Texel.h) for single patches. A patch carries the model, its controls, and any detailed curves. It needs no sample folder, model download, or account.

Start from any of the 60 sounds in the [bank](src/bank). Sustain **Vowel tide** and turn **Neural** on the Modulation tab to hear the compact model. Try **Bolt latch** in Hit mode. For a piano that decays under your fingers, select **Felt piano** and switch **Loop** off under Keys.

## Build a playable instrument

In the Texel 0.4.1 browser editor, choose **Build instrument**. In **Movement**, pick **Bow scrape** under **Starting sound**. Hold a key. Drag across the pad, pause, and reverse direction. Play the key again. The resonator responds to how fast you moved, and each new note follows your path.

| Try | What to listen for |
| --- | --- |
| Coupled bodies | Lower **Coupling** to reduce energy transfer. Raise it and compare the decay. |
| Phase & feedback | Start with **Tine lead**. Raise **Feedback** a little at a time. Listen to the edge of a note against a held chord. |
| Grain cloud | Pick **Glass pad** and draw between its sources. Compare a moving path with a fixed position before adding scatter. |

**Compare** matches the levels and shuffles the choices. Listen, vote, or call a tie to reveal the settings. Movement plays up to four notes at once. Draw up to 12 seconds. Held notes retrace the path.

### Map a keyboard or kit

1. In **Keys**, choose **Build** to try the example. For your own sound, use **Add WAVs** to replace the example with up to six isolated notes. Use mono or stereo WAVs up to four seconds each. Texel locates the onset and uses up to 1.25 seconds from each take.
2. Check the suggested MIDI keys. Give each key the same velocity layers within a technique. For example, use keys 60 and 64 at velocities 36 and 112. Keep the keys within one octave. **Kit** allows independent keys and velocities.
3. Give repeated takes the same key and velocity and enable **Vary repeats**. Select the **Technique** to play. Choose **Build**, then play at different velocities. **Blend layers** interpolates the spectrum between recordings. **Sustain** loops the body of a pitched note. Give a low note several full cycles to find a loop, or turn off **Sustain** for a short attack. Keys and kits play up to 12 voices.
4. Choose **Find three fits** to compare three editable single patches for the selected take. To test the mapped instrument, use **Add reference** with a separate take at the pitch and velocity you want to test. Try **Compare** against the sampler. A sample can retain an attack that a fit misses.

**Detailed fit** and **Compact fit** save models. **Hybrid** includes recorded attacks. Set their duration or share a byte budget across takes using the priority values. **Sampler** keeps the audio of the prepared notes. Listen to the choice before sharing it.

### Save the result

**Playable instrument** saves editable JSON for a keyboard or kit (TXI1) or movement (TXM1). **Full instrument** saves a VST3 preset (TXP1) for Texel 0.4.0 or later. It includes the builder data and prepared layers or synthesis sources. Texel 0.4.1 restores the saved Color and Motion values when you reopen a full preset. A host saves automation with its session. For older hosts running Texel 0.3.0, use **One layer** on a fitted instrument or **Freeze gesture** on a movement. Both produce one TXL2 sound.

In JavaScript, pass `{color, motion}` to `performancePreset` to save these two track controls. Read them alongside the editable file with `readPerformanceProgram`. Pass them to `createTexel` along with a prepared plan to play the same sound in an AudioWorklet. The CLI applies them when rendering a full preset. An instrument JSON file stores the builder settings alone.

Render a movement from a checkout with Node.js 22 or later.

```sh
node cli.mjs movements
node cli.mjs preset "Metal pulse" pulse.vstpreset
node cli.mjs render pulse.vstpreset pulse.wav --key 57 --gate 3
```

Play the same program in JavaScript. Prepare the plan once per sample rate, outside the audio callback.

```js
import {movementExample, prepareMovement, createMovementEngine} from '@vaportown/texel'

const plan = prepareMovement(movementExample(0), 48000)
const player = createMovementEngine(plan)
const left = new Float32Array(48000)
const right = new Float32Array(48000)
player.on(57, .8, 1)
player.process(left, right)
player.off(57, 1)
```

For mapped notes, use `fitInstrument`, `prepareInstrument`, and `createInstrumentEngine`. Both players accept note IDs, per-note pitch and pressure, the wheel, and the sustain pedal. See the [typed API](index.d.mts) for the source and playback options.

## Fit your own sound

These instructions cover the 0.4.1 source build. Run `npm ci --ignore-scripts` and `npm run build:editor` with Node.js 22 or later. For a packaged build, check the version on the [release page](https://github.com/vaportown/texel/releases/latest). Detailed patches need a player that reads TXL2.

1. Open `dist/Texel.html` offline and choose **Open file** to fit a WAV.
2. Drag across the waveform or set **Start** and **Length**. Choose **Fit selection**. Detailed accepts 40 ms to 30 seconds. Compact accepts up to eight seconds.
3. Switch between **Play original** and **Play fit** during playback. They share a clock and a matched level. This comparison uses the fit before your edits.
4. Play the on-screen keys or type A through K. Hold Shift to play softly. Drag a dial, hold Shift to fine-tune, or double-click to reset it. Press Escape to stop.
5. Save a Texel patch, a VST3 preset, or a stereo WAV. Use **Design JSON** to edit a detailed patch as [curves](docs/patch.md#write-a-design).

The fit runs on your device. Use material you have permission to share. A patch can preserve recognizable details from the recording.

## Change the strike of a single tap

Start with **Deep kick** or fit a tap on a cup. Keep one impact and its decay in a selection up to five seconds long. Choose **Detailed** and **Hit**. The **Strike** tab appears when Texel finds a quick attack and a ringing body. If it stays hidden, trim out any other hits and fit again.

1. Choose **Soft mallet** or **Hard stick**. Move **Contact hardness** between them to hear how the attack changes at the same pitch.
2. Raise **Body damping** for a shorter ring. **Captured** centers the hardness and leaves damping alone. **Reset strike** restores both.
3. For a fitted WAV, switch between **Play original**, **Play fit**, and **Play edit**. They share a clock and level. **Play edit** isolates the strike change. Play a key to hear other changes such as tuning or echo.

The edit reshapes the attack and decay in the detailed layer. It keeps each measured frequency and phase. **Neural** blends in the unchanged compact sound. Save a detailed patch or VST3 preset to keep the edit. When you reopen it, that sound becomes the starting point. Keep a separate copy of the original for later comparisons.

Use the same operation from JavaScript. Pass the captured patch to each edit to compare different settings.

```js
import {canEditStrike, editStrike, presets, vstPreset} from '@vaportown/texel'

const kick = presets.find(p => p.name === 'Deep kick')
if (canEditStrike(kick)) {
  const mallet = editStrike(kick, {hardness: 0})
  const stick = editStrike(kick, {hardness: 1, damping: .4})
  const bytes = vstPreset(stick)
}
```

Both controls accept values from 0 to 1. The defaults of `hardness: .5` and `damping: 0` keep the captured patch intact. For a browser fit, `strikePreview(preview, editedPatch)` takes the result of `fitWithPreview` and returns matched stereo arrays in `original`, `fitted`, and `edited` at the source sample rate.

## Use the command line

Run from a clone with Node.js 22 or later. The checked-in WebAssembly build has no runtime dependencies.

```sh
node cli.mjs presets
node cli.mjs render Porcelain cup.wav
node cli.mjs fit cup.wav cup.texel.json --mode hit --root 60
node cli.mjs preset cup.texel.json Cup.vstpreset
node cli.mjs render Cup.vstpreset higher.wav --key 67
```

`fit` accepts mono or stereo PCM16, PCM24, PCM32, and float32 WAV at 8 to 192 kHz. Select a passage with `--start` and `--seconds`. Omit `--root` and `--mode` for estimates. Set `--key-time 1` to play an octave up in half the time, including the noise in a strike. Each output needs a fresh path.

The CLI defaults to detailed fitting and 48 kHz PCM24 output. Use `fit --quality compact` for a TXL1 patch. Use `preset --compact` to keep the neural model and the original eight controls from a detailed patch. This discards the detailed layer and effects.

```sh
node cli.mjs unpack "Cloud glass" cloud.design.json
node cli.mjs design cloud.design.json Cloud.vstpreset
node cli.mjs render Cloud.vstpreset pad.wav --gate 5 --format float32
```

## Shape one sound with another

Give a pad the attack pattern of a struck cup. The vocoder measures energy and stereo correlation in 24 bands. The pad supplies the pitch and phase. Use the WAVs from the commands above.

```sh
node cli.mjs vocoder cup.wav attack.vstpreset --focus attack
node cli.mjs vocode attack.vstpreset pad.wav struck.wav --seconds 1 --range 9
node cli.mjs noise cup.wav dust.vstpreset --low 1600 --high 7000
```

`vocode` stretches the measurements across the selected carrier and writes stereo float32 at its sample rate. `--range` caps the gain in each band and the overall level correction separately in dB. The corrections can add up. `--stereo` controls redistribution between channels independently and can change either channel by more than the range. Use `--stereo 0` to leave the balance alone or `--range 0` to bypass all processing. Check peaks before mixing.

Play `dust.vstpreset` on its own to hear the synthesized noise between 1.6 and 7 kHz. `--guard` controls how much sustained tonal energy to reject.

To add texture to a mix, pass its WAV to `noise --against`. Texel compares the left and right levels in each band over time. It reduces the layer where the mix already carries that energy. These commands use the fitted cup from above and set the reference velocity to bring the two examples within 0.1 dB in stereo RMS.

```sh
node cli.mjs render Porcelain target.wav --seconds .8 --velocity .72
node cli.mjs render Cup.vstpreset body.wav --seconds .8 --format float32
node cli.mjs noise target.wav texture.wav --against body.wav --low 1600 --high 7000
node cli.mjs noise target.wav Texture.vstpreset --against body.wav --low 1600 --high 7000
```

Play `texture.wav` alongside `body.wav` from the same frame. The stereo float32 WAV contains the layer alone with its trim applied. The preset plays at instrument level. Use the printed trim to set its fader for a full-velocity root note.

Align your own inputs and match their levels first. Both selections need the same sample rate and number of frames. Texel reads both at their supplied levels, so a quieter mix can call for more texture. If the mix covers the selected range, the command reports that it has nothing to add and writes no file.

The [playback filter](core/Spectral.h) caps the high edge at 48.5% of the sample rate. A 16 kHz recording can contain energy at 7.9 kHz, above the 7.76 kHz playback limit. If the layer renders as silence, `noise` skips the WAV. Choose a lower band or save a preset and play it at a higher rate.

## Use JavaScript

Run `npm pack` in the source checkout. Install the resulting tarball in your project, substituting its path below.

```sh
npm install ../texel/vaportown-texel-0.4.1.tgz
```

Fit a sound in Node or render a factory patch from any ES module. The JavaScript defaults are compact analysis and PCM16 output. Set the quality on both the reader and the fitter for longer sounds.

```js
import {readFileSync, writeFileSync} from 'node:fs'
import {readWav, fit, render, encodeWav, vstPreset} from '@vaportown/texel'

const quality = 'detailed'
const {channels, sampleRate} = readWav(readFileSync('water.wav'), {quality, seconds: 12})
const patch = fit(channels, sampleRate, {quality, mode: 'texture', name: 'Water'})
const audio = render({...patch, motion: .7}, {seconds: 16, gate: 15.8})
writeFileSync('long.wav', encodeWav(audio), {flag: 'wx'})
writeFileSync('Water.vstpreset', vstPreset(patch), {flag: 'wx'})
```

For live input, load the ES modules from HTTPS or localhost. Start audio from a click or key press and send MIDI keys to the player. See the [TuneBuild SDK](https://tune.build/sdk#texel) for the bundled modules.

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

For several tracks on one timeline, use `freezeVocoder` once on their sum. Pass the same number of frames at the same rate to every call. The defaults use all the spectral correction, 85% of the level correction, and 75% of the stereo correction.

```js
import {fitVocoder, freezeVocoder} from '@vaportown/texel'

export function match(reference, mix, stems, rate) {
  const profile = fitVocoder(reference, rate, {focus: 'full'})
  const transfer = freezeVocoder(mix, rate, profile, {range: 9})
  return {mix: transfer.output, stems: stems.map(transfer.applyStem)}
}
```

`applyStem` uses the mix’s silence intervals so the processed tracks sum to the processed mix within floating-point precision. Use `Float64Array` channels for long chains or stems that partially cancel. The vocoder preserves the input precision. For a new balance, `apply(editedMix)` follows the new silences and keeps the measured corrections.

The vocoder runs offline in JavaScript. The VST3 instrument can play the profile as a noise texture.

Use `fitNoiseLayer(reference, mix, sampleRate, options)` for the comparison above. It returns `{patch, gain}` for a layer or `null` when there is nothing to add. Use `extractNoise(reference, sampleRate, options)` for the whole texture. Both accept the same [noise controls](index.d.mts). The gain is a linear multiplier for each sample of a root-key render.

## What a patch learns

The [compact analyzer](src/analysis.mjs) follows up to twelve moving tones and measures the remaining energy in ten noise bands per channel. The [fitter](src/train.mjs) trains 48 sine units and a linear readout on one example. The decoder samples the network on a control clock, interpolates each frame, and drives oscillators and filtered noise.

Detailed patches add stereo level curves, phase, and up to 48 independent tones. Harmonics can share a moving frequency, with room for 192 partials in total. Up to 24 noise bands follow changes in texture and stereo width. See the [patch format](docs/patch.md) for the data layout and synthesis controls.

Use an isolated sound for the closest fit. Overlapping tones can trade places, and synthesized noise has a different waveform. The compact model stops at 13.5 kHz and the detailed noise bands stop at 20 kHz. Keep the recording for exact playback. A fitted mix gives you one instrument. To edit parts separately, start from individual tracks.

## Build and verify

```sh
npm ci --ignore-scripts
npm test
npm run test:types
npm run test:package
npm run test:core
npx --no-install playwright-core install chromium webkit
npm run test:browser
```

Run `npm run quality -- --extended --audition audition` to compare synthetic sounds with their fitted patches. This writes level-matched WAV pairs and VST3 presets to a new directory. See the [measurement definitions](docs/quality.md) before interpreting the scores.

`test:core` needs a native C++17 compiler with address and undefined-behavior sanitizers, Clang with WebAssembly support, and `wasm-ld`. It compares native output to a fresh WebAssembly build and the module in the package. Set `WASM_CXX` and `WASM_LD` to choose the tools. Run `npm run build` to update that module after editing C++. Run `npm run build:editor` to write `dist/Texel.html`.

The [plug-in build guide](plugin/README.md) covers the pinned Steinberg SDK, validation, host tests, and Mac packaging. To publish a release from a clean main checkout, maintainers run `bash tools/release.sh --check` and `bash tools/release.sh --publish` with a GitHub CLI login that can read repository settings. GitHub Actions rebuilds the candidate, checks the uploaded digests, and publishes the immutable release.

If publication stops after the tag is created, leave the tag in place. Compare the draft assets to the workflow’s SHA256SUMS and check that the tag names the exact tested commit. Recover a matching draft by publishing it and verifying it with `gh release verify`. If the bytes or source differ, leave the draft unpublished, investigate, and choose a fresh version.

## License

[MIT](LICENSE). The plug-in bundle also carries the [Steinberg VST3 SDK](https://github.com/steinbergmedia/vst3sdk) license.
