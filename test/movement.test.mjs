// SPDX-License-Identifier: MIT
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  movement,
  validateMovement,
  readMovement,
  prepareMovement,
  createMovementEngine,
  renderMovement,
  movementPreset,
  performancePreset,
  readPerformancePreset,
  readPerformanceProgram,
  readPreset,
  presets,
} from '../index.mjs'
import { Angle } from '../src/resonance.mjs'

const modes = ['body', 'phase', 'grains']
const plans = modes.map((mode) => prepareMovement(movement({ mode })))
const pair = (n) => [new Float32Array(n), new Float32Array(n)]
const peak = (a) => a.reduce((m, x) => Math.max(m, Math.abs(x)), 0)
const rms = (a) => Math.sqrt(a.reduce((s, x) => s + x * x, 0) / a.length)
const distance = (a, b) => rms(a.map((x, i) => x - b[i])) / rms(a)

test('a host round trip keeps the editable movement separate from its track controls', () => {
  const program = movement()
  const controls = { color: 0.25, motion: 0.75 }
  const bytes = performancePreset(program, controls)
  assert.deepEqual(readPerformanceProgram(bytes), { program, controls })
  assert.deepEqual(readPerformancePreset(bytes), program)
  assert.throws(() => performancePreset(program, { motion: NaN }))
  assert.throws(() => performancePreset(program, { color: 1.05 }))
  assert.notDeepEqual(
    renderMovement(program, { gate: 0.2, seconds: 0.25, ...controls })[0],
    renderMovement(program, { gate: 0.2, seconds: 0.25 })[0]
  )
})
test('a movement keeps its path, sources, tuning and seed in a bounded, data-only file', () => {
  for (const mode of modes) {
    const file = movement({ mode })
    const copy = readMovement(new TextEncoder().encode(JSON.stringify(file)))
    assert.deepEqual(copy, file)
    for (const bad of [
      { controls: [0, 0.5, 0.3, NaN] },
      {
        points: [
          [0.1, 0, 1],
          [0.2, 0.5, 1],
        ],
      },
      {
        points: [
          [0, 0, 1],
          [0, 0.5, 1],
        ],
      },
      { seed: 0 },
      { mode: 'unknown' },
      {
        points: [
          [0, 0, 1],
          [13, 0, 0],
        ],
      },
      { points: Array(1025).fill([1, 0, 0]) },
      {
        points: [
          [0, 0, 1],
          [0.1, Infinity, 1],
        ],
      },
      { root: 128 },
      { name: 'data:text' },
      { sources: [] },
      { sources: ['AAAA'] },
      { debug: 'hi' },
      { controls: Array(4) },
    ])
      assert.throws(() => validateMovement({ ...file, ...bad }))
  }
  assert.throws(() => readMovement(new Uint8Array(1024 * 1024 + 1)))
  assert.throws(() => movement({ mode: 'grains', sources: [presets[0]] }))
  assert.throws(() => createMovementEngine({ ...plans[2], audio: [[], []] }))
  assert.throws(() => createMovementEngine(plans[0], 44100))
})
test('the initial strike leaves room to hear friction and the grain tail has space to decay', () => {
  const [body] = renderMovement(plans[0]),
    [cloud] = renderMovement(plans[2])
  const attack = rms(body.subarray(0, 22000))
  const scrape = rms(body.subarray(70000, 145000))
  assert(attack > scrape && attack < 10 * scrape, [attack, scrape].join('/'))
  assert(peak(body) < 0.62)
  assert(rms(cloud.subarray(48000 * 3.9, 48000 * 4.1)) > 0.00025)
})
for (const plan of plans)
  test(plan.mode + ' plays the same path after reset and at arbitrary block boundaries', () => {
    const player = createMovementEngine(plan)
    const render = (size, manual = false) => {
      const take = pair(48000)
      player.reset()
      player.on(55, 0.8, 91)
      if (manual) player.move(0.8, 0.68)
      for (let i = 0; i < take[0].length; i += size) player.process(...take.map((c) => c.subarray(i, i + size)))
      return take[0]
    }
    const original = render(128)
    assert(peak(original) > 0.001 && peak(original) <= 0.681)
    const rendered = render(113)
    assert(peak(original.map((v, i) => v - rendered[i])) < 1e-6)
    assert(distance(original, render(1009, true)) > 0.05)
    player.follow()
    player.wheel(0.4)
    player.pressure(0.4, 91)
    player.bend(3)
    player.pedal(true)
    player.off(55, 91)
    player.process(...pair(82000))
    assert(player.active())
    player.pedal(false)
    player.process(...pair(82000))
    assert(!player.active())
    for (const invalid of [
      () => player.move(2, 0.1),
      () => player.set(0, -0.1),
      () => player.pressure(NaN),
      () => player.on(128),
    ])
      assert.throws(invalid)
    const output = pair(10000)
    for (let i = 0; i < 9; i++) {
      player.on(i % 2 ? 127 : 0, 1, i)
      player.process(...output)
      assert(output.every((c) => Number.isFinite(peak(c))))
      player.off(0, i)
    }
    player.reset()
    player.process(...output)
    assert(output.every((c) => !peak(c)))
  })
test('changing each of the movement controls changes the sound', () => {
  for (const plan of plans) {
    const [base] = renderMovement(plan, { gate: 0.8, seconds: 0.9 })
    for (const [i, x] of plan.controls.entries()) {
      const controls = plan.controls.with(i, x >= 0.5 ? 0.04 : 0.95)
      const [next] = renderMovement({ ...plan, controls }, { gate: 0.8, seconds: 0.9 })
      assert(distance(base, next) > 0.0001, plan.mode + ' ' + i)
    }
  }
})
test('phase feedback is oversampled and filtered before decimation', () => {
  for (const key of [69, 76, 81, 84]) {
    const wave = (factor) => {
      const angle = new Angle(48000, factor)
      const hz = 440 * 2 ** ((key - 69) / 12)
      return Float32Array.from({ length: 24100 }, () => angle.tick(hz, 4.73, 6.45, 0, 0)).subarray(
        factor === 1 ? 48 : 60,
        factor === 1 ? 24048 : 24060
      )
    }
    const target = wave(16)
    assert(distance(target, wave(4)) < 0.057 * distance(target, wave(1)))
  }
})
test('a frozen movement travels in a standard hit preset', () => {
  const options = { gate: 0.3, seconds: 0.7, key: 65, sampleRate: 44100 }
  const program = movement({ mode: 'phase', name: 'Afterimage' })
  const p = readPreset(movementPreset(program, options))
  assert.equal(p.root, 65)
  assert.equal(p.mode, 'hit')
  assert.equal(p.name, program.name)
})

test('summed movements use the same protection as the plug-in', () => {
  const plan = prepareMovement(
    movement({
      mode: 'body',
      controls: [0.7, 0.6, 1, 0.4],
      points: [
        [0, 0.6, 1],
        [2, 0.6, 1],
      ],
    })
  )
  const chord = (n) => {
    const player = createMovementEngine(plan)
    for (let i = 0; i < n; i++) player.on(60, 1, i)
    const a = pair(48000)
    player.process(...a)
    return a[0]
  }
  const one = chord(1),
    full = chord(4)
  assert(peak(one) > 0.2)
  for (let i = 0; i < full.length; i++) {
    const x = 4 * one[i],
      expected = Math.abs(x) > 0.8 ? Math.sign(x) * (1 - 0.04 / (Math.abs(x) - 0.6)) : x
    assert(Math.abs(full[i] - expected) < 1e-5)
  }
})
test('a key on the pedal gives way to the finger holding a movement', () => {
  const synth = createMovementEngine(plans[1])
  synth.pedal(true)
  for (let k = 60; k <= 64; k++) {
    synth.on(k, 0.8, k)
    if (k === 61) synth.off(k, k)
  }
  synth.pedal(false)
  for (let k = 62; k <= 64; k++) synth.off(k, k)
  const a = pair(89600)
  synth.process(...a)
  assert(synth.active() && peak(a[0].subarray(-2048)) > 0.001)
})
