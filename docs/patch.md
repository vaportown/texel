# Texel patch format

Use `validatePatch` to check a JSON patch, `encodePatch` for VST3 component state, and `vstPreset` for the host’s `.vstpreset` container. The JSON object has version 1. The [type declaration](../index.d.mts) names every key. The [JavaScript](../src/patch.mjs) and [C++](../core/Model.h) readers reject non-finite values, out-of-range parameters, malformed names, and bad checksums.

## Component state

The VST3 class ID is `544558454C314A7D996C8D734EC251A3`. The `Comp` chunk is exactly 12,480 bytes. Integers and IEEE 754 binary32 floats are little-endian. All offsets count bytes from the start of that chunk.

| Offset | Type | Value |
| ---: | --- | --- |
| 0 | 4 bytes | `TXL1` |
| 4 | uint32 | 12480 |
| 8 | 32 bytes | 1 to 31 printable ASCII characters with at least one visible character, followed by zero padding |
| 40 | float | Root in MIDI semitones, 0 to 127 |
| 44 | float | Duration in seconds, 0.04 to 8 |
| 48 | uint32 | Nonzero noise and phase seed |
| 52 | float | Stereo noise correlation, −1 to 1 |
| 56 | 8 floats | Parameters in ID order, 0 to 1 |
| 88 | 48 floats | Hidden frequencies in cycles, −256 to 256 |
| 280 | 48 floats | Hidden phases in cycles, −256 to 256 |
| 472 | 56 × 49 floats | Output rows, bias first and 48 weights, −64 to 64 |
| 11448 | 257 floats | Level envelope, 0 to 1 |
| 12476 | uint32 | CRC-32 of bytes 0 through 12475, reflected polynomial `0xedb88320`, initial and final XOR `0xffffffff` |

The checksum detects damaged data. It does not authenticate the sender. A fitted preset can carry recognizable features of the recording, even if the host only displays the patch name.

## Parameters

`v` is the normalized value sent by the host or `engine.set(id, v)`.

| ID | Parameter | Mapping |
| ---: | --- | --- |
| 0 | Level | Zero mutes. Gain rises linearly to unity at 0.7 and doubles at 1. |
| 1 | Tune | `48v − 24` semitones |
| 2 | Color | Spectral tilt from −12 to +12 dB |
| 3 | Motion | Modulation depth from 0 to 200% |
| 4 | Time | `2^(4v − 2)` times the original duration |
| 5 | Width | Side gain from 0 to 200% |
| 6 | Noise | Noise gain from 0 to 200% |
| 7 | Mode | 0 for Hit, 0.5 for Note, 1 for Texture |

The first seven parameters default to 0.7 for Level and 0.5 for the others. A Mode change applies to new notes. Loading a patch clears voices. Reset stops all voices and retains the patch and parameter values.

## Decoder

Let `x` be the square root of the elapsed fraction. Each hidden feature is `sin(2π(frequency × x + phase))`. For each output, add the bias to the dot product of the 48 weights with those features.

The first 36 outputs describe twelve oscillators in groups of three. Each group gives log₂ frequency in Hz, left amplitude, and right amplitude. The last twenty outputs give left and right amplitudes for ten filtered noise bands, in order from low to high. The band edges in Hz are 30, 90, 180, 350, 660, 1200, 2100, 3500, 5500, 8300, and 13500. The engine limits the bands for the output sample rate.

Envelope point `i` occurs at fraction `(i / 256)²`. The decoder interpolates the envelope at `x × 256` and scales the spectral amplitudes to that level. This puts more detail near the onset. Fitting normalizes the peak of the measured envelope to 0.16, so restore mix level by ear.

Hit scans once. Note scans into the longest region above 8% of peak envelope and sustains between 37% and 74% of that region. Texture scans from the beginning to the end and then travels between 2.5% and 100%. Reversing the scan preserves oscillator phase and filter state. The [renderer](../core/Texel.h) defines the control clock, parameter smoothing, voice stealing, and stereo limiter.
