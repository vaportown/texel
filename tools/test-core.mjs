// SPDX-License-Identifier: MIT
import {execFileSync} from 'node:child_process'
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import {createEngine, encodePatch, presets, fit} from '../index.mjs'

const data = readFileSync('build/texel.wasm')
const module = new WebAssembly.Module(data)
assert.deepEqual(WebAssembly.Module.imports(module), [])
const fresh = new WebAssembly.Instance(module).exports
const memory = fresh.memory.buffer
const buffer = new Uint8Array(memory, fresh.patch(), 12480)
const rebuilt = [fresh.left(), fresh.right()].map(p => new Float32Array(memory, p, 257))

const input = Float32Array.from({length: 32000}, (_, i) => Math.sin(i * (.084 + .000007 * i)))
const patches = [...presets, fit([input], 48000), {...presets[3], duration: .04, time: 0, level: 1}]
const output = execFileSync('build/core-check', {
  input: Buffer.concat(patches.map(encodePatch)), maxBuffer: 4000000,
})
let offset = 0
for (const p of patches) {
  const key = Math.round(p.root)
  const engine = createEngine(p)
  const packaged = [new Float32Array(257), new Float32Array(257)]
  buffer.set(encodePatch(p))
  fresh.reset(48000)
  assert.equal(fresh.load(), 1)
  fresh.on(key, 1, 1)
  engine.on(key, 1, 1)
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
