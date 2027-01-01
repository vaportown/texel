// SPDX-License-Identifier: MIT
import {execFileSync} from 'node:child_process'
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import {createEngine, encodePatch, presets, fit, extendPatch, design} from '../index.mjs'

import {packDetail} from '../src/detail.mjs'
import {maxPatchBytes} from '../src/patch.mjs'

const data = readFileSync('build/texel.wasm')
const module = new WebAssembly.Module(data)
assert.deepEqual(WebAssembly.Module.imports(module), [])
const fresh = new WebAssembly.Instance(module).exports
const memory = fresh.memory.buffer
const buffer = new Uint8Array(memory, fresh.patch(), maxPatchBytes)
const rebuilt = [fresh.left(), fresh.right()].map(p => new Float32Array(memory, p, 257))

const input = Float32Array.from({length: 32000}, (_, i) => Math.sin(i * (.084 + .000007 * i)))
const points = (n, fn) => Array.from({length: n}, (_, i) => [i/(n-1), ...fn(i/(n-1))])
const detail = packDetail(
  points(2048, t => [.093 + .02 * Math.sin(70*t), .084 + .035 * Math.cos(60*t)]),
  Array.from({length: 48}, (_, i) => points(256, t => [
    (i+1) * (132 + t), 1/(i+2), 1/(i+3), Math.sin(i*t), (t-.2) * i/50,
  ])),
  Array.from({length: 24}, (_, i) => points(256, t => [.08*t, .04, Math.sin(7*t+i)])),
  [], points(2048, t => [1 + .5 * Math.sin(55*t)]))
const full = {...extendPatch(presets[2]), detail, duration: .42}
assert.equal(encodePatch(full).length, maxPatchBytes)
const longGain = {...full, mode:'hit', detail:packDetail(
  points(8192, t => [.1+.05*Math.sin(80*t),.08+.07*Math.cos(243*t)]),
  [points(80, t => [216+34*t,.7,.6,t,.1])],[])}
const effects = {attack:.08, decay:.25, sustain:.61, release:.9, cutoff:.7, resonance:.53, drive:.84,
  rate:.75, vibrato:.24, tremolo:.33, autopan:.6, sweep:.37, glide:.5, neural:.4,
  chorus:.65, delay:.34, feedback:.8, echo:.65, size:.6, damping:.33, space:.57}
const keys = {sensitivity:.71,touch:.72,keyTime:1,keyPan:.8,loop:0,taper:.9,drift:.38}
const locked = design({
  root:36, duration:.28, controls:effects,
  tones:[
    [[0,82,0],[.6,310,0],[1,75,0]],
    {harmonic:63,points:points(1024,t => [.21+.07*t,.27,t,.5])},
    [[0,360,.5],[1,826,.32]],
    ...Array.from({length:45},(_,i) => ({harmonic:i+2,
      points:points(160,t => [.23,.12+.1*t,Math.cos(i*t),-.2*t])})),
  ],
})
const section = design({
  duration:.34, root:45, controls:effects,
  tones:Array.from({length:12},(_,j) => [
    points(74,t => [107+j*.51+t,.31-.05*t,.34+.04*t]),
    ...Array.from({length:15},(_,i) => ({carrier:16*j,harmonic:i+2,
      points:points(60,t => [.18/(i+2),.12/(i+2),Math.sin((i+j)*t),.11*t])})),
  ]).flat(),
})
const patches = [...presets, locked, section, {...locked,mode:'texture',motion:1,time:0}, extendPatch(presets[1]),
  full, longGain, {...full, mode:'texture', duration:.04, time:0},
  fit([input], 48000), {...presets[3], duration:.04, time:0, level:1}, extendPatch(presets[0],effects),
  {...full, ...effects}, {...full, ...effects, mode:'hit', duration:.05, time:0},
  {...locked,...keys,root:36.4}, {...extendPatch(presets[2]),...keys,root:60.3}]
const output = execFileSync('build/core-check', {
  input: Buffer.concat(patches.map(encodePatch)), maxBuffer: patches.length * 160 * 257 * 8 + 8192,
})
let offset = 0
for (const p of patches) {
  const key = Math.round(p.root)
  const engine = createEngine(p)
  const packaged = [new Float32Array(257), new Float32Array(257)]
  const state = encodePatch(p)
  buffer.set(state)
  fresh.reset(48000)
  assert.equal(fresh.load(state.length), 1)
  // A rejected load must leave all borrowed curves alive.
  buffer[54] ^= 123
  assert.equal(fresh.load(state.length), 0)
  const velocity = p.sensitivity === undefined || p.sensitivity === .5 ? 1 : .43
  fresh.on(key, velocity, 1)
  engine.on(key, velocity, 1)
  for (let i = 0; i < 160; ++i) {
    fresh.process(257)
    engine.process(...packaged)
    for (const [side, samples] of packaged.entries()) {
      for (let j = 0; j < samples.length; ++j) {
        const native = output.readFloatLE(offset)
        offset += 4
        assert.equal(rebuilt[side][j], native)
        assert.equal(samples[j], native)
      }
    }
  }
}
assert.equal(output.length, offset)
console.log(output.length / 4, 'samples agree in native, rebuilt, and packaged WebAssembly renderers.')
