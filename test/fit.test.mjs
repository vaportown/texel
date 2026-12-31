// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict'
import test from 'node:test'
import {decodePatch, encodePatch, fit, readPreset, render, vstPreset} from '../index.mjs'
import {train} from '../src/train.mjs'

const sampleRate = 24000, turn = 2 * Math.PI
const signal = (fn, rate = sampleRate, seconds = 1) =>
  Float32Array.from({length: Math.round(rate * seconds)}, (_, i) => fn(i / rate, i))
const sine = (hz, t) => Math.sin(turn * hz * t)
function noise(seed) {
  return () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    return seed / 2147483648 - 1
  }
}

function output(model, x, k) {
  const w = model.weights, offset = k * 49
  let y = w[offset]
  for (let i = 0; i < 48; i++) {
    y += w[offset + i + 1] * Math.sin(turn * (model.frequency[i] * x + model.phase[i]))
  }
  return y
}

function power(x) {
  return x.reduce((s, a) => s + a * a, 0) / x.length
}

// Measure rejection as well as the desired pitch. The synthesized attack
// phase is independent of the example.
function concentration(x, hz) {
  let s = 0, c = 0
  for (let i = 0; i < x.length; i++) {
    s += x[i] * sine(hz, i / sampleRate)
    c += x[i] * Math.cos(turn * hz * i / sampleRate)
  }
  return (2 * (s * s + c * c)) / (x.length * x.length * power(x))
}

test('fit a tone at its own sample rate, replay from a VST3 preset, and transpose', () => {
  const input = signal(t => 0.35 * sine(440, t) + 0.17, 44100)
  const before = input.slice()
  const patch = fit([input], 44100, {name: 'Tone', seed: 3})
  assert.deepEqual(input, before)
  assert.equal(patch.mode, 'note')
  assert.equal(patch.root, 69)
  assert.equal(patch.name, 'Tone')
  assert.deepEqual(readPreset(vstPreset(patch)), patch)
  const [x, right] = render(readPreset(vstPreset(patch)), {sampleRate})
  assert.deepEqual(x, right)
  assert.ok(concentration(x, 440) > 0.99)
  const [higher] = render(patch, {sampleRate, key: 81})
  assert.ok(concentration(higher, 880) > 0.99)
  assert.ok(concentration(higher, 440) < 0.001)
})

test('quiet fundamental and crossing partials retain independent pitch and level', () => {
  const tone = signal(t => 0.16 * sine(220, t) + 0.64 * sine(440, t) + 0.3 * sine(660, t))
  assert.equal(fit([tone], sampleRate).root, 57)
  const left = signal(t => sine(400 + 250 * t, t))
  const right = signal(t => 0.55 * sine(900 - 250 * t, t))
  const {model} = fit([left, right], sampleRate)
  for (const t of [0.1, 0.3, 0.7, 0.9]) {
    const value = k => output(model, Math.sqrt(t), k)
    const ratio = value(5) / value(1)
    assert.ok(Math.abs(2 ** value(0) - (400 + 500 * t)) < 5)
    assert.ok(Math.abs(2 ** value(3) - (900 - 500 * t)) < 5)
    assert.ok(Math.abs(ratio - 0.55) < 0.06)
  }
})

test('fast sweeps stay pitched and the learned weights beat a constant timbre', () => {
  const {model, mode} = fit([signal(t => sine(320 + 800 * t, t))], sampleRate)
  assert.equal(mode, 'note')
  let dynamic = 0, constant = 0
  for (let i = 1; i < 20; i++) {
    const t = i / 20, expected = 320 + 1600 * t
    dynamic += Math.abs(2 ** output(model, Math.sqrt(t), 0) - expected)
    constant += Math.abs(2 ** model.weights[0] - expected)
  }
  assert.ok(dynamic / 19 < 3)
  assert.ok(dynamic < constant * 0.01)
})

test('learning the hidden layer improves a rapidly changing control beyond the initial cosine basis', () => {
  const n = 128, rows = Array.from({length: n}, (_, i) => {
    const y = new Float64Array(56)
    y[36] = 0.4 + 0.3 * Math.sin(turn * 22.32 * (i + 0.5) / n + 0.8)
    return y
  })
  const model = train(rows)
  // The initial features are orthogonal. Their unregularized projection is
  // the best possible fit when only the output weights may change.
  const basis = (j, i) => Math.cos(j * Math.PI * (i + 0.5) / n)
  const projected = Array.from({length: 49}, (_, j) =>
    rows.reduce((s, y, i) => s + y[36] * basis(j, i), 0) * (j ? 2 : 1) / n)
  let fixed = 0, learned = 0
  for (let i = 0; i < n; i++) {
    const v = projected.reduce((s, w, j) => s + w * basis(j, i), 0)
    fixed += (v - rows[i][36]) ** 2
    learned += (output(model, (i + 0.5) / n, 36) - rows[i][36]) ** 2
  }
  assert.ok(learned < fixed / 4)
})

test('a decaying impact retains its transient, tail, and silent gap', () => {
  const random = noise(79)
  const impact = signal(t => t < 0.36 ? Math.exp(-14 * t) * (0.5 * sine(351, t) + 0.4 * random()) : 0)
  const patch = fit([impact], sampleRate)
  assert.equal(patch.mode, 'hit')
  const [x] = render(patch, {sampleRate, gate: 0.004})
  assert.ok(power(x.slice(0, 480)) > 0.005)
  assert.ok(power(x.slice(960, 1920)) > 0.0005)
  assert.ok(power(x.slice(4800, 7200)) < 0.0003)
  assert.equal(power(x.slice(12000)), 0)
})

test('noise changes color, keeps its stereo image, and repeats from a seed', () => {
  let low = 0, last = 0
  const random = noise(83)
  const x = signal(t => {
    const v = random()
    low += 0.03 * (v - low)
    const y = (1 - t) * low * 7 + t * (v - last)
    last = v
    return y
  })
  const anti = [x, x.map(v => -v)]
  const p = fit(anti, sampleRate, {seed: 394})
  assert.equal(p.mode, 'texture')
  assert.ok(p.model.correlation < -0.99)
  assert.deepEqual(encodePatch(fit(anti, sampleRate, {seed: 394})), encodePatch(p))
  const [l, r] = render(p, {sampleRate})
  const [repeat] = render(decodePatch(encodePatch(p)), {sampleRate})
  assert.deepEqual(l, repeat)
  assert.ok(power(l.map((v, i) => v + r[i])) < 0.02 * power(l))
  const brightness = a => power(a.map((v, i) => i ? v - a[i - 1] : 0)) / power(a)
  assert.ok(brightness(l.slice(19200, 21600)) > 5 * brightness(l.slice(1200, 3600)))
  assert.notDeepEqual(l, render({...p, seed: 395}, {sampleRate})[0])
})

test('an isolated pulse near the end of eight seconds survives without storing waveform data', () => {
  const pulse = new Float32Array(8 * 8000)
  pulse[62300] = 1
  const p = fit([pulse], 8000, {mode: 'texture', root: 67.25})
  assert.equal(p.root, 67.25)
  assert.equal(p.mode, 'texture')
  const [x] = render(p, {sampleRate: 8000})
  assert.equal(power(x.slice(0, 60000)), 0)
  assert.ok(power(x.slice(61700, 62900)) > 0.0001)
  const q = fit([signal(t => sine(330, t), 192000, 0.04)], 192000)
  assert.equal(q.duration, Math.fround(0.04))
  assert.equal(encodePatch(q).length, encodePatch(p).length)
})

test('reject malformed, silent, DC-only, and out-of-bounds sources before synthesis', () => {
  const v = signal(t => sine(330, t), 8000, 0.04)
  for (const input of [null, [], [v, v, v], [v, v.slice(1)], [Array.from(v)], [v.slice(1)],
    [new Float32Array(64001)], [v.slice().fill(0)], [v.slice().fill(0.2), v.slice().fill(-0.1)]]) {
    assert.throws(() => fit(input, 8000))
  }
  for (const value of [NaN, Infinity, -Infinity]) {
    const x = v.slice()
    x[x.length - 1] = value
    assert.throws(() => fit([v, x], 8000), /finite/)
  }
  for (const rate of [NaN, 7999, 192001, '48000']) assert.throws(() => fit([v], rate))
  for (const options of [null, [], {mode: 'other'}, {root: NaN}, {root: 128}, {name: ''},
    {name: 'x'.repeat(32)}, {seed: 0}, {seed: 2 ** 32}, {seed: 0.2}, {level: 0}]) {
    assert.throws(() => fit([v], 8000, options))
  }
})

test('a one-sided pulse cannot turn later digital silence into a DC tail', () => {
  const p = fit([signal(t => t < 0.2 ? Math.exp(-16 * t) : 0)], sampleRate)
  assert.equal(p.mode, 'hit')
  assert.ok(p.model.envelope.slice(-100).every(v => v === 0))
  const [x] = render(p, {sampleRate})
  assert.ok(power(x.slice(0, 1200)) > 0.001)
  assert.equal(power(x.slice(12000)), 0)
})

test('out-of-band energy cannot amplify numerical leakage into a false note', () => {
  const high = signal(t => sine(21000, t), 48000, 0.25)
  assert.throws(() => fit([high], 48000), /13.5 kHz/)
  const both = high.map((x, i) => x + 0.1 * sine(440, i / 48000))
  assert.equal(fit([both], 48000).root, 69)
})

test('a delayed pitched impact fires once at the intended time without early noise', () => {
  for (const delay of [0.2, 0.8]) {
    const random = noise(89)
    const x = signal(t => t < delay ? 0 : Math.exp(-17 * (t - delay)) *
      (0.65 * sine(237, t) + 0.2 * sine(823, t) + 0.13 * random()))
    const p = fit([x], sampleRate)
    assert.equal(p.mode, 'hit')
    const [y] = render(p, {sampleRate, seconds: 2})
    assert.equal(power(y.slice(0, Math.round((delay - 0.008) * sampleRate))), 0)
    assert.ok(power(y.slice(Math.round(delay * sampleRate), Math.round((delay + 0.03) * sampleRate))) > 0.005)
    assert.equal(power(y.slice(sampleRate + 120)), 0)
  }
})

test('a low metallic strike preserves the ringing tone in the first 50 ms', () => {
  const random = noise(392)
  const x = signal(t => Math.exp(-3 * t) *
    (0.55 * sine(307, t) + 0.25 * sine(307 * Math.SQRT2, t) + 0.1 * sine(307 * 2.13, t)) +
    0.3 * Math.exp(-80 * t) * random(), sampleRate, 2)
  const p = fit([x], sampleRate)
  const [y] = render(p, {sampleRate})
  assert.ok(concentration(y.slice(0, 1200), 307) > 0.45)
  assert.ok(concentration(y.slice(1200, 2400), 307) > 0.7)
})

test('a short, steep chirp follows the frequency sweep instead of becoming filtered noise', () => {
  const sweep = signal(t => Math.exp(-5 * t) * sine(480 + 9000 * t, t), sampleRate, 0.32)
  const p = fit([sweep], sampleRate)
  for (const t of [0.03, 0.08, 0.15, 0.25]) {
    const x = Math.sqrt(t / p.duration)
    assert.ok(Math.abs(2 ** output(p.model, x, 0) - (480 + 18000 * t)) < 25)
    assert.ok(output(p.model, x, 1) > 0.55)
  }
})

test('a moving stereo texture retains its pan and keeps sounding after the example ends', () => {
  const random = noise(90)
  const hiss = signal(t => random() * (0.5 + 0.32 * sine(2.9, t)), sampleRate, 3)
  const input = [hiss.map((v, i) => v * Math.cos(Math.PI * i / (2 * hiss.length))),
    hiss.map((v, i) => v * Math.sin(Math.PI * i / (2 * hiss.length)))]
  const patch = fit(input, sampleRate)
  assert.equal(patch.mode, 'texture')
  const result = render(patch, {sampleRate, seconds: 5})
  function balance(channels, t) {
    const at = Math.round(t * sampleRate)
    const [l, r] = channels.map(x => power(x.subarray(at, at + 2400)))
    return l / (l + r)
  }
  for (const t of [0, 0.6, 1.4, 2.1, 2.9]) {
    assert.ok(Math.abs(balance(result, t) - balance(input, t)) < 0.04)
  }
  for (const x of result) assert.ok(power(x.subarray(4 * sampleRate)) > 0.001)
})

test('quiet filtered wind keeps silent intervals between gusts', () => {
  const random = noise(83)
  let low = 0
  const x = signal(t => {
    low += 0.02 * (random() - low)
    if ((t > 0.85 && t < 1.38) || (t > 1.96 && t < 2.87)) return 0
    return 0.0004 * low * (1 + 0.5 * sine(1.32, t))
  }, sampleRate, 4)
  const patch = fit([x], sampleRate)
  assert.equal(patch.mode, 'texture')
  const [y] = render(patch, {sampleRate})
  for (const t of [0.2, 1.5, 3.1]) assert.ok(power(y.slice(t * sampleRate, t * sampleRate + 2400)) > 0.0002)
  for (const t of [1, 2.2]) assert.equal(power(y.slice(t * sampleRate, t * sampleRate + 4800)), 0)
})
