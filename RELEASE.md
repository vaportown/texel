Fit a single tap in Detailed mode. Adjust the strike and damping, then compare the original, fit, and edit at a matched level. Save a detailed TXL2 patch or VST3 preset to keep the edit.

Play 60 instruments, pads, effects, and soundscapes. Fit up to 30 seconds of a recording, switch between the original and the fit at a matched level, and edit the curves in design JSON.

Texel reads TXL1 and TXL2. Use Compact for players that only read TXL1. Converting with `texel preset --compact` keeps the neural model and discards the detailed layer and effects.

| Download | Use |
| --- | --- |
| `Texel.html` | Save the file and open it in a browser. The editor and fitter run offline. |
| `Texel-0.3.0-presets.zip` | Open the 60 VST3 presets with Texel in a host. |
| `Texel-0.3.0-linux-x86_64-vst3.zip` | Extract `Texel.vst3` to a VST3 folder such as `~/.vst3/`. Linux uses the host’s parameter controls. |
| `vaportown-texel-0.3.0.tgz` | Install with npm for the command line, Web Audio, and Node.js. |
| `SHA256SUMS` | Check the four files with `shasum -a 256 -c SHA256SUMS`. |

[Play online](https://tune.build/texel) or [build the universal macOS VST3 from source](https://github.com/vaportown/texel/blob/v0.3.0/plugin/README.md). The Mac editor uses the browser controls. This release has no notarized Mac installer.
