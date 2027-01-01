// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict'
import test from 'node:test'
import {compactPatch, encodeWav, fit, presets, readPreset, readWav, render, validatePatch, vstPreset} from '../index.mjs'
import {aviary, flyby, rain} from '../quality/weather.mjs'
import {measure} from '../quality/measure.mjs'

const rate = 8000
const detailed = {quality: 'detailed'}
const source = new Float32Array(rate * 30)
for (let i = 0; i < source.length; ++i) {
  const t = i/rate
  if (t < 2 || t > 28) source[i] = Math.sin(2 * Math.PI * (t < 2 ? 220 : 330) * t)
}
function power(channel, start, seconds) {
  const window = channel.subarray(rate * start, rate * (start + seconds))
  return window.reduce((s,v) => s + v*v, 0) / window.length
}

test('a 30 second detail preserves the last event, the rest, and the compact playing time', () => {
  const patch = fit([source],rate,{...detailed,mode:'hit'})
  const restored = readPreset(vstPreset(patch))
  assert.deepEqual(restored,patch)
  assert.equal(restored.duration,30)
  const [audio] = render(restored,{sampleRate:rate})
  assert.ok(power(audio,0,1) > .004)
  assert.equal(power(audio,3,24),0)
  assert.ok(power(audio,29,1) > .004)
  const compact = compactPatch(restored)
  assert.equal(compact.duration,8)
  assert.ok(Math.abs(compact.duration * 2 ** (4 * compact.time - 2) - 30) < .0001)
  assert.equal(readPreset(vstPreset(compact)).version,1)
  assert.throws(() => compactPatch({...patch,time:1}),/32 seconds/)
  const stretched = render({...restored,time:1},{sampleRate:rate,seconds:120})
  assert.ok(power(stretched[0],118,1) > .004)
  assert.equal(encodeWav(stretched,rate).length,44 + 4*rate*120)
  assert.throws(() => validatePatch({...patch,duration:30.0001}))
  assert.throws(() => render(patch,{seconds:151}))
  assert.throws(() => render(patch,{seconds:120,sampleRate:384000}))
})

test('a longer WAV selection is explicit and bounded', () => {
  const wave = encodeWav([source, source], rate)
  assert.equal(readWav(wave).channels[0].length,rate*8)
  assert.equal(readWav(wave,detailed).channels[0].length,rate*30)
  assert.equal(readWav(wave,{...detailed,start:12,seconds:12}).channels[0].length,rate*12)
  assert.throws(() => readWav(wave,{quality:'foo'}))
  assert.throws(() => readWav(wave,{...detailed,seconds:31}))
  assert.throws(() => fit([source],rate))
  assert.throws(() => fit([new Float32Array(source.length+1)],rate,detailed),/30 seconds/)
})

test('separate streams of drops retain their stereo timing with fresh noise', () => {
  const rate = 24000
  const input = rain(rate)
  const p = readPreset(vstPreset(fit(input,rate,detailed)))
  function contour(data) {
    const length = Math.round(rate*.005)
    const result = []
    let total = 0, side = 0
    for (let i = 0; i < data[0].length; i += length) {
      let l = 0, r = 0, cross = 0
      for (let j = i; j < i+length; ++j) {
        l += data[0][j]**2
        r += data[1][j]**2
        cross += data[0][j]*data[1][j]
      }
      total += l+r
      side += l+r-2*cross
      result.push(Math.sqrt(l),Math.sqrt(r))
    }
    return {level:result.map(v => v/Math.sqrt(total)),side:side/total}
  }
  const target = contour(input)
  for (const seed of [1,47,311]) {
    const out = render({...p,mode:'hit',seed},{sampleRate:rate})
    const {level,side} = contour(out)
    const error = Math.sqrt(level.reduce((s,v,i) => s+(v-target.level[i])**2,0))
    assert.ok(error < .159 && Math.abs(side-target.side) < .05,
      JSON.stringify({seed,error,side,expected:target.side}))
  }
})

test('a low wash under moving ice retains its stereo motion on a fresh noise draw', () => {
  const sampleRate = 16000
  const source = presets.find(p=>p.name === 'Frozen lake')
  const input = render({...source,mode:'hit'},{sampleRate})
  const fitted = fit(input,sampleRate,{...detailed,mode:'hit',root:60})
  const patch = readPreset(vstPreset(fitted))
  for (const seed of [7831,187311]) {
    const output = render({...patch,seed},{sampleRate})
    const score = measure(input,output,sampleRate,2)
    assert.ok(score.spectrum < .23 && score.level5 < .115 && score.image < .073,
      JSON.stringify(score))
  }
})

test('surf retains the rise and fall of the breakers with independent spray', () => {
  const sampleRate = 48000
  const source = presets.find(p=>p.name === 'Headland')
  const input = render({...source,mode:'hit'},{sampleRate})
  const fitted = fit(input,sampleRate,{...detailed,mode:'hit',root:60})
  const patch = readPreset(vstPreset(fitted))
  for (const seed of [70181,3985291]) {
    const output = render({...patch,seed},{sampleRate})
    const score = measure(input,output,sampleRate,2)
    assert.ok(score.spectrum < .48 && score.level5 < .145 && score.image < .09,
      JSON.stringify(score))
  }
})

test('a passing machine keeps its pulses while pitch and pan change', () => {
  const rate = 32000, input = flyby(rate)
  const p = fit(input,rate,detailed)
  const patch = readPreset(vstPreset({...p,mode:'hit'}))
  const out = render(patch,{sampleRate:rate})
  const score = measure(input,out,rate,2)
  assert.ok(score.spectrum < .31 && score.level5 < .095,JSON.stringify(score))
})

test('overlapping high whistles keep their independent changes of pitch', () => {
  const rate = 24000, input = aviary(rate,5)
  const p = fit(input,rate,{...detailed,mode:'hit'})
  const patch = readPreset(vstPreset(p))
  const score = measure(input,render(patch,{sampleRate:rate}),rate,2)
  assert.ok(score.spectrum < .265 && score.level5 < .065,JSON.stringify(score))
})
