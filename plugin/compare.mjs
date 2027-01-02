// SPDX-License-Identifier: MIT
// The JavaScript serializer and Steinberg's preset reader meet here.
// Different block sizes catch synths which restart a ramp on every buffer.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {tap} from '../test/tap.mjs'
import {editStrike, extendPatch, fit, presets, render, vstPreset} from '../index.mjs'
import {packDetail} from '../src/detail.mjs'

if (process.argv.length !== 4) throw new Error('Use node plugin/compare.mjs CHECKER BUNDLE.')
const [checker, bundle] = process.argv.slice(2).map(path => resolve(path))
const tmp = mkdtempSync(join(tmpdir(), 'texel-comparison-'))
try {
  const sweep = Float32Array.from({length: 24000}, (_, i) =>
    .27 * Math.sin(2 * Math.PI * i * (165 + 300 * i / 24000) / 48000))
  const patch = fit([sweep], 48000, {name: 'Test "sweep"', seed: 345, root: 57.25})
  const instrument = {...extendPatch(patch), name: 'Spatial', detail: packDetail(
    [[0,.14],[.4,.07],[1,.12]],
    [[[0, 210,.7,.3,0,0],[1,340,.3,.7,.1,.5]]],
    [[[0,.1,.2,-.5],[1,.18,.16,.7]]])}
  const effects = {...instrument, name: 'Blend', attack:.05, decay:.32, sustain:.78, cutoff:.7,
    resonance:.46, drive:.65, vibrato:.17, autopan:.25, tremolo:.19, sweep:.1, neural:.35,
    chorus:.67, delay:.4, feedback:.44, echo:.31, space:.49}
  const struck = {...instrument, name:'Strike', mode:'note', sensitivity:.32, loop:0,
    touch:.25, keyTime:1, keyPan:.5, drift:.6, taper:.85}
  const impact = fit(tap('cup'),48000,{quality:'detailed'})
  const soft = {...editStrike(impact,{hardness:0}),name:'Soft cup'}
  const hard = {...editStrike(impact,{hardness:1,damping:.6}),name:'Damped stick'}
  for (const [n, sound] of [...presets, instrument, effects, struck, soft, hard, {...patch, width: .22, color: .72}].entries()) {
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
await import('./compare-performances.mjs')
