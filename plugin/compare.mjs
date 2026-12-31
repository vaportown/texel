// SPDX-License-Identifier: MIT
// The JavaScript serializer and Steinberg's preset reader meet here.
// Different block sizes catch synths which restart a ramp on every buffer.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {fit, presets, render, vstPreset} from '../index.mjs'

if (process.argv.length !== 4) throw new Error('Use node plugin/compare.mjs CHECKER BUNDLE.')
const [checker, bundle] = process.argv.slice(2).map(path => resolve(path))
const tmp = mkdtempSync(join(tmpdir(), 'texel-comparison-'))
try {
  const sweep = Float32Array.from({length: 24000}, (_, i) =>
    .27 * Math.sin(2 * Math.PI * i * (165 + 300 * i / 24000) / 48000))
  const patch = fit([sweep], 48000, {name: 'Test "sweep"', seed: 345, root: 57.25})
  for (const [n, sound] of [...presets, {...patch, width: .22, color: .72}].entries()) {
    const path = join(tmp, n + '.vstpreset')
    const output = join(tmp, n + '.f32')
    writeFileSync(path, vstPreset(sound), {flag: 'wx'})
    execFileSync(checker, [bundle, '--preset', path, '--render', output])
    const native = readFileSync(output)
    const web = render(sound, {sampleRate: 48000, seconds: 1})
    assert.equal(native.length, web[0].length * 8)
    let error = 0, peak = 0
    for (let i = 0; i < web[0].length; ++i) {
      for (let side = 0; side < 2; ++side) {
        const sample = native.readFloatLE(i * 8 + side * 4)
        peak = Math.max(peak, Math.abs(sample))
        error = Math.max(error, Math.abs(sample - web[side][i]))
      }
    }
    console.log('%s, peak %f, maximum sample error %f', sound.name, peak, error)
    assert(peak > .001 && peak <= 1 && error < 1e-5)
  }
} finally {
  rmSync(tmp, {recursive: true, force: true})
}
