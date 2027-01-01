// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict'
import test from 'node:test'
import {crc32} from 'node:zlib'
import {compactPatch, decodePatch, extendPatch, encodePatch, presets, readPreset, validatePatch, vstPreset} from '../index.mjs'
import {packDetail} from '../src/detail.mjs'
import {extendedBytes} from '../src/patch.mjs'

const old = presets[2], extended = extendPatch(old)
const curve = values => values.map((value, i) => [i / (values.length - 1), ...value])
const envelope = curve([[0], [.132], [.075], [0]])
const tone = curve([[220, .71, .45, .125, .25], [223, .61, .33, .875, -.25]])
const band = curve([[.11, .13, -1], [.33, .14, .35], [.1, .09, 1]])
const make = () => ({...extended, detail: packDetail(envelope, [tone], [band])})

test('detailed patches round-trip across JSON and VST3 with an exact compact projection', () => {
  const p = make()
  const b = encodePatch(p)
  assert.equal(Buffer.from(b.subarray(0, 4)).toString(), 'TXL2')
  assert.equal(new DataView(b.buffer).getUint32(4, true), b.length)
  assert.deepEqual(decodePatch(b), p)
  assert.deepEqual(readPreset(vstPreset(p)), p)
  assert.deepEqual(validatePatch(JSON.parse(JSON.stringify(p))), p)
  assert.deepEqual(compactPatch(p), old)
  assert.deepEqual(compactPatch(old), old)
  assert.deepEqual(encodePatch(compactPatch(p)), encodePatch(old))
  assert.notEqual(compactPatch(p).model.weights, old.model.weights)
})

test('detail has strict bounds, complete time spans, and canonical bytes', () => {
  const p = make()
  for (const detail of [undefined, '', 'AAAA', 4, p.detail + 'AA', '!' + p.detail.slice(1),
    p.detail.slice(4), p.detail + '====', 'a'.repeat(300000)]) {
    assert.throws(() => validatePatch({...p, detail}), /Invalid Texel/)
  }
  assert.throws(() => validatePatch({...p, version: 1}), /Invalid Texel/)
  assert.throws(() => validatePatch({...old, version: 2}), /Invalid Texel/)
  const bytes = Buffer.from(encodePatch(p))
  const start = extendedBytes - 4 + 2
  for (const [offset, value] of [[start-2,193],[start,0],[start,8193],[start+2,2],[start+8,0],
    [start+14,1],[start+20,65534],[start+26,1],[start+26,1025],[start+28,1]]) {
    const bad = Buffer.from(bytes)
    bad.writeUInt16LE(value, offset)
    bad.writeUInt32LE(crc32(bad.subarray(0,-4)), bad.length-4)
    assert.throws(() => decodePatch(bad), /Invalid Texel/)
  }
  for (const size of [12480, bytes.length - 1, bytes.length + 1]) {
    const bad = Buffer.alloc(size)
    bytes.copy(bad)
    bad.writeUInt32LE(size, 4)
    bad.writeUInt32LE(crc32(bad.subarray(0,-4)), size-4)
    assert.throws(() => decodePatch(bad), /Invalid Texel/)
  }
})

import {createEngine, render} from '../index.mjs'
const energy = x => x.reduce((sum, v) => sum + v*v, 0) / x.length

function instrument(angle, noise = false) {
  const e = curve([[.12], [.12]])
  const tone = curve([[440, .7, .7, 0, angle], [440, .7, .7, 0, angle]])
  const bands = []
  if (noise) bands[8] = curve([[.7, .7, angle], [.7, .7, angle]])
  return {...extended, duration: 1, mode: 'hit', root: 69,
    detail: packDetail(e, noise ? [] : [tone], bands)}
}

test('the detailed player preserves opposite polarity in pitched and diffuse layers', () => {
  for (const p of [instrument(.5), instrument(-1, true)]) {
    const [l, r] = render(p)
    assert.ok(energy(l) > .007 && energy(l) < .03, 'bounded audible signal')
    assert.ok(energy(l.map((v, i) => v + r[i])) < 1e-9)
    const [mono] = render({...p, width: 0})
    assert.ok(energy(mono) < 1e-9)
  }
})

test('a detailed tone transposes at fixed time, respects the gate, and survives patch replacement', () => {
  const p = {...instrument(0), mode: 'note'}
  const rate = 48000
  for (const key of [57, 69, 81]) {
    const [l,r] = render(p, {key, gate: .5})
    assert.deepEqual(l, r)
    let cycles = 0
    for (let i = 1; i < rate / 2; ++i) if (l[i] > 0 && l[i-1] <= 0) cycles++
    assert.ok(Math.abs(cycles - 220 * 2 ** ((key - 69)/12)) <= 1)
    assert.equal(energy(l.subarray(-1024)), 0)
  }
  const e = createEngine(old)
  e.on(69)
  e.setPatch(p)
  assert.equal(e.active(), false)
  e.on(69)
  const l = new Float32Array(4096)
  e.process(l, l.slice())
  assert.deepEqual(l, render(p)[0].slice(0, 4096))
  e.setPatch(old)
  e.on(60)
  e.process(l, l.slice())
  assert.deepEqual(l, render(old)[0].slice(0, 4096))
})

test('a contact in the noise layer can end while its resonant body continues', () => {
  const env = curve([[.1],[.1]])
  const air = Array(10)
  air[9] = band
  const burst = [[0,0],[.1,0],[.103,3],[.118,0],[1,0]]
  const p = {...extended, mode:'hit', duration:1, detail:packDetail(env,[tone],air,[],burst)}
  const [full] = render(p)
  const [body] = render({...p,noise:0})
  assert.ok(energy(body.subarray(24000)) > .001)
  assert.ok(full.subarray(6000).every((v,i) => v === body[6000+i]))
  assert.ok(energy(full.subarray(4800,5600).map((v,i) => v-body[4800+i])) > .0001)
})

test('a slow control curve holds a bright tone in phase for eight seconds', () => {
  const duration = 8, hz = 12678.3, rate = 48000
  const t = [[0,hz,.7,.7,0,0],[1,hz,.7,.7,hz*duration,0]]
  const p = {...extended, mode:'hit', duration, motion:0, detail:packDetail([[0,.1],[1,.1]],[t],[])}
  const [l] = render(p,{sampleRate:rate})
  let error = 0, sum = 0
  for (let i = 480; i < l.length-480; ++i) {
    const wanted = Math.SQRT2 * .1 * Math.cos(2*Math.PI*hz*i/rate)
    error += (l[i]-wanted)**2
    sum += wanted*wanted
  }
  assert.ok(error/sum < .0001, 'relative error ' + error/sum)
})

function steadyTone(duration, mode, levels = [[0,.12],[1,.12]]) {
  return {...extended, duration, mode, motion:0, root:45,
    detail:packDetail(levels,[[[0,100,.7,.7,0,0],[1,100,.7,.7,100*duration,0]]],[])}
}

test('one-shots fade across a control boundary and end at the rounded frame', () => {
  for (const n of [1920,1969,2017,4800,4849,48001]) {
    const e = createEngine(steadyTone(n/48000,'hit'))
    const l = new Float32Array(n)
    e.on(45)
    e.process(l,l.slice())
    assert.equal(e.active(),false,'voice active after frame '+n)
    assert.equal(l.at(-1),0)
    for (let i = n-20; i < n; ++i) assert.ok(Math.abs(l[i]-l[i-1]) < .021, 'jump at '+i)
  }
})

test('the ninth key fades the oldest voice without cutting its waveform', () => {
  function play(extra) {
    const e = createEngine(steadyTone(1,'note'))
    for (let j = 0; j < 8; ++j) e.on(45,.3,j)
    e.process(new Float32Array(960),new Float32Array(960))
    if (extra) e.on(50,.1,8)
    const out = new Float32Array(128)
    e.process(out,out.slice())
    return out
  }
  const a = play(false), b = play(true)
  assert.ok(Math.abs(a[0]-b[0]) < 1e-5, 'discontinuity '+(a[0]-b[0]))
  assert.ok(Math.abs(a[127]-b[127]) > .002)
})

test('Note sustains in the audible part of the detail envelope', () => {
  const p = steadyTone(1,'note',[[0,0],[.79,0],[.83,.1],[1,.1]])
  const [x] = render(p,{seconds:3})
  assert.equal(energy(x.subarray(0,36000)),0)
  for (let i = 48000; i < x.length; i += 4800) {
    assert.ok(energy(x.subarray(i,i+4800)) > .005, 'unexpected rest at frame '+i)
  }
})

test('a long gesture can use spare space without growing the maximum state', () => {
  const dense = Array.from({length:1024}, (_,i) => [i/1023,440,.6,.4,i*.1,0])
  const p = {...make(), duration:30, detail:packDetail(envelope,[dense],[])}
  assert.deepEqual(decodePatch(encodePatch(p)),p)
  assert.ok(render(p,{seconds:.1})[0].some(x => x !== 0))
  assert.throws(() => packDetail(envelope,[dense.concat(dense[0])],[]),/Invalid Texel/)
  assert.throws(() => packDetail(envelope,Array(48).fill(dense),[]),/Invalid Texel/)
})

test('a long stereo contour borrows space from the oscillator curves', () => {
  const levels = n => Array.from({length:n}, (_,i) => [i/(n-1),.1,.07])
  const detail = packDetail(levels(8192),[tone],[])
  const p = {...make(), duration:30, detail}
  assert.deepEqual(readPreset(vstPreset(p)),p)
  assert.throws(() => packDetail(levels(8193),[tone],[]),/Invalid Texel/)
  const dense = Array.from({length:260}, (_,i) => [i/259,220,.6,.5,.5,0])
  assert.throws(() => packDetail(levels(8192),Array(48).fill(dense),[]),/Invalid Texel/)
})

test('stereo attacks move across the field before width and sustain processing', () => {
  const levels = [[0,.1,0],[.1,.1,0],[.15,0,0],[.32,0,0],[.35,0,.14],[1,0,.14]]
  const p = {...instrument(0), mode:'note', detail:packDetail(levels, [tone], [])}
  const [l,r] = render(p,{seconds:2})
  assert.equal(energy(r.subarray(0,7200)),0)
  assert.ok(energy(l.subarray(0,4800)) > .002)
  assert.equal(energy(l.subarray(20000)),0)
  assert.ok(energy(r.subarray(68000)) > .002)
  const [mid,other] = render({...p,width:0},{seconds:2})
  assert.deepEqual(mid,other)
  assert.ok(energy(mid.subarray(68000)) > .0005)
})

test('a brief phase change in a low mode leaves the following sustain in phase', () => {
  // At the edge of a transient a narrow bass band can turn through
  // much more than a third of its nominal rate for a few milliseconds.
  const hz = 37, shift = .375, rate = 48000
  const t = [0, .1, .111, 1].map(x => [x,hz,.6,.6,Math.round(x*65535)*hz/65535 + (x>.1 ? shift:0),0])
  const p = {...extended,mode:'hit',duration:1,motion:0,detail:packDetail([[0,.1],[1,.1]],[t],[])}
  const [x] = render(p,{sampleRate:rate})
  let error = 0, sum = 0
  for (let i = rate/4; i < rate-480; ++i) {
    const target = Math.SQRT2 * .1 * Math.cos(2*Math.PI*(hz*i/rate+shift))
    error += (x[i]-target)**2
    sum += target*target
  }
  assert.ok(error/sum < .0001, 'relative error ' + error/sum)
})

test('a moving quiet channel does not detune the loud channel on other keys', () => {
  // The two encodings describe the same pair, with channels exchanged.
  // Use the dominant channel for pitch and preserve the relative phase.
  const patch = mirror => {
    const partial = [0,1].map(t => mirror
      ? [t,440,.72,.025,440*t,.25*t]
      : [t,440.25,.025,.72,440.25*t,-.25*t])
    return {...extended,root:69,duration:1,mode:'hit',motion:0,
      detail:packDetail([[0,.1],[1,.1]],[partial],[])}
  }
  for (const key of [57,69,81]) {
    const [l,r] = render(patch(false),{key})
    const [a,b] = render(patch(true),{key})
    assert.ok(energy(r.map((v,i) => v-a[i])) < 1e-8)
    assert.ok(energy(l.map((v,i) => v-b[i])) < 1e-8)
  }
})

test('a harmonic needs a carrier and two endpoints even with a valid checksum', () => {
  const full = Array.from({length:1024},(_,i)=>[i/1023,0,.3,.21,.25,.125])
  const detail = packDetail(envelope,[tone,full],[],[],[],[0,63])
  const bytes = Buffer.from(encodePatch({...extended,detail}))
  assert.equal(decodePatch(bytes).detail,detail)
  const base = extendedBytes+6*envelope.length
  const overtone = base+2+11*tone.length
  assert.equal(bytes.readUInt16LE(overtone),0xffff)
  for (const [offset,header] of [[base,2049],[overtone,2048],[overtone,1025],[overtone,3070],
    [overtone+2,1],[overtone+2,255]]) {
    const bad = Buffer.from(bytes)
    bad.writeUInt16LE(header,offset)
    bad.writeUInt32LE(crc32(bad.subarray(0,-4)),bad.length-4)
    assert.throws(() => decodePatch(bad), /Invalid Texel/)
  }
  assert.throws(() => packDetail(envelope,[[],full],[],[],[],[0,63]))
})
