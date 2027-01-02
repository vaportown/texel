// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict'
import test from 'node:test'
import { makerJob } from '../src/maker-worker.mjs'
import { wrapState } from '../src/patch.mjs'
import {
  fitInstrument, movementExample, encodeWav, performancePreset, readPerformanceProgram,
  renderInstrument, renderMovement, instrumentNote,
} from '../index.mjs'

const note = { key: 60, velocity: 100, repeat: 0 }
const controls = { color: Math.fround(0.12), motion: Math.fround(0.93) }
const samples = Float32Array.from({ length: 16000 }, (_, i) => 0.3 * Math.sin(i / 14))
const keys = fitInstrument([{ key: 60, velocity: 100, channels: [samples], sampleRate: 24000 }],
  { name: 'One tone', method: 'sample' })

for (const input of [movementExample(4), keys]) {
  test('the builder recalls '+input.format+' controls in a preset, Set, and WAV', () => {
    const bytes = performancePreset(input, controls)
    const result = makerJob({ action: 'open', bytes, sampleRate: 44100 })
    const job = (action) => makerJob({ ...result, action, note })
    const original = readPerformanceProgram(bytes)
    assert.deepEqual(readPerformanceProgram(job('performance')), original)
    assert.deepEqual(readPerformanceProgram(wrapState(job('set'))), original)
    assert.deepEqual(result.controls, controls)
    assert.deepEqual(result.program, input)
    const audio = input.format === 'TXM1' ? renderMovement : renderInstrument
    const args = { ...controls, key: note.key, velocity: note.velocity / 127 }
    const rate = input.format === 'TXM1' ? 44100 : 48000
    const expected = encodeWav(audio(result.plan, args), rate, { format: 'pcm24' })
    assert(Buffer.from(job('wav')).equals(Buffer.from(expected)))
    const { choices } = makerJob({ ...result, note, action: 'compare', options: { method: 'nearest' } })
    const reference = input.format === 'TXM1' ? audio(result.plan, args) : instrumentNote(result.plan, note, controls)
    // Level matching can change one gain, never the timbre or relative phase.
    let dot = 0, power = 0, actual = 0
    for (const [side, channel] of reference.entries()) for (const [i, x] of channel.entries()) {
      const y = choices[0].audio[side][i]
      dot += x*y
      power += x*x
      actual += y*y
    }
    assert(dot / Math.sqrt(power * actual) > 1 - 1e-8)
    const json = new TextEncoder().encode(JSON.stringify(input))
    const clean = makerJob({ action: 'open', bytes: json })
    assert.deepEqual(readPerformanceProgram(makerJob({ ...clean, action: 'performance' })).controls,
      { color: 0.5, motion: 0.5 })
  })
}
