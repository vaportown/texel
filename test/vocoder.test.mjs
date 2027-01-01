// SPDX-License-Identifier: MIT
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fitVocoder, freezeVocoder, readDesign, readPreset, render, vocode, vstPreset, presets} from '../index.mjs'

const rate = 24000, turn = 2*Math.PI
const tone = (hz,t) => Math.cos(turn*hz*t)
const audio = (fn,n=rate) => Float32Array.from({length:n},(_,i)=>fn(i/rate))
const rms = x => Math.sqrt(x.reduce((s,v)=>s+v*v,0)/x.length)
const snr = (x,y) => 20*Math.log10(rms(x)/rms(x.map((v,i)=>v-y[i])))
function level(x,hz,at=0,n=x.length) {
  at = Math.round(at)
  n = Math.round(n)
  let a = 0, b = 0
  for (let i = at; i < at+n; ++i) {
    const angle = i*hz*turn/rate
    a += x[i]*Math.cos(angle)
    b += x[i]*Math.sin(angle)
  }
  return 2*Math.hypot(a,b)/n
}

test('a vocoder patch holds editable band envelopes and plays as a texture', () => {
  const x = audio(t=>.3*tone(220,t)+.17*tone(1100,t))
  const copy = x.slice()
  const p = fitVocoder([x],rate,{name:'Copper air',seed:8})
  assert.equal(p.mode,'texture')
  assert.equal(p.name,'Copper air')
  assert.deepEqual(readPreset(vstPreset(p)),p)
  const {tones,noise} = readDesign(p)
  assert.equal(tones.length,0)
  assert.equal(noise.filter(b=>b.points.length).length,24)
  assert.deepEqual(x,copy)
  const [left,right] = render(p,{sampleRate:rate})
  assert.ok(rms(left)>.01)
  assert.ok(left.every((x,i)=>x === right[i]))
  const opposite = fitVocoder([x,x.map(v=>-v)],rate)
  const [a,b] = render(opposite,{sampleRate:rate})
  assert.ok(a.every((v,i)=>v === -b[i]))
})

test('cross-synthesis transfers changes in tone and keeps the carrier frequencies', () => {
  const a = audio(t=>.2*(tone(220,t)+tone(2000,t)))
  const b = audio(t=>t<.5 ? .31*tone(223,t)+.06*tone(2043,t) : .06*tone(223,t)+.31*tone(2043,t))
  const p = fitVocoder([b],rate)
  const [out] = vocode([a],rate,p,{dynamics:0})
  const first = f => level(out,f,.05*rate,.4*rate)
  const second = f => level(out,f,.55*rate,.4*rate)
  assert.ok(first(220)>first(2000)*2.8 && second(2000)>second(220)*2.8)
  assert.ok(first(223)<first(220)*.2 && second(2043)<second(2000)*.04)
  assert.deepEqual(vocode([a],rate,p,{tone:0,dynamics:0,stereo:0}),[a,a])
})

test('an unchanged sound stays level through the overlap, including both boundaries', () => {
  let state = 41
  const random = () => ((state = Math.imul(state,1664525)+1013904223|0)/2147483648)*.21
  for (const sampleRate of [8000,11025,44100,48000,96000,192000]) {
    const x = [audio(random,Math.ceil(.29*sampleRate)),audio(random,Math.ceil(.29*sampleRate))]
    const p = fitVocoder(x,sampleRate)
    const out = vocode(x,sampleRate,readPreset(vstPreset(p)))
    for (const i of [0,1]) {
      assert.equal(out[i].length,x[i].length)
      const db = snr(x[i],out[i])
      assert.ok(db>28,JSON.stringify({sampleRate,db}))
    }
  }
})

test('pan, width, and level can move independently, and a pause stays silent', () => {
  const x = audio(t=>t>.4&&t<.6 ? 0 : .12*tone(330,t))
  const pair = [audio(t=>(t<.5?.071:.25)*tone(330,t)),audio(t=>(t<.5?.032:.44)*tone(330,t))]
  const p = fitVocoder(pair,rate)
  const [l,r] = vocode([x,x],rate,p,{tone:0,stereo:1,dynamics:1})
  for (const y of [l,r]) assert.equal(rms(y.slice(.4*rate+1,.6*rate)),0)
  const early = y=>rms(y.slice(.1*rate,.3*rate)), late = y=>rms(y.slice(.7*rate,.9*rate))
  assert.ok(early(l)>early(r)*1.4 && late(r)>late(l)*1.3)
  assert.ok(late(r)>early(r)*3)
  const [mid,other] = vocode([x],rate,p,{tone:0,stereo:0,dynamics:1})
  assert.ok(mid.every((v,i)=>v === other[i]))
  assert.ok(late(mid)>early(mid)*2.5)
})

test('a silent carrier, wrong patch family, and invalid amounts stay safe', () => {
  const z = new Float32Array(rate)
  const x = audio(t=>.31*tone(234,t))
  const p = fitVocoder([x],rate)
  assert.deepEqual(vocode([z],rate,p),[z,z])
  assert.throws(()=>fitVocoder([z],rate),/audible/)
  assert.throws(()=>fitVocoder([x,z.slice(1)],rate))
  assert.throws(()=>fitVocoder([x],7999))
  assert.throws(()=>fitVocoder([x],rate,{seed:0}))
  assert.throws(()=>vocode([x],rate,presets[6]))
  assert.throws(()=>vocode([x],rate,presets[0]))
  assert.throws(()=>vocode([x],rate,p,{width:1}))
  assert.throws(()=>vocode([x],rate,p,{tone:NaN}))
  assert.throws(()=>vocode([x],rate,p,{range:40}))
  assert.throws(()=>vocode([x],rate,p,{dynamics:-1}))
  assert.throws(()=>vocode([x.map(()=>Infinity)],rate,p))
})

test('a zero crossing between two partials is not a silent region', () => {
  // Both dry channels cross zero together once every 10 ms. A change
  // to one partial removes that cancellation. Muting one sample here
  // would add a train of wideband clicks.
  const x = audio(t=>.15*(tone(200,t)-tone(1700,t)))
  const guide = audio(t=>.20*tone(200,t)-.02*tone(1700,t))
  for (let i = 0; i < x.length; i += 240) x[i] = 0
  const p = fitVocoder([guide],rate)
  const [left] = vocode([x],rate,p)
  const mid = rate/2
  assert.ok(left[mid] > .09)
  assert.ok(Math.abs(left[mid]-.5*(left[mid-1]+left[mid+1])) < .01)
})

test('freeze the vocoder on a mix, then change the balance without moving the filters', () => {
  const a = audio(t=>.15*(.8+.2*tone(3,t))*tone(174,t))
  const b = audio(t=>.14*(.6+.4*tone(5,t))*tone(2410,t))
  const guide = audio(t=>.1*tone(220,t)+.3*tone(2520,t))
  const x = a.map((v,i)=>v+b[i])
  const p = fitVocoder([guide],rate)
  const frozen = freezeVocoder([x],rate,p)
  const [y] = vocode([x],rate,p)
  assert.deepEqual(frozen.output,[y,y])
  assert.deepEqual(frozen.apply([x]),[y,y])
  const [solo] = frozen.apply([b])
  const [edit] = frozen.apply([x.map((v,i)=>v-.5*b[i])])
  assert.ok(snr(edit,y.map((v,i)=>v-.5*solo[i]))>116)
  assert.throws(()=>frozen.apply([x.slice(1)]))
  const mute = a.map(()=>0)
  assert.deepEqual(frozen.apply([mute]),[mute,mute])
  x.fill(0)
  frozen.output[0].fill(0)
  assert.deepEqual(frozen.apply([b])[0],solo)
})

test('independent stems add back to the full mix across a sharp edit and a shared gap', () => {
  const a = audio(t=>t<.47 ? .5*tone(480,t) : 0)
  const b = audio(t=>t<.74 || t>.76 ? .2*tone(222,t) : 0)
  const x = a.map((v,i)=>v+b[i])
  const p = fitVocoder([a.map((v,i)=>.1*v+2*b[i])],rate)
  const frozen = freezeVocoder([x],rate,p)
  const [y] = frozen.output
  x.fill(0)
  const [first] = frozen.applyStem([a])
  const [second] = frozen.applyStem([b])
  assert.ok(snr(y,first.map((v,i)=>v+second[i])) > 118)
  assert.ok(second.subarray(.74*rate+1,.76*rate).every(v=>v === 0))
  // A replacement take has its own rests. A stem shares the mix gate.
  assert.ok(frozen.apply([a])[0].subarray(.47*rate).every(v=>v === 0))
  assert.throws(()=>frozen.applyStem([a.slice(1)]))
  const bypass = freezeVocoder([a],rate,p,{range:0})
  assert.deepEqual(bypass.applyStem([b]),[b,b])
})

test('double precision keeps nearly cancelling stems together through a chain of edits', () => {
  const wave = f => Float64Array.from({length:3600},(_,i)=>f(i/rate))
  const left = wave(t=>.4*tone(821,t)), right = wave(t=>.4*tone(832,t))
  let a = [left,right], b = [left,right].map((v,ch)=>v.map((x,i)=>
    .004*tone(ch ? 148 : 157,i/rate) - .999*x))
  let mix = a.map((x,ch)=>x.map((v,i)=>v+b[ch][i]))
  const ref = wave(t=>.2*tone(816,t) + .08*tone(148,t))
  for (const focus of ['treble','full','mid','bass','treble','full','attack','full','attack']) {
    const p = fitVocoder([ref],rate,{focus})
    const filter = freezeVocoder(mix,rate,p,{range:5})
    assert.ok(filter.output.every(v=>v instanceof Float64Array))
    assert.throws(()=>filter.applyStem([left,Float32Array.from(right)]))
    assert.throws(()=>filter.apply([ref.subarray(1)]))
    mix = filter.output
    a = filter.applyStem(a)
    b = filter.applyStem(b)
  }
  for (const [ch,x] of mix.entries()) {
    const db = snr(x,a[ch].map((v,i)=>v+b[ch][i]))
    assert.ok(db > 183,'residual SNR '+db)
  }
  const p = fitVocoder([ref],rate)
  assert.deepEqual(vocode([left],rate,p,{range:0}),[left,left])
  assert.throws(()=>vocode([new Int32Array(left.length)],rate,p))
})

test('bass focus balances two fundamentals inside the same broad band', () => {
  const x = audio(t=>.18*tone(68,t)+.18*tone(88,t),2*rate)
  const guide = audio(t=>.24*tone(68,t)+.05*tone(88,t),2*rate)
  function ratio(focus) {
    const p = readPreset(vstPreset(fitVocoder([guide],rate,{focus})))
    const [y] = vocode([x],rate,p,{dynamics:0,stereo:0})
    return level(y,68,.5*rate,rate)/level(y,88,.5*rate,rate)
  }
  const bass = ratio('bass'), full = ratio('full')
  assert.ok(bass > 2.7 && bass > full*1.5,JSON.stringify({bass,full}))
  assert.throws(()=>fitVocoder([x],rate,{focus:'other'}))
})

test('attack focus resolves fast clicks inside a sustained wash', () => {
  const carrier = audio(t=>.05*tone(4030,t)+.04*tone(7950,t))
  const guide = carrier.map((v,i)=>v*(.5+.5*tone(92,i/rate))**1.9)
  const blocks = x => Float32Array.from({length:1000},(_,i)=>rms(x.subarray(i*24,i*24+24)))
  function error(focus) {
    const patch = readPreset(vstPreset(fitVocoder([guide],rate,{focus})))
    const [out] = vocode([carrier],rate,patch,{dynamics:1,range:18})
    const scale = rms(guide)/rms(out)
    const a = blocks(guide), b = blocks(out)
    return rms(a.map((v,i)=>v-scale*b[i]))/rms(a)
  }
  const fast = error('attack')
  assert.ok(fast < .18 && fast < .3*error('treble'), '1 ms level error '+fast)
})

test('focused vocoder layouts span the usable band at low and high sample rates', () => {
  for (const sr of [8000,44100,192000]) for (const focus of ['bass','mid','treble','attack']) {
    const a = Float32Array.from({length:sr*.06},(_,i)=>.2*tone(850,i/sr))
    const patch = fitVocoder([a],sr,{focus})
    const {noise} = readDesign(patch)
    assert.equal(noise[0].low,16)
    assert.equal(noise.at(-1).high,Math.min(sr/2,20000))
    assert.equal(noise.length,24)
    assert.ok(noise.every((band,i)=>!i || band.low === noise[i-1].high))
    assert.ok(snr(a,vocode([a],sr,patch)[0])>23)
  }
})
