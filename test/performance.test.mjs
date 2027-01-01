// SPDX-License-Identifier: MIT
import test from 'node:test'
import assert from 'node:assert/strict'
import {crc32} from 'node:zlib'
import * as texel from '../index.mjs'

const {presets, extendPatch, compactPatch, parameters, encodePatch, decodePatch, readPreset,
  vstPreset, validatePatch, createEngine, render} = texel
const names = ['level','tune','color','motion','time','width','noise','mode',
  'attack','decay','sustain','release','cutoff','resonance','drive',
  'rate','vibrato','tremolo','autopan','sweep','glide','neural',
  'chorus','delay','feedback','echo','size','damping','space',
  'sensitivity','touch','keyTime','keyPan','loop','taper','drift']

test('automation addresses keep the original eight slots and cover the extended bank', () => {
  assert.deepEqual(parameters, names)
  assert.ok(Object.isFrozen(parameters))
  const e = createEngine(presets[0])
  for (let i = 0; i < names.length; ++i) {
    e.set(i,0)
    e.set(i,1)
    assert.throws(() => e.set(i,NaN))
  }
  assert.throws(() => e.set(names.length,.5))
})

test('an extended compact model is a lossless round trip through neutral controls', () => {
  for (const original of presets.slice(0,6)) {
    const p = extendPatch(original)
    assert.equal(p.version,2)
    assert.equal(p.detail,null)
    assert.deepEqual(extendPatch(p),p)
    assert.deepEqual(compactPatch(p),original)
    assert.equal(encodePatch(p).length,12480 + 28*4)
    assert.deepEqual(decodePatch(encodePatch(p)),p)
    assert.deepEqual(readPreset(vstPreset(p)),p)
    assert.deepEqual(render(p,{seconds:.75}),render(original,{seconds:.75}))
  }
})

test('every new parameter survives editing and serialization, including both limits', () => {
  const original = presets[0]
  for (const value of [0,.123,1]) {
    const controls = Object.fromEntries(names.slice(8).map(k => [k,value]))
    controls.loop = Math.round(value)
    const p = extendPatch(original, controls)
    const loaded = readPreset(vstPreset(p))
    assert.deepEqual(validatePatch(JSON.parse(JSON.stringify(loaded))),p)
    for (const name of names.slice(8)) assert.equal(loaded[name],Math.fround(controls[name]))
    assert.deepEqual(compactPatch(loaded),original)
  }
  assert.throws(() => extendPatch(original,{name:'hi'}))
  assert.throws(() => extendPatch(original,{feedback:1.05}))
  assert.throws(() => extendPatch(original,{loop:.5}))
  assert.throws(() => extendPatch(original,{mode:'key'}))
  assert.throws(() => extendPatch(original,{model:null}))
  assert.throws(() => extendPatch(original,null))
  assert.throws(() => extendPatch(original,[]))
  assert.throws(() => validatePatch({...extendPatch(original),duration:9}))
})

test('corrupt automation and truncated extended states fail even with a fresh checksum', () => {
  const bytes = Buffer.from(encodePatch(extendPatch(presets[1])))
  function reject(b) {
    b.writeUInt32LE(b.length,4)
    b.writeUInt32LE(crc32(b.subarray(0,-4)),b.length-4)
    assert.throws(() => decodePatch(b),/Invalid Texel/)
  }
  for (let i = 12480; i < bytes.length; ++i) reject(Buffer.from(bytes.subarray(0,i)))
  for (let i = 12476; i < bytes.length-4; i += 4) {
    for (const v of [NaN, Infinity, -.1, 1.01]) {
      const b = Buffer.from(bytes)
      b.writeFloatLE(v,i)
      reject(b)
    }
  }
})

import {packDetail} from '../src/detail.mjs'

function steady(options = {}) {
  const duration = 1
  const t = [[0,440,.7,.7,0,0],[1,440,.7,.7,0,0]]
  return {...extendPatch(presets[2]),root:69,mode:'note',duration,motion:0,
    detail:packDetail([[0,.1],[1,.1]],[t],[]), ...options}
}
const rms = (x, start = 0, end = x.length) =>
  Math.sqrt(x.subarray(start,end).reduce((sum,v) => sum + v*v, 0) / (end-start))
const relative = (x,y) => rms(x.map((v,i) => v-y[i])) / rms(y)
function count(x, from, to) {
  let cycles = 0
  for (let i = from; i < to; ++i) if (x[i] < 0 && x[i+1] >= 0) cycles++
  return cycles
}
function play(e,n) {
  const l = new Float32Array(n), r = new Float32Array(n)
  e.process(l,r)
  return l
}

test('attack, decay and sustain follow the same gate over a model and a measured tone', () => {
  for (const p of [steady(),extendPatch(presets[2])]) {
    const [ref] = render(p,{seconds:2})
    const [x] = render({...p,attack:.25,decay:.25,sustain:.3},{seconds:2})
    function gain(t) { return rms(x,t,t+480) / rms(ref,t,t+480) }
    assert.ok(gain(0) < .1)
    assert.ok(gain(3600) > .15 && gain(3600) < .7)
    assert.ok(gain(8600) > .85)
    assert.ok(gain(12500) > .3 && gain(12500) < .85)
    assert.ok(Math.abs(gain(20000)-.3) < .0001)
    assert.ok(Math.abs(gain(40000)-.3) < .0001)
  }
})

test('release runs at the chosen rate, including when a key interrupts a long attack', () => {
  for (const p of [steady(),extendPatch(presets[2])]) {
    for (const rate of [8000,48000,96000]) {
      const e = createEngine({...p,attack:.3,release:.75},rate)
      e.on(69,1,7)
      const first = play(e,rate/10)
      e.off(69,7)
      const tail = play(e,rate*2)
      assert.ok(!e.active())
      assert.ok(rms(tail,rate,rate*1.5) > .00001)
      assert.ok(rms(tail,0,rate/10) < 3*rms(first,rate*.08))
      assert.equal(rms(tail,Math.floor(rate*1.93)),0)
    }
  }
})

test('legato glide begins at the previous held pitch, then arrives at the new key', () => {
  const e = createEngine(steady({glide:.5,release:0}))
  e.on(57,1,1)
  play(e,4800)
  e.on(69,1,2)
  e.off(57,1)
  const x = play(e,48000)
  const start = count(x,480,5280), middle = count(x,9600,14400), end = count(x,36000,40800)
  assert.ok(start > 21 && start < 28 && middle > 28 && middle < 36 && end === 44,
    [start,middle,end].join())
  e.off(69,2)
  play(e,4800)
  e.on(81,1,3)
  assert.equal(count(play(e,4800),0,4799),88)
})

test('vibrato modulates pitch without changing note duration or level', () => {
  const [x] = render(steady({vibrato:1,rate:Math.log2(2/.025)/10}))
  assert.ok(count(x,0,12000) >= 117)
  assert.ok(count(x,12000,24000) <= 104)
  assert.ok(Math.abs(rms(x)-.1) < .001)
})

test('Neural moves between the tracking oscillators and the fitted network', () => {
  const detailed = steady()
  const [direct] = render(detailed)
  const [a] = render({...detailed, neural:1})
  const [b] = render({...detailed, neural:1, detail:packDetail([[0,0],[1,0]],[],[])})
  assert.ok(relative(direct,a) > .5)
  assert.ok(rms(a) > .01)
  assert.ok(relative(a,b) < .001)
  const [blend] = render({...detailed, neural:.5})
  assert.ok(relative(direct,blend) > .1 && relative(a,blend) > .1)
})

test('a resonant low-pass can carve a sustained sound and move across it', () => {
  const cutoff = Math.log2(440/20)/10
  const [a] = render(steady({cutoff:.1}))
  const [b] = render(steady({cutoff}))
  const [c] = render(steady({cutoff,resonance:.8}))
  assert.ok(rms(a) < .002)
  assert.ok(rms(b) > .06 && rms(b) < .08)
  assert.ok(rms(c) > 2*rms(b))
  const [scan] = render(steady({cutoff:.65,sweep:1,rate:Math.log2(1/.025)/10}))
  assert.ok(rms(scan,11200,12800) < .002 && rms(scan,34800,37200) > .08)
})

test('tremolo and auto-pan move independently at the selected modulation rate', () => {
  const rate = Math.log2(1/.025)/10
  const [amp] = render(steady({tremolo:1,rate}))
  const [l,r] = render(steady({autopan:1,rate}))
  assert.ok(rms(amp,11200,12800) < .001 && rms(amp,34800,37200) > .09)
  assert.ok(rms(l,11200,12800) < .01 && rms(l,34800,37200) > .13)
  assert.ok(rms(r,11200,12800) > .13 && rms(r,34800,37200) < .01)
  for (let i = 0; i < l.length; i += 4800) {
    const power = rms(l,i,i+4800)**2 + rms(r,i,i+4800)**2
    assert.ok(Math.abs(power-.02) < .0001)
  }
})

function carrier(hz, options = {}) {
  const tones = [[[0,hz,.8,.8,0,0],[1,hz,.8,.8,hz,0]]]
  return steady({detail:packDetail([[0,.14],[1,.14]],tones,[]), ...options})
}

function magnitude(x, hz, rate) {
  let re = 0, im = 0
  for (let i = 0; i < x.length; ++i) {
    re += x[i]*Math.cos(i*2*Math.PI*hz/rate)
    im += x[i]*Math.sin(i*2*Math.PI*hz/rate)
  }
  return Math.SQRT2*Math.hypot(re,im)/x.length
}

test('drive adds harmonics in band and rejects foldback on bright oscillators', () => {
  const [driven] = render(carrier(440,{drive:1}))
  assert.ok(magnitude(driven,1320,48000) > .05)
  // At these pitches the third harmonic is above Nyquist. Measure
  // everything left after removing the fundamental on a half-second grid.
  for (const sampleRate of [44100,48000,96000]) {
    for (const fraction of [.26,.41]) {
      const hz = 2*Math.floor(fraction*sampleRate/2)
      const [x] = render(carrier(hz/2,{drive:1}),{sampleRate,key:81})
      const z = x.subarray(sampleRate/4,3*sampleRate/4)
      const error = 1 - (magnitude(z,hz,sampleRate)/rms(z))**2
      assert.ok(rms(z) > .25 && error < .00001, [sampleRate,hz,error,rms(z)].join())
    }
  }
})

test('pitch bend can move one voice of a held interval while a global bend moves both', () => {
  const e = createEngine(steady())
  e.on(57,1,1)
  e.on(64,1,2)
  e.bend(12,1)
  play(e,4800)
  const x = play(e,24000)
  assert.ok(magnitude(x,440,48000) > .09 && magnitude(x,330,48000) > .09)
  assert.ok(magnitude(x,220,48000) < .001)
  e.bend(-12)
  play(e,4800)
  const y = play(e,24000)
  assert.ok(magnitude(y,220,48000) > .09 && magnitude(y,165,48000) > .09)
  e.reset()
  e.on(69)
  assert.ok(magnitude(play(e,24000),440,48000) > .09)
})

test('the damper holds released keys, releases only those keys, and clears on load', () => {
  const e = createEngine(steady({release:0}))
  e.pedal(true)
  e.on(57,.7,1)
  e.off(57,1)
  e.on(69,.6,2)
  const chord = play(e,24000)
  assert.ok(magnitude(chord,220,48000) > .06 && magnitude(chord,440,48000) > .05)
  e.pedal(false)
  play(e,4800)
  const solo = play(e,24000)
  assert.ok(magnitude(solo,220,48000) < .001 && magnitude(solo,440,48000) > .05)
  e.pedal(true)
  e.setPatch(steady({release:0}))
  e.on(69)
  play(e,1000)
  e.off(69)
  play(e,4800)
  assert.ok(!e.active())
})

test('aftertouch adds intensity by note, and a wheel gives vibrato without editing the patch', () => {
  const p = steady()
  const e = createEngine(p)
  e.on(69,1,51)
  const dry = play(e,24000)
  e.pressure(1,47)
  assert.ok(Math.abs(rms(play(e,24000))-rms(dry)) < .001)
  e.pressure(1,51)
  assert.ok(rms(play(e,24000)) > 1.1*rms(dry))
  e.pressure(0,51)
  e.wheel(1)
  const moving = play(e,24000)
  assert.ok(magnitude(moving,440,48000) < .075)
  e.reset()
  e.on(69)
  assert.deepEqual(play(e,24000),dry)
})

test('expression validates physical ranges, note identifiers, and toggle types', () => {
  const e = createEngine(steady())
  for (const invalid of [() => e.pedal('yes'),() => e.pedal(0),() => e.bend(49),() => e.bend(-50),
    () => e.bend(NaN),() => e.bend(0,-2),() => e.pressure(-1),() => e.pressure(.5,.9),
    () => e.wheel(-.1),() => e.wheel(Infinity),() => e.pressure(1.2)]) assert.throws(invalid,RangeError)
})
