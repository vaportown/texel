// SPDX-License-Identifier: MIT
import test from 'node:test'
import assert from 'node:assert/strict'
import { spectralBlend, pair } from '../src/instrument-signal.mjs'
import {
  fitInstrument,
  validateInstrument,
  prepareInstrument,
  createInstrumentEngine,
  instrumentRack,
  fitAlternatives,
  render,
  decodePatch,
  encodePatch,
  validatePatch,
  instrumentNote,
  instrumentPreset,
  readPreset,
  encodeWav,
  readInstrumentTake,
} from '../index.mjs'

import { trialOrder } from '../src/maker-trial.mjs'

test('blind three-way trials reject index three and reach all six orders once', () => {
  const inputs = ['one', 'two', 'three']
  const results = new Set()
  for (const a of [0, 1, 2]) {
    for (const b of [0, 1]) {
      const sequence = [0xffffffff, a, b]
      results.add(trialOrder(inputs, () => sequence.shift()).join())
      assert.equal(sequence.length, 0)
    }
  }
  assert.equal(results.size, 6)
  assert.deepEqual(inputs, ['one', 'two', 'three'])
})

function pluck(key, strength, brightness = 0.24, rate = 24000) {
  const f = 440 * 2 ** ((key - 69) / 12)
  const a = Float32Array.from({ length: rate * 0.42 }, (_, i) => {
    const t = i / rate,
      phase = t * Math.PI * 2 * f
    return strength * Math.exp(-6 * t) * (Math.sin(phase) + brightness * Math.sin(phase * 3))
  })
  return { key, velocity: strength < 0.2 ? 36 : 112, channels: [a], sampleRate: rate }
}
const sources = [pluck(60, 0.28), pluck(64, 0.32), pluck(60, 0.08, 0.04), pluck(64, 0.1, 0.03)]
const power = (a) => a.reduce((s, x) => s + x * x, 0) / a.length
const bank = fitInstrument(sources, { name: 'Study' })
test('an upward octave suppresses an out-of-band partial before it folds back', () => {
  const powerAt = (frequency) => {
    const c = Float32Array.from(
      { length: 60000 },
      (_, i) => 0.32 * Math.sin((i * 2 * Math.PI * frequency) / 48000)
    )
    const input = fitInstrument([{ key: 60, channels: [c], sampleRate: 48000 }], { method: 'sample' })
    const plan = prepareInstrument(input)
    return power(instrumentNote(plan, { key: 72, velocity: 112 })[0].subarray(1000, 28000))
  }
  const low = powerAt(1500),
    high = powerAt(19000)
  assert(low > 1e-4 && high / low < 1e-6, 'Alias rejection ' + 10 * Math.log10(high / low) + ' dB')
})
test('inverse search returns three editable alternatives at matched listening levels', () => {
  const { choices, original, root } = fitAlternatives(sources[0])
  assert.equal(root, 60)
  assert.equal(choices.length, 3)
  assert.notDeepEqual(choices[2].patch, choices[0].patch)
  for (const { audio, patch, error, bytes } of choices) {
    assert.equal(encodePatch(patch).length, bytes)
    assert.equal(validatePatch(patch).root, 60)
    assert(Number.isFinite(error) && error >= 0)
    assert(Math.abs(power(audio[0]) + power(audio[1]) - power(original[0]) - power(original[1])) < 1e-6)
  }
})
test('long holds and VST3 velocity splits survive round trips', () => {
  const source = {
    key: 60,
    channels: [Float32Array.from({ length: 60000 }, (_, i) => 0.2 * Math.sin(i * 0.03425))],
    sampleRate: 48000,
  }
  const plan = prepareInstrument(fitInstrument([{ ...source, velocity: 40 }, source], { sustain: true }))
  const player = createInstrumentEngine(plan)
  const l = new Float32Array(120000)
  player.on(60, 0.6)
  player.process(l, l.slice())
  assert(power(l.subarray(100000)) > 1e-4)
  assert(l.every((v, i) => !i || Math.abs(v - l[i - 1]) < 0.05))
  assert.deepEqual(instrumentNote(plan, { key: 65, velocity: 112 }), playOne(65))
  function playOne(key) {
    const audio = pair()
    player.reset()
    player.on(key, 112 / 127)
    player.process(...audio)
    return audio
  }
  const rack = instrumentRack(plan)
  assert.deepEqual(
    rack.zones.map((t) => [t.low, t.high]),
    [
      [1, 58],
      [59, 94],
      [95, 127],
    ]
  )
  for (const z of rack.zones) {
    const patch = decodePatch(z.state)
    assert.equal(patch.loop, 1)
    const [output] = render(patch, { seconds: 1.25, key: z.key, velocity: z.high / 127 })
    assert(z.gain > 0 && z.gain <= 1.951)
    assert(output.every((x) => Math.abs(x) * z.gain < 0.246))
  }
})
test('equal weights and inverted phase retain a stable pitch', () => {
  const a = pair().map((c) => c.map((_, i) => 0.1 * Math.sin(i * 0.043)))
  const b = a.map((c) => c.map((v) => -v))
  const [result] = spectralBlend([a, b], [0.5, 0.5])
  assert(power(result) > 0.0049)
})
test('a fixed attack allowance follows priority and costs one copy per shared prefix', () => {
  const a = pluck(60, 0.35),
    b = pluck(61, 0.22),
    c = { ...a, key: 64 }
  const options = { method: 'hybrid', budgetBytes: 12 * 48 * 4, quality: 'compact', kind: 'kit' }
  const bank = fitInstrument([a, { ...b, priority: 5000 }, c], options)
  assert.equal(bank.clips.length, 1)
  assert.deepEqual(
    bank.takes.map((t) => t.clip),
    [-1, 0, -1]
  )
  assert.equal((bank.clips[0].length * 3) / 4, options.budgetBytes)
  const shared = fitInstrument([{ ...a, priority: 5000 }, b, c], options)
  assert.deepEqual(
    shared.takes.map((t) => t.clip),
    [0, -1, 0]
  )
  assert(prepareInstrument(shared).zones.every((z) => power(z.audio[0]) > 0))
  const empty = fitInstrument([a, b], { ...options, budgetBytes: 2303 })
  assert.deepEqual(empty.clips, [])
  assert.throws(() => fitInstrument([a], { ...options, attackMs: 96 }))
  assert.throws(() => fitInstrument([a], { ...options, budgetBytes: -1 }))
})
test('interpolated sustained notes end at zero in both the export and the player', () => {
  const sources = [60, 64].map((key) => ({
    key,
    sampleRate: 48000,
    channels: [
      Float32Array.from(
        { length: 60000 },
        (_, i) => 0.44 * Math.sin(i / (key - 18)) + 0.13 * Math.sin(i / 13.12)
      ),
    ],
  }))
  const plan = prepareInstrument(fitInstrument(sources))
  const note = instrumentNote(plan, { key: 62, velocity: 112 })
  const engine = createInstrumentEngine(plan)
  const take = note.map((a) => new Float32Array(a.length))
  engine.on(62, 112 / 127)
  engine.process(...take)
  assert.equal(Math.abs(note[0].at(-1)), 0)
  assert.deepEqual(note, take)
})
test('keys fill the missing pitches at three strengths and retain no recorded bytes by default', () => {
  assert.equal(bank.method, 'fit')
  assert.deepEqual(bank.clips, [])
  assert.deepEqual(validateInstrument(JSON.parse(JSON.stringify(bank))), bank)
  const plan = prepareInstrument(bank)
  assert.equal(plan.zones.length, 15)
  const soft = instrumentNote(plan, { key: 62, velocity: 36 })
  const firm = instrumentNote(plan, { key: 62, velocity: 112 })
  for (const zone of plan.zones) for (const c of zone.audio) assert.equal(Math.abs(c.at(-1)), 0)
  assert.equal(soft[0].length, 60000)
  assert(power(soft[0]) > 0 && power(soft[0]) < power(firm[0]) * 0.5)
  assert(Math.abs(power(firm[0]) - power(firm[1])) < 0.0001)
  const state = readPreset(instrumentPreset(plan, { key: 62, velocity: 74 }))
  assert.equal(state.root, 62)
  assert.equal(state.mode, 'note')
})
test('choose a recording explicitly and store no duplicate attacks', () => {
  const taps = [pluck(45, 0.3), { ...pluck(45, 0.24), key: 47 }]
  const b = fitInstrument(taps, { kind: 'kit', method: 'hybrid', attackMs: 48 })
  assert.equal(b.clips.length, 1)
  assert.equal(b.clips[0].length, ((48 * 48 * 4) / 3) * 4)
  assert.equal(b.takes[0].clip, b.takes[1].clip)
  assert(Math.abs(b.takes[1].gain - 0.8) < 1e-5)
  const sample = fitInstrument(taps, { kind: 'kit', method: 'sample' })
  assert(sample.takes.every((t) => !t.state))
  const sound = instrumentNote(prepareInstrument(sample), { key: 45, velocity: 112 })
  assert(power(sound[0]) > 0)
  assert.throws(() => instrumentPreset(prepareInstrument(b), { key: 45, velocity: 112 }), /WAV/)
})
test('file input checks pitch, onset, and malformed or inaudible takes', () => {
  const data = pluck(60, 0.3)
  const x = new Float32Array(32000)
  x.set(data.channels[0], 6000)
  const take = readInstrumentTake(encodeWav([x, x], 24000))
  assert(Math.abs(take.start - 0.242) < 0.003)
  assert(Math.abs(take.pitch - 60) < 0.3)
  for (const t of [new Uint8Array(), new Uint8Array(13 * 1024 * 1024), encodeWav([x.fill(0), x], 24000)]) {
    assert.throws(() => readInstrumentTake(t))
  }
})
test('reject damaged, oversized, ambiguous, and incomplete instruments', () => {
  for (const change of [
    (b) => b.takes.pop(),
    (b) => (b.takes[0].key = -1),
    (b) => (b.takes[0].level = Infinity),
    (b) => (b.takes[0].state += '!'),
    (b) => b.clips.push('AAAA'),
    (b) => (b.name = 'file://bad'),
    (b) => (b.takes[0].velocity = 0),
    (b) => (b.takes = Array(9).fill(b.takes[0])),
    (b) => (b.kind = 'song'),
    (b) => (b.method = 'sample'),
    (b) => (b.takes[0].clip = 2),
    (b) => (b.takes[0].state = b.takes[1].state),
    (b) => (b.debug = 'extra'),
    (b) => (b.takes[0].gain = NaN),
    (b) => (b.takes[0].url = 'https://example.org'),
  ]) {
    const b = structuredClone(bank)
    change(b)
    assert.throws(() => validateInstrument(b))
  }
})
test('playback survives arbitrary block boundaries and simultaneous note releases', () => {
  const plan = prepareInstrument(bank)
  function play(block) {
    const engine = createInstrumentEngine(plan, 44100)
    const left = new Float32Array(56000),
      right = left.slice()
    const run = (a, b) => {
      for (let j = a; j < b; j += block)
        engine.process(left.subarray(j, Math.min(b, j + block)), right.subarray(j, Math.min(b, j + block)))
    }
    assert.throws(() => engine.on(128))
    assert.throws(() => engine.on(60, NaN))
    assert.throws(() => engine.process(right, right))
    engine.on(62, 0.58, 7)
    run(0, 1001)
    engine.on(62, 0.81, 9)
    engine.off(62, 7)
    engine.bend(0.46, 9)
    engine.pressure(0.55, 9)
    engine.pedal(true)
    engine.off(62, 9)
    run(1001, 6543)
    assert(power(left.subarray(4900, 6543)) > 1e-7)
    engine.pedal(false)
    run(6543, left.length)
    assert.equal(engine.active(), false)
    assert(left.every(Number.isFinite))
    engine.reset()
    return left
  }
  assert.deepEqual(play(127), play(1024))
})

test('a chord shares the native output safety curve and leaves quiet notes alone', () => {
  const p = prepareInstrument(bank)
  const chord = (n) => {
    const voice = createInstrumentEngine(p)
    for (let i = 0; i < n; i++) voice.on(60, 1, i, 0)
    const c = new Float32Array(6000)
    voice.process(c, new Float32Array(c.length))
    return c
  }
  const one = chord(1),
    full = chord(12)
  assert(one.some((x) => Math.abs(x) > 0.1))
  for (let i = 0; i < full.length; i++) {
    const x = 12 * one[i],
      expected = Math.abs(x) > 0.8 ? Math.sign(x) * (1 - 0.04 / (Math.abs(x) - 0.6)) : x
    assert(Math.abs(full[i] - expected) < 1e-5)
  }
})
function steady(seconds, hz = 440) {
  const channels = [
    Float32Array.from({ length: 48000 * seconds }, (_, i) => 0.25 * Math.sin((i * 2 * Math.PI * hz) / 48000)),
  ]
  return { key: 69, sampleRate: 48000, channels }
}
for (const duration of [0.04, 0.25, 0.6, 1.25])
  test('hold the audible body of a ' + duration + ' s take without gaps', () => {
    for (const hz of [440, 437.25]) {
      const sound = fitInstrument([steady(duration, hz)], { method: 'sample', sustain: true })
      const player = createInstrumentEngine(prepareInstrument(sound))
      player.on(69, 1)
      const l = new Float32Array(144000)
      player.process(l, l.slice())
      const early = power(l.subarray(480, 960))
      assert(early > 1e-4)
      for (let i = 960; i + 1440 <= l.length; i += 1440) {
        const ratio = power(l.subarray(i, i + 1440)) / early
        assert(ratio > 0.7 && ratio < 1.3, 'power ratio ' + ratio + ' at ' + i + ' frames')
      }
      assert(l.every((v, i) => !i || Math.abs(v - l[i - 1]) < 0.04))
      player.off(69)
      player.process(l, l.slice())
      assert(!player.active())
    }
  })
for (const [key, seconds] of [
  [21, 0.08],
  [33, 0.04],
  [48, 0.04],
  [55, 0.04],
  [69, 0.04],
]) {
  test('a short sustained key ' + key + ' keeps its pitch and has no steady offset', () => {
    const hz = 440 * 2 ** ((key - 69) / 12)
    const source = { ...steady(seconds, hz), key }
    const file = fitInstrument([source], { method: 'sample', sustain: true })
    const plan = prepareInstrument(file)
    const voice = createInstrumentEngine(plan)
    voice.on(key, 1)
    const l = new Float32Array(57600)
    voice.process(l, l.slice())
    const { jump } = plan.zones[0].loop
    // Measure over complete cycles. Half a bass cycle can bias a 1 s window.
    const tail = l.subarray(-jump * Math.floor(48000 / jump))
    const crossings = []
    let sum = 0
    for (let i = 0; i < tail.length; i++) {
      if (i && tail[i - 1] < 0 && tail[i] >= 0) crossings.push(i)
      sum += tail[i]
    }
    assert(Math.abs(sum / tail.length) < 0.00001, 'DC ' + sum / tail.length)
    const frequency = (48000 * (crossings.length - 1)) / (crossings.at(-1) - crossings[0])
    assert(Math.abs(1200 * Math.log2(frequency / hz)) < 8, frequency + ' vs ' + hz)
    assert(power(tail) > 0.0001)
  })
}
test('a take shorter than one bass cycle can play once but cannot be sustained', () => {
  const source = { ...steady(0.04, 16.35), key: 12 }
  const file = fitInstrument([source], { method: 'sample' })
  assert(prepareInstrument(file).zones[0].level > 0)
  assert.throws(() => prepareInstrument({ ...file, sustain: true }), /longer take on key 12/)
})
test('a lifted key on the pedal is replaced before the oldest held note', () => {
  const player = createInstrumentEngine(
    prepareInstrument(fitInstrument([steady(1.25)], { method: 'sample', sustain: true }))
  )
  player.pedal(true)
  for (let k = 60; k <= 72; k++) {
    player.on(k, 0.5, k)
    if (k === 61) player.off(k, k)
  }
  player.pedal(false)
  for (let k = 62; k <= 72; k++) player.off(k, k)
  const a = new Float32Array(89600)
  player.process(a, a.slice())
  assert(player.active() && power(a.subarray(-2048)) > 1e-5)
})
test('nearest velocity changes at the midpoint of the recorded layers', () => {
  const plan = prepareInstrument(
    fitInstrument(
      [
        { ...steady(0.25, 260), velocity: 36 },
        { ...steady(0.25, 780), velocity: 112 },
      ],
      { method: 'sample', blend: false }
    )
  )
  assert.deepEqual(
    plan.zones.map(({ low, high }) => [low, high]),
    [
      [1, 74],
      [75, 127],
    ]
  )
  for (const velocity of [73, 74, 75, 92, 93]) {
    const engine = createInstrumentEngine(plan)
    engine.on(69, Math.fround(velocity / 127))
    const c = new Float32Array(9600)
    engine.process(c, c.slice())
    const crossings = c.filter((v, i) => v > 0 && c[i - 1] <= 0).length
    assert(Math.abs(crossings - (velocity <= 74 ? 52 : 156)) <= 1)
  }
})
test('the sustained part of a decaying note does not re-strike at each seam', () => {
  const source = steady(0.6, 392)
  const c = source.channels[0]
  for (let i = 0; i < c.length; i++) c[i] *= Math.exp(-i / 5800)
  const file = fitInstrument([source], { method: 'sample', sustain: true })
  const plan = prepareInstrument(file)
  const player = createInstrumentEngine(plan)
  player.on(69, 0.85)
  const out = new Float32Array(144000)
  player.process(out, out.slice())
  const levels = []
  for (let i = 48000; i < out.length - 1200; i += 600) levels.push(power(out.subarray(i, i + 1200)))
  const ripple = 10 * Math.log10(Math.max(...levels) / Math.min(...levels))
  assert(ripple < 1.2, 'sustained range ' + ripple + ' dB')
  assert(Math.max(...levels) < 0.25 * power(out.subarray(480, 1440)))
  for (const loop of [
    { end: 50000, fade: 0, jump: 2000 },
    { end: 59900, fade: 200, jump: 800 },
    { end: 1000, fade: 700, jump: 700 },
  ]) {
    assert.throws(() => createInstrumentEngine({ ...plan, zones: [{ ...plan.zones[0], loop }] }))
  }
})
