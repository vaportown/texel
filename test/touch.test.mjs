// SPDX-License-Identifier: MIT
import test from 'node:test'
import assert from 'node:assert/strict'
import {createEngine,design,extendPatch,presets,render} from '../index.mjs'
import {transform} from '../src/fft.mjs'

// A steady note keeps the velocity and gate tests independent of the fitter.
const tone = design({duration:.4, mode:'note', root:60, envelope:[[0,.08],[1,.08]],
  tones:[[[0,220,1],[1,220,1]]],controls:{motion:0}})
const variants = [tone,{...extendPatch(presets[1]),mode:'note',duration:.4,root:60}]
function level(x,a=0,b=x.length) {
  let sum = 0
  for (let i=a; i<b; i++) sum += x[i]*x[i]
  return Math.sqrt(sum/(b-a))
}
function block(engine,frames) {
  const x = new Float32Array(frames)
  engine.process(x,new Float32Array(frames))
  return x
}

test('velocity can be flat, linear, or follow a power law on both engines', () => {
  for (const p of variants) for (const sensitivity of [0,.246,.5,.82,1]) {
    const e = createEngine({...p,sensitivity})
    let full
    for (const v of [1,.999,.8,.5,.1875,1/127,1/2048,1e-40]) {
      e.reset()
      e.on(60,v)
      const amplitude = level(block(e,2400))
      full ??= amplitude
      const expected = Math.fround(v)**(4*sensitivity*sensitivity)
      assert.ok(Math.abs(amplitude/full-expected) < 2e-5*expected + 1e-20, [v,sensitivity,amplitude/full,expected])
    }
    e.reset()
    e.on(60,0)
    assert.equal(level(block(e,2400)),0)
  }
})

test('a gated sound plays through once, honors a short key, and stops even under the pedal', () => {
  for (const model of variants) for (const mode of ['note','texture']) {
    const p = {...model,loop:0,mode,release:.85}
    const e = createEngine(p)
    e.pedal(true)
    e.on(60)
    e.off(60)
    const x = block(e,30000)
    assert.ok(level(x,500,4800)>1e-4)
    assert.equal(level(x,19600),0)
    assert.equal(e.active(),false)
    for (const velocity of [.1,1]) {
      const [short] = render({...p,release:0},{seconds:.3,gate:.06,velocity})
      assert.equal(level(short,3600),0)
      assert.ok(level(short,500,2400)>1e-6)
      const [held] = render({...p,loop:1},{seconds:.85,velocity})
      assert.ok(level(held,20600)>1e-6)
    }
    const [ring] = render({...p,mode:'hit',release:0},{seconds:.3,gate:.06})
    assert.ok(level(ring,3600)>1e-5)
  }
})

test('key time follows a transposition and leaves texture and the root unchanged', () => {
  for (const model of variants) {
    const p = {...model,loop:0,keyTime:1}
    const [high] = render(p,{key:72})
    const [low] = render(p,{key:48,seconds:1})
    assert.equal(level(high,9900),0)
    assert.ok(level(low,20000,22000)>1e-6)
    assert.equal(level(low,39000),0)
    assert.deepEqual(render(p),render({...p,keyTime:0}))
    assert.deepEqual(render({...p,mode:'texture'},{key:72}),render({...p,mode:'texture'}))
  }
})

test('key speed transposes the noisy attack with the resonator on both layers', () => {
  const sound = design({duration:.9,root:60,mode:'note',controls:{keyTime:1,motion:0},
    noise:[{low:1220,high:2040,points:[[0,1],[1,1]]}]})
  function center(key,neural,keyTime = 1) {
    const [x] = render({...sound,neural,keyTime},{key,seconds:.4})
    const {re,im,n,compute} = transform(x,new Float32Array(x.length),16384)
    compute(x.length/2)
    const bins = re.subarray(0,n/2).map((v,i)=>v*v+im[i]*im[i])
    const half = .5*bins.reduce((s,v)=>s+v,0)
    let sum = 0
    return bins.findIndex(v=>(sum+=v)>=half)*48000/n
  }
  for (const layer of [0,1]) {
    const root = center(60,layer)
    assert.ok(root > 1300 && root < 1950, 'root '+root)
    assert.equal(root,center(72,layer,0))
    const lower = center(48,layer), higher = center(72,layer)
    assert.ok(lower > .43*root && lower < .56*root,'lower '+lower)
    assert.ok(higher > 1.8*root && higher < 2.17*root,'higher '+higher)
    assert.ok(Math.abs(center(72,layer,.5)/root - Math.SQRT2)<.16)
  }
})

test('key balance follows the played note, and release curvature preserves the time to silence', () => {
  for (const model of variants) {
    const p = {...model,keyPan:1,root:60,release:.5}
    for (const [key,side] of [[36,0],[84,1]]) {
      const x = render(p,{key})
      assert.ok(level(x[side])>1e-5)
      assert.equal(level(x[1-side]),0)
    }
    const [straight,curved] = [0,1].map(taper=>render({...p,taper},{seconds:.6,gate:.1})[0])
    assert.deepEqual(curved.slice(0,4800),straight.slice(0,4800))
    assert.ok(level(curved,10560,11520)<.15*level(straight,10560,11520))
    assert.ok(level(curved,11000,12500)>1e-8)
    assert.equal(level(curved,16350),0)
  }
})

test('soft touch changes tone only below full strength, and drift varies the tuning reproducibly', () => {
  for (const model of variants) {
    const play = (touch,velocity)=>render({...model,touch},{velocity,seconds:.15})[0]
    assert.deepEqual(play(1,1),play(0,1))
    assert.ok(Math.abs(level(play(1,.25))/level(play(0,.25))-1) > .05)
    const e = createEngine({...model,drift:1,mode:'hit'})
    const strike = () => {e.on(60,1);return block(e,24000)}
    const a = strike(), b = strike()
    assert.ok(level(a.map((v,i)=>v-b[i]))>.02*level(a))
    e.reset()
    assert.deepEqual(strike(),a)
    assert.deepEqual(strike(),b)
  }
})
