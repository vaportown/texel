// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import {
  fitInstrument,
  prepareInstrument,
  createInstrumentEngine,
  createMovementEngine,
  movement,
  prepareMovement,
  performancePreset,
  readPerformancePreset,
  movementCatalog,
  movementExample,
} from '../index.mjs'

function pluck(key, velocity, alternate = 0) {
  const hz = 440 * 2 ** ((key - 69) / 12)
  const c = Float32Array.from({ length: 32000 }, (_, i) => {
    const w = (2 * Math.PI * i * hz) / 48000
    return (
      (Math.exp(-i / 13000) *
        (0.23 * Math.sin(w) + (0.0009 * velocity + 0.055 * alternate) * Math.cos(3 * w)) *
        velocity) /
      127
    )
  })
  return { key, velocity, channels: [c], sampleRate: 48000 }
}

function* programs() {
  yield movement()
  yield movement({ mode: 'phase' })
  yield movement({ mode: 'grains' })
  const keys = [pluck(60, 36), pluck(64, 36), pluck(60, 112), pluck(64, 112)]
  yield fitInstrument(keys, { name: 'Layers' })
  yield fitInstrument(keys, { name: 'Stereo', method: 'sample' })
  for (const n of [1920, 12000, 28800, 60000]) {
    const channels = [
      Float32Array.from({ length: n }, (_, i) => 0.25 * Math.sin((i * 2 * Math.PI * 437.25) / 48000)),
    ]
    yield fitInstrument([{ channels, key: 69, sampleRate: 48000 }], {
      name: 'Hold ' + n,
      method: 'sample',
      sustain: true,
    })
  }
  yield fitInstrument([pluck(60, 84), pluck(60, 84, 1), pluck(64, 112)], {
    name: 'Alternates',
    kind: 'kit',
    method: 'hybrid',
    alternate: true,
  })
  for (let i = 0; i < movementCatalog.length; i++) yield movementExample(i)
}

// Use different buffer lengths from the host. Three overlapping MIDI notes
// exercise the selected root, neighboring pitches, repeats, and note-offs.
function performance(file) {
  const mapped = file.format === 'TXI1'
  const plan = mapped ? prepareInstrument(file) : prepareMovement(file)
  const synth = mapped ? createInstrumentEngine(plan) : createMovementEngine(plan)
  const key = mapped ? plan.keys[Math.floor((plan.keys.length - 1) / 2)] : plan.root
  const high = key > 123 ? key - 4 : key + 4
  const left = new Float32Array(48000 * 5),
    right = left.slice()
  let start = 0
  function play(end) {
    synth.process(left.subarray(start, end), right.subarray(start, end))
    start = end
  }
  synth.on(key, 1, 1)
  play(55003)
  synth.off(key, 1)
  play(64071)
  synth.on(high, Math.fround(0.57), 2)
  play(89305)
  synth.on(key, Math.fround(0.81), 3)
  play(109027)
  synth.off(high, 2)
  play(158027)
  synth.off(key, 3)
  play(left.length)
  return [left, right]
}
const [program, binary] = process.argv.slice(2).map((p) => resolve(p))
const dir = mkdtempSync(join(tmpdir(), 'texel-host-'))
try {
  for (const file of programs()) {
    const input = join(dir, file.name + '.vstpreset'),
      output = join(dir, file.name + '.f32')
    const preset = performancePreset(file)
    assert.deepEqual(readPerformancePreset(preset), file)
    writeFileSync(input, preset, { flag: 'wx' })
    execFileSync(program, [binary, '--preset', input, '--render', output])
    const native = readFileSync(output),
      web = performance(file)
    assert.equal(native.length, web[0].length * 8)
    let peak = 0,
      error = 0,
      loss = 0,
      energy = 0
    for (let i = 0; i < web[0].length; i++)
      for (let k = 0; k < 2; k++) {
        const v = native.readFloatLE(8 * i + 4 * k)
        const delta = v - web[k][i]
        peak = Math.max(peak, Math.abs(v))
        error = Math.max(error, Math.abs(delta))
        loss += delta * delta
        energy += v * v
      }
    const relative = Math.sqrt(loss / energy)
    console.log(file.name, preset.length, 'bytes, peak', peak, 'maximum error', error, 'relative RMS', relative)
    assert(peak > 0.001 && peak <= 1 && error < 0.0005 && relative < 0.001, file.name)
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}
