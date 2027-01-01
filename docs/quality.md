# Compare a fit with its source

Listen to the source and the patch at the same level. Start with `examples-latch-detailed` for the attack, `examples-pad-detailed` for beating, and `scenes-rain-detailed` for stereo ambience.

From a source checkout with Node.js 22 or later, run these commands with fresh output paths.

```sh
node quality/check.mjs --extended --audition audition
node quality/check.mjs --extended --json > scores.json
```

Each case writes `-source.wav`, `-synth.wav`, and a `.vstpreset`. The [runner](../quality/check.mjs) fits synthetic stereo at 48 kHz, saves and reopens the preset, and renders one pass in Hit mode. This isolates the fit from live sustain and key release. The saved WAVs are for listening. The scores use floating-point audio before WAV conversion.

## What each score measures

The [comparison](../quality/measure.mjs) applies one gain to both channels of the synthesized sound to match the energy of the whole reference. Each error is the Euclidean distance between two measurements divided by the reference norm. Zero means the measurements agree. A score can exceed one.

| Field | Measurements compared |
| --- | --- |
| `spectrum` | Frame magnitudes at four window sizes, averaged across sizes |
| `average` | Magnitude from accumulated power in each bin of the longest window |
| `level5`, `level50` | Left and right energy square roots in 5 and 50 ms blocks |
| `bands` | Energy square roots in third-octave groups of a 4,096-point transform |
| `image` | Energy square roots of the channel sum and difference in 20 ms blocks |

The spectra use symmetric Hann windows of 256, 1,024, 4,096, and 8,192 samples with a quarter-window hop. Noise from two different seeds can have similar color and widely different spectral bins. Compare `bands`, `image`, and the WAVs before interpreting `spectrum`.

## Results on the synthetic fixtures

These are arithmetic means for the source build with Node.js 24.22.3 on Apple silicon. Each row gives equal weight to each comparison. The 119 comparisons include repeated sources and transpositions.

| Input | Model | Cases | Spectrum | Average | 5 ms | 50 ms | Bands | Image |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| [Single sounds](../quality/sources.mjs) | Compact | 19 | 0.6356 | 0.4990 | 0.2986 | 0.0963 | 0.4455 | 0.2867 |
| Same sounds | Detailed | 19 | 0.1608 | 0.1016 | 0.0212 | 0.0069 | 0.0777 | 0.0143 |
| [Pitch changes](../quality/bends.mjs) | Detailed | 36 | 0.0218 | 0.0120 | 0.0086 | 0.0063 | 0.0177 | 0.0065 |
| [Ensembles](../quality/choir.mjs) | Detailed | 42 | 0.0232 | 0.0076 | 0.0108 | 0.0088 | 0.0196 | 0.0088 |
| [30-second scenes](../quality/weather.mjs) | Detailed | 3 | 0.3893 | 0.1604 | 0.0543 | 0.0254 | 0.1772 | 0.0416 |

The 19 paired comparisons favored Detailed on every measure except the accumulated spectrum of `orbit`. Compact scored 0.0124 there and Detailed scored 0.0129. The largest detailed spectral errors came from `rain` (0.7208) and `cloth` (0.7083).

Six pitch fixtures and seven ensembles each use one fit across six conditions. The comparisons use the fixture generator at the target pitch and length. Four conditions play at the original duration at −12, 0, +7, and +12 semitones. The other two double the duration at the root and halve it at −5 semitones.

These are development fixtures. The scores do not measure perceived similarity, identify the instruments in a mix, or predict performance on a new recording.
