# Texel patch format

Use `validatePatch` to check a JSON patch, `encodePatch` for VST3 component state, and `vstPreset` for the host’s `.vstpreset` container. The [type declaration](../index.d.mts) names every key. The [JavaScript](../src/patch.mjs) and [C++](../core/Model.h) readers reject non-finite values, out-of-range parameters, malformed names, and bad checksums.

Version 1 stores the compact neural model. Version 2 adds 28 controls and a `detail` field. This field holds the base64 encoding of the detailed layer or `null` for a compact model with extended controls. `extendPatch` promotes a compact patch. `compactPatch` drops those controls and the detailed layer. For a source longer than eight seconds, conversion folds the extra duration into Time and refuses a result longer than 32 seconds.

## Component state

The VST3 class ID is `544558454C314A7D996C8D734EC251A3`. The `Comp` chunk has 12,480 bytes for TXL1 or 12,592 to 199,206 bytes for TXL2. Integers and IEEE 754 binary32 floats are little-endian. All offsets count bytes from the start of that chunk.

| Offset | Type | Value |
| ---: | --- | --- |
| 0 | 4 bytes | `TXL1` or `TXL2` |
| 4 | uint32 | Total chunk size, including the checksum |
| 8 | 32 bytes | 1 to 31 printable ASCII characters with at least one visible character, followed by zero padding |
| 40 | float | Root in MIDI semitones, 0 to 127 |
| 44 | float | Duration in seconds, 0.04 to 8, or up to 30 with a detailed layer |
| 48 | uint32 | Nonzero noise and phase seed |
| 52 | float | Stereo noise correlation, −1 to 1 |
| 56 | 8 floats | Parameters in ID order, 0 to 1 |
| 88 | 48 floats | Hidden frequencies in cycles, −256 to 256 |
| 280 | 48 floats | Hidden phases in cycles, −256 to 256 |
| 472 | 56 × 49 floats | Output rows, bias first and 48 weights, −64 to 64 |
| 11448 | 257 floats | Level envelope, 0 to 1 |
| 12476 | 28 floats | TXL2 only, parameters 8 to 35 in ID order |
| 12588 | Byte stream | Optional TXL2 detailed layer |
| Size − 4 | uint32 | CRC-32 of all preceding bytes, reflected polynomial `0xedb88320`, initial and final XOR `0xffffffff` |

The checksum detects damaged data. It does not authenticate the sender. A fitted preset can carry recognizable features of the recording, even if the host only displays the patch name.

## Detailed layer

The [writer](../src/detail.mjs) and [reader](../core/Detail.h) share a 186,614-byte budget across the curves. A two-byte unsigned count starts each curve. Zero means absent. Each populated curve has at least two points and starts at time 0. Times increase strictly to 65,535. Divide each time by 65,535 to get its fraction of the duration.

| Order | Data | Point format |
| --- | --- | --- |
| 1 | One uint16 counting partial slots, 0 to 192 | Includes empty slots |
| 2 | Required level curve, up to 8,192 points | uint16 time and two uint16 gains divided by 65,535 |
| 3 | One curve per partial slot, up to 1,024 points each | Free tone or harmonic as described below |
| 4 | 24 noise curves, up to 1,024 points each | uint16 time, two uint8 gains, and one uint8 correlation |
| 5 | Transient curve, up to 2,048 points | uint16 time and uint16 gain divided by 8,192 |
| 6 | 24 frequency ranges, including empty bands | Two uint16 values in Hz per band, 16 to 20,000, at least 8 apart |

At most 48 free tones can move independently. Their 11-byte points store a uint16 time, then three 24-bit words. Frequency in Hz is `16 + word / 512`. The next word holds the left gain in the low 12 bits and the right gain in the high 12. The last word packs the phase and right-channel offset the same way, in cycles divided into 4,096 steps.

A harmonic packs order 2 to 63 in the high six bits of its count and the point count minus one in the low ten bits. The next byte selects an earlier populated free tone by zero-based slot. Each 8-byte point omits the frequency. The carrier sets frequency and phase, with the harmonic’s phase value acting as an offset.

For tone and noise gains, divide by 4,095 or 255 respectively and square the result. For correlation, subtract 128 and divide negative results by 128 and the rest by 127.

## Write a design

Use `design` to compile a sound from curves. `readDesign` returns the quantized curves of a detailed patch. This example gives one fading tone a second harmonic and a short, wide burst of noise.

```js
import {design, render} from '../index.mjs'

const patch = design({
  name: 'Falling glass', duration: 2, mode: 'hit',
  envelope: [[0, .15], [.18, .04], [1, 0]],
  tones: [
    [[0, 740, 1], [1, 724, 1]],
    {carrier: 0, harmonic: 2, points: [[0, .4], [.35, .1], [1, 0]]},
  ],
  noise: [{low: 2300, high: 8700, points: [[0, .65], [.04, 0], [1, 0]]}],
  controls: {space: .19, width: .6},
})
const stereo = render(patch, {seconds: 3})
```

Write time as a fraction from 0 to 1. For a free tone use `[time, Hz, left, right, phase, offset]`. Omit the phase to integrate frequency between points. For a harmonic omit Hz. Noise uses `[time, left, right, correlation]`. Right defaults to left. Correlation defaults to zero. Each gain is between 0 and 1. Layer gains set relative balance and the envelope sets overall level.

## Parameters

`v` is the normalized value sent by the host or `engine.set(id, v)`.

| ID | Parameter | Mapping |
| ---: | --- | --- |
| 0 | Level | Voice gain before filtering and effects. Zero lets the tails ring out. Gain rises linearly to unity at 0.7 and doubles at 1. |
| 1 | Tune | `48v − 24` semitones |
| 2 | Color | Spectral tilt from −12 to +12 dB |
| 3 | Motion | Modulation depth from 0 to 200% |
| 4 | Time | `2^(4v − 2)` times the original duration |
| 5 | Width | Side gain from 0 to 200% |
| 6 | Noise | Noise gain from 0 to 200% |
| 7 | Mode | 0 for Hit, 0.5 for Note, 1 for Texture |
| 8 | Attack | `12v³` seconds |
| 9 | Decay | `0.004 + 12v³` seconds |
| 10 | Sustain | Level after decay |
| 11 | Release | `2^(12v − 6)` times 240 ms in Note or 96 ms in Texture |
| 12 | Cutoff | `20 × 2^(10v)` Hz before sweep and sample rate limits |
| 13 | Resonance | Emphasis at the low-pass cutoff |
| 14 | Drive | Saturation with up to 8× input gain |
| 15 | Rate | `0.025 × 2^(10v)` Hz |
| 16 | Vibrato | `200v²` cents |
| 17 | Tremolo | Modulation of amplitude |
| 18 | Auto pan | Modulation of stereo position |
| 19 | Sweep | Low-pass sweep down by up to `6v` octaves |
| 20 | Glide | `2v²` seconds between overlapping notes |
| 21 | Neural | Equal-power fade from the detailed layer to the neural model |
| 22 | Chorus | Mix of short, modulated delay taps |
| 23 | Delay | `15 × 2^(6v)` ms |
| 24 | Feedback | Echo return, with a decay limit |
| 25 | Echo | Mix of alternating stereo echoes |
| 26 | Size | Room decay of `0.4 × 2^(5v)` seconds |
| 27 | Damping | Absorption of high frequencies in the room |
| 28 | Space | Mix of room reflections |
| 29 | Velocity (`sensitivity`) | Velocity raised to `4v²`. Zero gives full level and 0.5 is linear. |
| 30 | Touch | Darken softer strikes |
| 31 | Key speed (`keyTime`) | At one, an octave up doubles the scan speed and noise band frequencies |
| 32 | Key pan | Move lower keys left and higher keys right |
| 33 | Loop | 0 for one pass, 1 to repeat a held Note or Texture |
| 34 | Taper | Fade from linear release to a fourth-power curve |
| 35 | Drift | Seeded detuning of up to `±25v` cents per strike |

The first seven parameters default to 0.7 for Level and 0.5 for the others. [Extended defaults](../src/patch.mjs) preserve compact playback. Mode and the Keys controls from Velocity through Loop and Drift apply to new notes. Time and Key speed together allow 0.25× to 4× duration. Texture ignores Key speed. Loading a patch clears voices. Reset stops all voices and keeps the parameter values.

## Decoder

Let `x` be the square root of the elapsed fraction. Each hidden feature is `sin(2π(frequency × x + phase))`. For each output, add the bias to the dot product of the 48 weights with those features.

The first 36 outputs describe twelve oscillators in groups of three. Each group gives log₂ frequency in Hz, left amplitude, and right amplitude. The last twenty outputs give left and right amplitudes for ten filtered noise bands, in order from low to high. The band edges in Hz are 30, 90, 180, 350, 660, 1200, 2100, 3500, 5500, 8300, and 13500. The engine limits the bands for the output sample rate.

Compact envelope point `i` occurs at fraction `(i / 256)²`. The decoder interpolates the envelope at `x × 256` and scales the spectral amplitudes to that level. This puts more detail near the onset. The detailed decoder follows its own stereo curve. Fitting changes playback level, so restore mix level by ear.

Hit scans once. With Loop on, Note scans into the longest region above 8% of peak envelope and sustains between 37% and 74% of that region. Texture scans from the beginning to the end and then travels between 2.5% and 100%. Reversing the scan preserves oscillator phase and filter state. The [renderer](../core/Texel.h) defines the control clock, parameter smoothing, voice stealing, and stereo limiter.
