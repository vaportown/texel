// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict'
import test from 'node:test'
import * as texel from '../index.mjs'

const {design, readDesign, compactPatch, encodePatch, readPreset, vstPreset, render, presets} = texel
const rms = x => Math.sqrt(x.reduce((s,v) => s+v*v,0)/x.length)
const plain = {name:'Pitch glide',duration:2,root:69,mode:'hit',tones:[[[0,440,.5],[1,880,.5]]]}
const pad = {
  name:'Stretched glass', duration:7.25, mode:'note', root:61, seed:2877,
  envelope:[[0,0],[.2,.1,.03],[.48,.07,.14],[1,.12]],
  tones:[
    [[0,220,.7],[.3,220.8,.5,.7],[1,220,.56,.37]],
    [[0,221,.3,.4,.1,.25],[.77,222,.21,.33],[1,222.8,0]],
    [[0,443,0],[.7,438,.3],[1,440,.06]],
  ],
  noise:[
    {low:90,high:200,points:[[0,.025],[.2,.08,.1,-.26],[1,.01,.05,1]]},
    {low:1300,high:6700,points:[[0,0],[.9,.14,.17,.42],[1,.06]]},
  ],
  transients:[[0,1],[.3,1],[.32,3],[.35,1],[1,1]],
  controls:{vibrato:.14, chorus:.27, space:.3, release:.72},
}

test('a design compiles deterministic curves and a portable trained network', () => {
  const previous = structuredClone(pad)
  const p = design(pad)
  assert.deepEqual(pad,previous)
  assert.deepEqual(p,design(JSON.parse(JSON.stringify(pad))))
  const q = readPreset(vstPreset(p))
  assert.deepEqual(p,q)
  assert.ok(p.detail.length < 1800 && p.model.weights.length === 2744)
  assert.ok(p.model.weights.some(v => v !== 0))
  assert.ok(rms(render(p,{seconds:2})[0]) > .01)
  const model = compactPatch(p)
  assert.ok(model.version === 1 && rms(render(model,{seconds:2})[0]) > .005)
  const curves = readDesign(q)
  assert.equal(curves.tones.length,3)
  assert.ok(Math.abs(curves.tones[1][1][1]-222)<.01)
  assert.ok(Math.abs(curves.noise[0].points[1][3]+.26)<.01)
  assert.equal(curves.controls.chorus,Math.fround(.27))
  assert.deepEqual(encodePatch(design(curves)),encodePatch(p))
  curves.tones[0][0][1]=110
  assert.notEqual(design(curves).detail,p.detail)
  assert.equal(readDesign(p).tones[0][0][1],220)
})

test('unmarked phases integrate the pitch ramp, including after preset conversion', () => {
  const p = design({...plain, envelope:[[0,.1],[1,.1]],controls:{motion:0}})
  const [l,r] = render(readPreset(vstPreset(p)))
  assert.deepEqual(l,r)
  let sum = 0, error = 0
  for (let i = 120; i < l.length-120; i++) {
    const t = i/48000
    const ref = Math.SQRT2 * .1 * Math.cos(2*Math.PI*t*(440+110*t))
    sum += ref*ref
    error += (ref-l[i])**2
  }
  assert.ok(error/sum < .001, 'sweep phase error '+error/sum)
})

test('a design can be all air, have opposing channels, or use an isolated late attack', () => {
  const p = design({duration:4,mode:'hit',noise:[{low:100,high:400,points:[[0,.5,.5,-1],[1,.5,.5,-1]]}],
    envelope:[[0,0],[.811,0],[.8115,.2],[.812,0],[1,0]]})
  const [l,r] = render(p)
  assert.ok(rms(l) > .0001)
  assert.ok(rms(l.map((v,i)=>v+r[i])) < .00001)
  assert.ok(rms(l.subarray(0,140000)) === 0)
  assert.ok(rms(render(compactPatch(p))[0]) > .0001)
})

test('a measured design can be rebuilt and edited without reference audio', () => {
  const input = render(design(pad),{sampleRate:24000,seconds:2})
  const p = texel.fit(input,24000,{quality:'detailed'})
  const geometry = readDesign(p)
  const rebuilt = design(geometry)
  assert.equal(rebuilt.detail,p.detail)
  assert.deepEqual(render(rebuilt),render(p))
  assert.throws(() => readDesign(presets[0]), /detail/i)
})

test('authoring rejects bad times, notes, spectral bounds, and excessive curve data', () => {
  for (const edit of [{mode:'sustain'}, {duration:0}, {root:-1}, {seed:1.2}, {name:' '}, {extra:1},
    {controls:{detail:'A'}}, {tones:[]}, {tones:Array(49).fill(plain.tones[0])},
    {tones:[[[0,30,1],[1,50000,1]]]}, {tones:[[[0,30,1],[1,50,1,1,NaN]]]},
    {tones:[[[0,440,.5],[.5,440,.5],[.500001,440,.5],[1,440,.5]]]},
    {tones:[[[0,440,'1'],[1,440,.7]]]}, {tones:[[[0,440,0],[1,440,0]]]},
    {tones:[Array(1025).fill([0,440,.7])]}, {envelope:[[0,0],[1,0]]},
    {envelope:[[.001,.1],[1,.2]]}, {envelope:[[0,.1],[.999,.2]]},
    {noise:[{low:10,high:900,points:[]}]}, {noise:[{low:200,high:201,points:[]}]},
    {noise:[{low:330,high:650,points:[[0,.6,.5,-2],[1,.6,.5,1]]}]},
    {transients:[[0,1],[.9,2],[1,8]]}]) {
    assert.throws(() => design({...plain,...edit}), /Texel|must|choose/i, JSON.stringify(edit).slice(0,55))
  }
})

test('a sub-millisecond strike inside a silent spectral track reaches both players', () => {
  for (const at of [.431, .8013, .9005]) {
    for (const layer of ['noise','tone']) {
      const peak = [[0,0],[at-.00025,0],[at,.8],[at+.00025,0],[1,0]]
      const spec = layer === 'noise' ? {noise:[{low:3000,high:7500,points:peak}]} :
        {tones:[peak.map(([t,g])=>[t,2300,g])]}
      const p = design({duration:1,mode:'hit',...spec})
      for (const sampleRate of [8000,44100,48000,192000]) {
        const [x] = render(p,{sampleRate})
        const early = Math.floor((at-.0006)*sampleRate), late = Math.ceil((at+.0006)*sampleRate)
        assert.ok(rms(x.subarray(early,late)) > .005, [layer,at,sampleRate].join())
        assert.equal(rms(x.subarray(0,early)),0)
        assert.equal(rms(x.subarray(late)),0)
      }
      const [y] = render(compactPatch(p))
      assert.ok(rms(y) > .00001, 'silent compact strike')
      assert.equal(rms(y.subarray(0,Math.floor((at-.025)*48000))),0)
    }
  }
})

test('the last encodable oscillator frequency survives open, edit, and save', () => {
  const hz = 16 + 0xffffff/512
  const p = design({tones:[[[0,hz,1],[1,hz,1]]]})
  assert.equal(readDesign(p).tones[0][1][1],hz)
  assert.equal(design(readDesign(p)).detail,p.detail)
  assert.throws(() => design({tones:[[[0,hz+.002,1],[1,hz,1]]]}), /Texel/)
})

test('a burst of partials starts in phase between audio samples at several host rates', () => {
  const first = 18401/65535, last = first + 122/65535
  const shape = [[0,0], [first-1/65535,0], [first,1], [last,1], [last+1/65535,0], [1,0]]
  const frequencies = Array.from({length:25}, (_,i) => 620 + 437*i)
  const tones = frequencies.map(hz => shape.map(([t,g]) => [t,hz,g,g,(t-first)*hz]))
  const p = design({duration:1,mode:'hit',tones,envelope:shape.map(([t,g])=>[t,.045*g]),
    controls:{motion:0}})
  for (const sampleRate of [32000,44100,48000,96000]) {
    const [x] = render(p,{sampleRate})
    let cross = 0, a = 0, b = 0
    for (let i = Math.ceil(first*sampleRate); i < Math.floor(last*sampleRate); ++i) {
      const y = frequencies.reduce((s,hz) => s+Math.cos(2*Math.PI*hz*(i/sampleRate-first)),0)
      cross += x[i]*y
      a += y*y
      b += x[i]*x[i]
    }
    const match = cross/Math.sqrt(a*b)
    assert.ok(match > .98, sampleRate+' Hz, waveform correlation '+match)
  }
})

test('two equal endpoints give a constant compact level across the entire note', () => {
  const p = design({...plain,envelope:[[0,.16],[1,.16]]})
  for (const x of p.model.envelope) assert.ok(Math.abs(x-.16)<.00002,String(x))
})

test('a muted fundamental can steer the pitch and phase of its overtones', () => {
  const sweep = [[0,65,0,0,.0625],[1,145,0]]
  const overtone = {harmonic:7,points:[[0,.5,.5,.125,.5],[1,.5,.5,.375,.5]]}
  const spec = {duration:1,mode:'hit',root:36,tones:[sweep,overtone],controls:{motion:0}}
  const p = readPreset(vstPreset(design(spec)))
  const open = readDesign(p)
  assert.equal(open.tones[1].harmonic,7)
  assert.equal(open.tones[1].points[0][3],.125)
  assert.deepEqual(encodePatch(design(open)),encodePatch(p))
  assert.ok(rms(render(compactPatch(p))[0]) > .01)
  for (const [key,stretch] of [[36,1],[48,1],[24,2],[43,.5]]) {
    const sampleRate = 48000
    const q = {...p,time:.5+.25*Math.log2(stretch)}
    const [l,r] = render(q,{key,sampleRate,seconds:stretch})
    let a = 0, b = 0, cross = 0
    for (let i = 100; i < l.length-100; ++i) {
      const t = i/sampleRate, frac = t/stretch
      const root = .0625 + t * 2**((key-36)/12) * (65+40*frac)
      const y = Math.cos(2*Math.PI*(7*root + .125+.25*frac))
      cross += l[i]*y
      a += l[i]*l[i]
      b += y*y
    }
    const correlation = cross/Math.sqrt(a*b)
    assert.ok(correlation > .999, JSON.stringify({key,stretch,correlation}))
    assert.ok(rms(l.map((v,i)=>v+r[i])) < .00001)
  }
  for (const harmonic of [0,1,2.5,64,NaN]) {
    assert.throws(() => design({...spec,tones:[sweep,{...overtone,harmonic}]}), /Texel/)
  }
  for (const tones of [[overtone],[[],overtone],[sweep,{...overtone,extra:true}]]) {
    assert.throws(() => design({...spec,tones}), /Texel/)
  }
})

test('each overtone stays with its own carrier across a pitch crossing', () => {
  const down = [[0,167,0],[1,97,0]]
  const up = [[0,103,0],[1,135,0]]
  const first = {harmonic:3,carrier:1,points:[[0,.5,0],[1,.5,0]]}
  const last = {harmonic:7,carrier:3,points:[[0,0,.5],[1,0,.5]]}
  const sound = {duration:1,mode:'hit',root:48,controls:{motion:0},tones:[[],down,first,up,last]}
  const p = readPreset(vstPreset(design(sound)))
  const edit = readDesign(p)
  assert.equal(edit.tones[2].carrier,1)
  assert.equal(edit.tones[4].carrier,3)
  assert.deepEqual(encodePatch(design(edit)),encodePatch(p))
  for (const [key,stretch] of [[36,2],[48,1],[60,.5]]) {
    const channels = render({...p,time:.5+.25*Math.log2(stretch)},{sampleRate:48000,key,seconds:stretch})
    for (const [side,x] of channels.entries()) {
      let sum = 0, total = 0, power = 0
      for (let i = 120; i < x.length-120; ++i) {
        const s = i/48000, t = s/stretch
        const pitch = side ? 7*(103+16*t) : 3*(167-35*t)
        const ref = Math.cos(2*Math.PI*s*pitch*2**((key-48)/12))
        sum += x[i]*ref
        total += ref*ref
        power += x[i]*x[i]
      }
      const corr = sum/Math.sqrt(total*power)
      assert.ok(corr > .999,JSON.stringify({key,side,corr}))
    }
  }
  for (const carrier of [-1,0,.5,2,4,99,NaN,null,'1']) {
    assert.throws(() => design({...sound,tones:[[],down,first,up,{...last,carrier}]}),/Texel/)
  }
})

test('a dense stack shares pitch curves within the same state budget', () => {
  const tones = []
  for (let i = 0; i < 12; ++i) {
    const hz = 100+.17*i, carrier = tones.length
    tones.push([[0,hz,.5],[1,hz+.1,.5]])
    for (let h = 2; h <= 16; ++h) tones.push({carrier,harmonic:h,points:[[0,.5/h],[1,.4/h]]})
  }
  const p = design({tones})
  assert.ok(encodePatch(p).length < 18000)
  const out = readDesign(p)
  assert.equal(out.tones.length,192)
  assert.equal(out.tones.at(-1).carrier,176)
  assert.deepEqual(encodePatch(design(out)),encodePatch(p))
  assert.ok(rms(render(p,{sampleRate:44100})[0]) > .005)
  assert.throws(() => design({tones:[...tones,tones.at(-1)]}),/Texel/)
})

test('an overtone above the host passband folds no energy into lower keys', () => {
  const p = design({mode:'hit',root:60,tones:[
    [[0,200,0],[1,200,0]],{harmonic:63,points:[[0,.35],[1,.35]]},
  ]})
  assert.ok(rms(render(p,{sampleRate:48000})[0]) > .01)
  for (const sampleRate of [8000,11025,22050,24000]) {
    assert.equal(rms(render(p,{sampleRate})[0]),0)
  }
  assert.equal(rms(render(p,{key:72,sampleRate:48000})[0]),0)
})
