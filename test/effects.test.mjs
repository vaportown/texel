// SPDX-License-Identifier: MIT
import test from 'node:test'
import assert from 'node:assert/strict'
import {createEngine, extendPatch, presets, render} from '../index.mjs'
import {packDetail} from '../src/detail.mjs'

const rms = x => Math.sqrt(x.reduce((s,v) => s+v*v,0)/x.length)
function correlation(x,y) {
  return x.reduce((s,v,i) => s+v*y[i],0) / (x.length*rms(x)*rms(y))
}
function stroke(options = {}) {
  const envelope = [[0,.18,0],[.025,.18,0],[.09,0,0],[1,0,0]]
  const air = [[[0,.5,.5,1],[1,.5,.5,1]]]
  return {...extendPatch(presets[2]),duration:.05,mode:'hit',motion:0,
    detail:packDetail(envelope,[],air,[[120,15000]]), ...options}
}
function block(e,n) {
  const l = new Float32Array(n), r = l.slice()
  e.process(l,r)
  return [l,r]
}

test('cross delay preserves timing across sample rates and alternates channels', () => {
  for (const sampleRate of [8000,44100,48000,96000,384000]) {
    const [l,r] = render(stroke({echo:1,feedback:.75}),{sampleRate,seconds:.5})
    const t = Math.round(.12*sampleRate)
    const at = (x,k) => rms(x.subarray(k*t,k*t+sampleRate*.01))
    assert.ok(rms(r.subarray(0,t-1)) === 0 && rms(l.subarray(0,2*t-1)) === 0)
    assert.ok(at(r,1) > .01 && at(l,2) > .003 && at(r,3) > .001)
    assert.ok(at(l,2) < at(r,1) && at(r,3) < at(l,2))
    assert.ok(at(l,1) === 0 && at(r,2) === 0)
    const dry = render(stroke(),{sampleRate})[0]
    assert.ok(correlation(dry,r.subarray(t,t+dry.length)) > .995)
  }
})

test('a long echo keeps a silent gap active and stops after the last return', () => {
  const e = createEngine(stroke({delay:1,feedback:0,echo:1}))
  e.on(60)
  const [l,r] = block(e,42000)
  assert.ok(l.every(x => !x) && r.every(x => !x))
  assert.ok(e.active())
  assert.ok(rms(block(e,6000)[1]) > .005)
  block(e,10000)
  assert.ok(!e.active())
})

test('stereo chorus opens a mono sound and modulates its delay over time', () => {
  const hz = 300
  const base = stroke({duration:1,mode:'texture',
    detail:packDetail([[0,.1],[1,.1]],[[[0,hz,.5,.5,0,0],[1,hz,.5,.5,hz,0]]],[])})
  const [dry] = render(base)
  const [l,r] = render({...base,chorus:1},{seconds:3})
  assert.deepEqual(l.subarray(0,180),r.subarray(0,180))
  assert.ok(correlation(l,r) < .9)
  assert.ok(correlation(l.subarray(0,48000),dry) < .97)
  const changes = Array.from({length:12},(_,i)=>rms(l.subarray(12000*i,12000*(i+1))))
  assert.ok(Math.max(...changes) > 1.2*Math.min(...changes))
})

test('a short dry contact excites a dense stereo decay with adjustable length and tone', () => {
  const rate = 48000
  const room = (size,damping) => render(stroke({size,damping,space:1}),{seconds:3})
  const [l,r] = room(.72,.15), [small] = room(.13,.15), [dark] = room(.72,.97)
  const body = x => x.subarray(rate/4,rate)
  const late = x => x.subarray(rate,2*rate)
  const brightness = x => rms(x.subarray(1).map((v,i) => v-x[i])) / rms(x)
  assert.ok(rms(body(l)) > .0001 && rms(body(r)) > .0001)
  assert.ok(Math.abs(correlation(body(l),body(r))) < .35)
  assert.ok(rms(late(l)) > .00001 && rms(late(l)) < rms(body(l)))
  assert.ok(rms(late(small)) < rms(late(l))*.02)
  assert.ok(brightness(body(dark)) < .65*brightness(body(l)))
  // No periodic holes in the late reflection field.
  for (let i = rate; i < rate*2; i += 480) assert.ok(rms(l.subarray(i,i+480)) > .000002)
})

const wet = stroke({drive:.41,chorus:.8,space:.33,echo:.55,delay:.65,feedback:.6,size:.31})
test('reset and patch change invalidate all delay memory, including a partially filled line', () => {
  for (const reset of [e => e.reset(), e => e.setPatch(wet)]) {
    const e = createEngine(wet)
    e.on(69)
    const first = block(e,28041)
    assert.ok(e.active())
    reset(e)
    assert.ok(!e.active())
    assert.ok(block(e,96000).every(side => side.every(x => x === 0)))
    e.on(69)
    assert.deepEqual(block(e,28041),first)
    block(e,48000*15)
    assert.ok(!e.active())
  }
})

test('changing the delay, damping, and blend at known frames ignores host buffer boundaries', () => {
  function play(size) {
    const e = createEngine({...wet,mode:'texture',duration:.6})
    e.on(48)
    const l = new Float32Array(75000), r = l.slice()
    let i = 0
    for (const [stop,id,x] of [[1729,23,.27],[11933,27,.11],[12104,21,.7],[34018,23,.96],
      [52032,22,.19],[55025,21,0],[57279,12,.7],[58022,12,1],[75000,25,.33]]) {
      while (i < stop) {
        const n = Math.min(size,stop-i)
        e.process(l.subarray(i,i+n),r.subarray(i,i+n))
        i += n
      }
      e.set(id,x)
    }
    assert.ok(l.every(v => Math.abs(v) <= 1) && r.every(v => Math.abs(v) <= 1))
    return [l,r]
  }
  assert.deepEqual(play(413),play(37))
})
