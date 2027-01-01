// SPDX-License-Identifier: MIT
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  presets, render, encodePatch, decodePatch, validatePatch, encodeWav, readWav,
  classId, vstPreset, readPreset,
} from '../index.mjs'

test('the component state and VST3 container round-trip every field at Float32 precision', () => {
  for (const p of [...presets, {...presets[0], name: 'A'.repeat(31), level: .9832, seed: 0xffffffff}]) {
    const state = encodePatch(p), preset = Buffer.from(vstPreset(p))
    if (p.version === 1) assert.equal(state.length, 12480)
    else assert.ok(state.length > 12480)
    assert.equal(preset.toString('ascii', 0, 4), 'VST3')
    assert.equal(preset.toString('ascii', 8, 40), classId)
    assert.equal(preset.readBigUInt64LE(40), BigInt(48+state.length))
    assert.deepEqual(preset.subarray(48,48+state.length), Buffer.from(state))
    assert.deepEqual(decodePatch(state), validatePatch(p))
    assert.deepEqual(readPreset(preset), validatePatch(p))
    const padded = Buffer.concat([Buffer.alloc(123), preset])
    assert.deepEqual(readPreset(padded.subarray(123)), validatePatch(p))
  }
})

test('untrusted patches only accept bounded, finite and complete data', () => {
  const p = validatePatch(presets[0])
  for (const change of [
    {name: ''}, {name: ' '.repeat(30)}, {name: 'a'.repeat(32)}, {name: '\x00'},
    {version: 2}, {unknown: 0}, {seed: 0}, {root: NaN}, {time: Infinity},
    {mode: 'toString'}, {duration: 8.0001}, {model: null}, {level: -.01},
  ]) assert.throws(() => encodePatch({...p, ...change}), /Invalid Texel/)
  for (const change of [
    {weights: Array(2744)}, {weights: Array(2744).fill(65)}, {frequency: []},
    {envelope: Array(257).fill(1.1)}, {phase: Array(48).fill(NaN)}, {correlation: -2},
  ]) assert.throws(() => validatePatch({...p, model: {...p.model, ...change}}), /Invalid Texel/)
  const copy = validatePatch(p)
  p.model.weights.fill(4)
  assert.deepEqual(copy, presets[0])
})

test('corruption, wrong instruments, duplicate components and out-of-bounds offsets fail closed', () => {
  const state = encodePatch(presets[2])
  for (let i = 0; i < state.length; i += 97) {
    const altered = state.slice()
    altered[i] ^= 1 << (i % 8)
    assert.throws(() => decodePatch(altered))
  }
  for (const bad of [state.subarray(1), new Uint8Array(12481), new Uint32Array(3120), null]) {
    assert.throws(() => decodePatch(bad))
  }
  const preset = Buffer.from(vstPreset(presets[3]))
  const table = Number(preset.readBigUInt64LE(40))
  for (const i of [0,4,8,40,47,49,1000,table,table+4,table+8,table+12,table+19,table+27]) {
    const bad = Buffer.from(preset)
    bad[i] ^= 255
    assert.throws(() => readPreset(bad))
  }
  const two = Buffer.concat([preset, preset.subarray(-20)])
  two.writeUInt32LE(2, table + 4)
  assert.throws(() => readPreset(two))
  two.write('Info', table + 28)
  two.writeBigUInt64LE(0n, table + 40)
  assert.deepEqual(readPreset(two), presets[3])
  for (const end of [0, 48, 80, 1000, table, table+10, preset.length-1]) {
    assert.throws(() => readPreset(preset.subarray(0,end)))
  }
})

test('stereo WAV preserves sample rate, order and exact trim position', () => {
  for (const rate of [8000,44100,48000,96000,192000]) {
    const source = render(presets[4], {sampleRate: rate, seconds: .5})
    const bytes = Buffer.from(encodeWav(source, rate))
    const {channels, duration, sampleRate} = readWav(bytes, {start: .125, seconds: .25})
    assert.equal(sampleRate, rate)
    assert.equal(duration, .5)
    for (const [ch, samples] of channels.entries()) {
      assert.equal(samples.length, rate / 4)
      assert.ok(samples.every((x,i) => Math.abs(x - source[ch][i+Math.round(rate/8)]) < 1/32768))
    }
  }
})

test('PCM24, PCM32 and float32 WAV samples retain their sign', () => {
  for (const [codec, bits] of [[1,24], [1,32], [3,32]]) {
    const width = bits / 8
    const wave = Buffer.alloc(44 + width * 320)
    wave.write('RIFF')
    wave.writeUInt32LE(wave.length - 8, 4)
    wave.write('WAVEfmt ',8)
    wave.writeUInt32LE(16,16)
    wave.writeUInt16LE(codec,20)
    wave.writeUInt16LE(1,22)
    wave.writeUInt32LE(8000,24)
    wave.writeUInt32LE(8000 * width,28)
    wave.writeUInt16LE(width,32)
    wave.writeUInt16LE(bits,34)
    wave.write('data',36)
    wave.writeUInt32LE(wave.length - 44,40)
    for (let i = 0; i < 320; ++i) {
      const sample = i % 2 ? -.75 : .5
      if (codec === 3) wave.writeFloatLE(sample, 44 + i * width)
      else wave.writeIntLE(sample * 2 ** (bits - 1), 44 + i * width, width)
    }
    const {channels} = readWav(wave)
    assert.equal(channels.length, 1)
    assert.ok(channels[0].every((v,i) => v === (i % 2 ? -.75 : .5)))
    if (codec === 3) {
      wave.writeFloatLE(NaN,44)
      assert.throws(() => readWav(wave))
    }
  }
})

test('truncated, mislabeled and excessively long WAV selections are rejected', () => {
  const clip = render(presets[1], {seconds:.05})
  const wave = encodeWav(clip)
  for (let n = 0; n < wave.length; n += 11) assert.throws(() => readWav(wave.subarray(0,n)))
  for (const i of [0,7,8,12,19,20,22,27,28,32,34,36,40,43]) {
    const bad = wave.slice()
    bad[i] = 255
    assert.throws(() => readWav(bad))
  }
  for (const opt of [{start: -.2}, {start: .049}, {seconds: 0}, {seconds: 9}]) {
    assert.throws(() => readWav(wave,opt))
  }
  clip[0][0] = NaN
  assert.throws(() => encodeWav(clip))
})
