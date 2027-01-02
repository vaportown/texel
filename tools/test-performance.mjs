// SPDX-License-Identifier: MIT
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { fitInstrument, movementExample, performanceState } from '../index.mjs'

function exercise(file) {
  const bytes = performanceState(file)
  const length = Buffer.alloc(4)
  length.writeUInt32LE(bytes.length)
  const input = Buffer.concat([length, bytes])
  const power = Number(execFileSync('build/program-check', [], { input }))
  assert(Number.isFinite(power))
  return power
}
function tone(frequency) {
  const c = Float32Array.from({ length: 60000 }, (_, i) => 0.32 * Math.sin((i * 2 * Math.PI * frequency) / 48000))
  return fitInstrument([{ key: 60, channels: [c], sampleRate: 48000 }], { method: 'sample' })
}
const low = exercise(tone(1500)),
  high = exercise(tone(19000))
assert(low > 1e-4 && high / low < 1e-6)
console.log('Native octave-up alias level', 10 * Math.log10(high / low), 'dB relative to the passband tone.')
for (const i of [0, 4, 8]) exercise(movementExample(i))
console.log('Program state, expression, sample rate limits, and voice replacement passed.')
