// SPDX-License-Identifier: MIT
import {test} from 'node:test'
import assert from 'node:assert/strict'
import * as texel from '../index.mjs'

const rate = 48000
const energy = x => x.reduce((s,v)=>s+v*v,0)/x.length
const rms = x=>Math.sqrt(energy(x))
function noise(n) {
  let state = 452
  return Float32Array.from({length:n},() => {
    state = Math.imul(state,1664525)+1013904223|0
    return state/(2**31)
  })
}
function patch(input,sr=rate,options) {
  const {patch,gain} = texel.extractNoise(input,sr,options)
  assert.deepEqual(texel.readPreset(texel.vstPreset(patch)),patch)
  assert.ok(Number.isFinite(gain) && gain>0)
  const [l,r] = texel.render(patch,{sampleRate:sr})
  return {patch,l:l.map(x=>x*gain),r:r.map(x=>x*gain),gain}
}

test('extracting a high band follows the noisy bursts and leaves the low tone out', () => {
  const x = noise(rate).map((v,i)=>.3*Math.sin(i*240*2*Math.PI/rate)+
    (i>12000&&i<18000||i>33000&&i<41000 ? .1*v : 0))
  const before = x.slice()
  const {patch:p,l,r} = patch([x],rate,{name:'Breath',low:11400,high:20000,bands:16,seed:9})
  assert.deepEqual(x,before)
  assert.equal(p.name,'Breath')
  assert.equal(p.seed,9)
  assert.deepEqual(l,r)
  const {tones,noise:tracks} = texel.readDesign(p)
  assert.equal(tones.length,0)
  assert.equal(tracks.length,16)
  assert.equal(tracks[0].low,11400)
  assert.equal(tracks.at(-1).high,20000)
  // White noise in the selected range carries 8600/24000 of total power.
  const expected = Math.sqrt(8600/24000/3)*.1
  for (const start of [13000,34000]) {
    const actual = rms(l.slice(start,start+4000))
    assert.ok(Math.abs(actual-expected)<expected*.1,JSON.stringify({actual,expected}))
  }
  assert.ok(rms(l.slice(20000,31000))<expected*.001)
})

test('texture analysis measures the two sides and polarity independently', () => {
  const a = noise(16000), b = a.map(v=>-.4*v)
  const {l,r} = patch([a,b],16000,{low:3000,high:7600,window:.016})
  assert.ok(Math.abs(rms(l)/rms(r)-2.5)<.05)
  assert.ok(rms(l.map((v,i)=>v+2.5*r[i]))<.015*rms(l))
})

test('sustained whistles can be kept out of the noise layer', () => {
  const a = noise(rate).map((v,i)=>.2*Math.cos(i*2*Math.PI*15410/rate)+v*.01)
  const apply = guard=>patch([a],rate,{low:12000,high:18000,guard,window:.01})
  const open = apply(0), protectedBand = apply(1)
  assert.ok(rms(open.l)>.1)
  assert.ok(rms(protectedBand.l)<.27*rms(open.l))
})

test('a short take and invalid noise controls have bounded outcomes', () => {
  const x = noise(320)
  const y = patch([x],8000)
  assert.ok(y.l.length === x.length && y.l.every(Number.isFinite))
  for (const options of [{low:0},{seed:0},{high:4200},{bands:25},{guard:2},
    {low:3700,high:3750,bands:12},{window:100},{width:1}]) {
    assert.throws(()=>texel.extractNoise([x],8000,options))
  }
  assert.throws(()=>texel.extractNoise([new Float32Array(320)],8000),/audible/)
})
