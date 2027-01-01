// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict'
import test from 'node:test'
import {createEngine, parameters, presets, render, validatePatch} from '../index.mjs'

const energy = signal => signal.reduce((sum, x) => sum + x * x, 0) / signal.length
const stereo = n => [new Float32Array(n), new Float32Array(n)]
const run = (e, n) => {
  const channels = stereo(n)
  e.process(...channels)
  return channels[0]
}

test('Note holds the audible body of early, late, or interrupted sounds', () => {
  for (const [first, last] of [[0, .18], [.85, 1], [.43, .47]]) {
    const p = validatePatch(presets[2])
    p.duration = 1
    p.model.envelope = p.model.envelope.map((_, i) => {
      const t = (i / 256) ** 2
      return t >= first && t <= last ? .12 : 0
    })
    const [pcm] = render(p, {seconds: 1.8, sampleRate: 16000})
    assert.ok(energy(pcm.subarray(18000)) > .008, 'Empty sustain for ' + [first, last])
    if (first > .3) assert.equal(energy(pcm.subarray(0, 4000)), 0)
  }
})

test('factory voices agree across block sizes, channels and independent instances', () => {
  for (const p of presets) {
    const [a,b] = render(p, {seconds: .5, gate: .25, sampleRate: 44100})
    assert.ok(energy(a) > .00001 && energy(b) > .00001 && a.some((v,i) => v !== b[i]),p.name)
    const e = createEngine(p, 44100)
    assert.equal(e.active(), false)
    e.on(Math.round(p.root), 1, 0)
    const [l,r] = stereo(a.length)
    for (let i = 0; i < l.length;) {
      const until = i < 11025 ? 11025 : l.length
      const end = Math.min(until, i + (i * 401 % 2213 + 1))
      e.process(l.subarray(i,end), r.subarray(i,end))
      if (end === 11025) e.off(Math.round(p.root), 0)
      i = end
    }
    assert.deepEqual([l,r], [a,b])
    e.reset()
    assert.equal(energy(run(e, 2049)), 0)
    e.on(Math.round(p.root))
    assert.deepEqual(run(e, 1025), a.slice(0,1025))
  }
})

test('Hit ignores note-off, Note transposes, and Texture ignores MIDI pitch', () => {
  const signal = (index, key, gate = .27) => render(presets[index], {key, gate, seconds: .6})[0]
  assert.deepEqual(signal(0,60), signal(0,60,.01))
  assert.notDeepEqual(signal(2,60), signal(2,72))
  assert.deepEqual(signal(4,30), signal(4,96))
  assert.equal(energy(signal(2,60).slice(-100)), 0)
  assert.equal(energy(signal(4,60).slice(-100)), 0)
  assert.equal(energy(signal(3,60,0)), 0)
  const [texture] = render(presets[4], {sampleRate: 12000, seconds: 16})
  assert.ok(energy(texture.slice(-12000)) > .0001)
  assert.notDeepEqual(texture.slice(0,12000), texture.slice(-12000))
})

test('overlapping notes release by id, voice stealing and patch changes leave no stuck notes', () => {
  const e = createEngine(presets[2])
  e.on(60, .7, 1)
  e.on(60, .7, 2)
  e.off(60, 1)
  run(e, 14000)
  assert.equal(e.active(), true)
  e.on(60, 0, 2)
  run(e, 14000)
  assert.equal(e.active(), false)
  for (let i = 0; i < 13; i++) e.on(50 + i, .3, i)
  for (let i = 5; i < 13; i++) e.off(50 + i, i)
  run(e, 14000)
  assert.equal(e.active(), false)
  e.on(66)
  e.setPatch(presets[5])
  assert.equal(energy(run(e, 991)), 0)
  e.on(67)
  assert.ok(energy(run(e, 991)) > 0)
})

test('a ninth compact voice takes over smoothly, including after a short host block', () => {
  function play(extra) {
    const engine = createEngine(presets[2])
    for (let j = 0; j < 8; ++j) engine.on(60,.18,j)
    run(engine,1237)
    if (extra) engine.on(65,.12,8)
    return run(engine,128)
  }
  const a = play(false), b = play(true)
  assert.ok(Math.abs(a[0]-b[0]) < 1e-6, 'step '+(a[0]-b[0]))
  assert.ok(a.some((v,i)=>Math.abs(v-b[i])>.002))
})

test('parameters change the signal, width folds to mono and mute reaches zero', () => {
  const dry = createEngine(presets[4]), first = runAfterNote(dry)
  function runAfterNote(e) { e.on(60); return run(e, 8192) }
  for (let i = 0; i < 7; ++i) {
    const engine = createEngine(presets[4])
    engine.set(i, 1)
    assert.notDeepEqual(runAfterNote(engine), first)
  }
  dry.set(5, 0)
  const pair = stereo(800)
  dry.process(...pair)
  assert.deepEqual(...pair)
  dry.set(0, 0)
  assert.equal(energy(run(dry, 1600).slice(-400)), 0)
  dry.set(0, .7)
  dry.set(7, 0)
  dry.reset()
  dry.on(60)
  dry.off(60)
  assert.ok(energy(run(dry, 18000).slice(-1000)) > 0)
})

test('extreme valid models produce bounded finite stereo across the supported rates', () => {
  for (const rate of [8000, 44100, 48000, 192000, 384000]) {
    const p = validatePatch(presets[4])
    p.duration = .04
    p.model.frequency.fill(256)
    p.model.phase.fill(-256)
    p.model.weights.fill(64)
    p.model.envelope.fill(1)
    p.model.correlation = -1
    const e = createEngine(p, rate)
    for (let i = 0; i < 7; i++) e.set(i, 1)
    for (let i = 0; i < 8; i++) e.on(i * 18)
    const pair = stereo(Math.round(rate * .25))
    e.process(...pair)
    for (const channel of pair) assert.ok(channel.every(x => Math.abs(x) <= 1))
  }
})

test('invalid input leaves the active patch usable', () => {
  const p = presets[3], e = createEngine(p)
  const [l,r] = stereo(83)
  for (const invalid of [
    () => createEngine(p, NaN), () => createEngine(p, 7999), () => createEngine(p, 384001),
    () => e.set(1, -1), () => e.set(parameters.length, 1), () => e.set(.5, .6), () => e.set(1, NaN),
    () => e.process(l, l), () => e.process(l, r.slice(1)), () => e.process([], []),
    () => e.on(44, Infinity), () => e.on(45.7), () => e.off(-2), () => e.on(1, 1, 2**31),
    () => render(p, {seconds: 61}), () => render(p, {seconds: 1, gate: 2}),
    () => e.setPatch({...p, root: 129}),
  ]) assert.throws(invalid)
  e.on(60)
  e.process(l,r)
  assert.ok(energy(l) > 0)
})
