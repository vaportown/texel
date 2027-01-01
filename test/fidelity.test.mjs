// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict'
import test from 'node:test'
import {compactPatch, encodePatch, fit, render, readPreset, vstPreset} from '../index.mjs'
import {contacts, source} from '../quality/sources.mjs'
import {measure} from '../quality/measure.mjs'

const rate = 48000
function instrument(name, options = {}) {
  const patch = fit(source(name, rate), rate, {quality: 'detailed', ...options})
  assert.equal(patch.version, 2)
  assert.deepEqual(readPreset(vstPreset(patch)), patch)
  return patch
}

function energy(x) {
  return x.reduce((total,v) => total + v*v,0)
}

test('a short noisy strike holds its attack and stereo decay over repeated keys', () => {
  const sr = 44100
  const l = new Float32Array(12000), r = l.slice()
  let state = 413, u = 0, v = 0
  const random = () => (state = Math.imul(state,1664525)+1013904223|0)/2147483648
  for (let i = 0; i < l.length; ++i) {
    const a = random(), b = random(), t = i/sr
    const level = Math.exp(-t/.001)+.12*Math.exp(-t/.086)
    l[i] = .59*(a-u)*level
    r[i] = .8*(.338*(b-v)*level+.52*l[i])
    u = a
    v = b
  }
  const p = fit([l,r],sr,{mode:'hit',quality:'detailed'})
  const rows = Array.from({length:8},(_,i)=>{
    const seed = (19113^Math.imul(i,0x9e3779b9))>>>0
    const output = render({...p,seed},{sampleRate:sr,seconds:p.duration})
    return measure([l,r],output,sr)
  })
  const mean = k => rows.reduce((sum,s)=>sum+s[k],0)/rows.length
  assert.ok(mean('level50') < .029,'decay '+mean('level50'))
  assert.ok(mean('level5') < .077,'attack '+mean('level5'))
  assert.ok(mean('bands') < .22,'color '+mean('bands'))
})

function share(x, hz) {
  let a = 0, b = 0
  for (let i = 0; i < x.length; ++i) {
    const phase = 2 * Math.PI * hz * i / rate
    a += x[i] * Math.cos(phase)
    b += x[i] * Math.sin(phase)
  }
  return 2 * (a*a + b*b) / (x.length * energy(x))
}

test('a dense bank keeps at least 30 of 32 audible independent resonances', () => {
  const p = instrument('stack')
  const [x] = render({...p, mode: 'hit'})
  let n = 0
  for (let h = 1; h <= 32; ++h) {
    if (share(x, 97.31*h + 2.3*h*h) > .008) ++n
  }
  assert.ok(n >= 30, 'retained ' + n + ' of 32')
})

test('a bass note stays pitched across keys and a bright tail stays above 15 kHz', () => {
  const p = instrument('sub')
  assert.equal(p.mode, 'note')
  assert.equal(p.root, 24)
  const [bass] = render(p, {seconds: .5, key: 36})
  assert.ok(share(bass, 65.4) > .4)
  const [spark] = render(instrument('spark'), {seconds: .12})
  assert.ok(share(spark, 15800) > .45)
  assert.ok(share(spark, 17200) > .1)
})

test('the image of a pitched sound can cross the center or cancel in mono', () => {
  const [left, right] = render(instrument('polarity'))
  assert.ok(energy(left) > 50)
  assert.ok(energy(left.map((v,i) => v+right[i])) < 1e-5 * energy(left))
  const [l, r] = render(instrument('orbit', {mode: 'hit'}))
  for (const t of [.05,.69,1.4,2.1,2.7]) {
    const i = Math.round(t*rate), n = Math.round(.025*rate)
    const a = l.subarray(i-n,i+n), b = r.subarray(i-n,i+n)
    const cross = a.reduce((s,x,j) => s+x*b[j],0) / Math.sqrt(energy(a)*energy(b))
    const expected = Math.cos(Math.PI * Math.cos(.36 * t * 2 * Math.PI))
    assert.ok(Math.abs(cross - expected) < .10, 'correlation at ' + t + ': ' + cross)
  }
})

test('late contacts stay short, separate, and on time', () => {
  const p = instrument('latch')
  assert.equal(p.mode, 'hit')
  const channels = render(p)
  const total = energy(channels[0]) + energy(channels[1])
  let hits = 0
  for (const [time,,pan] of contacts) {
    const i = Math.round(time * rate)
    const [l,r] = channels.map(c => energy(c.subarray(i,i+576)))
    assert.ok(l + r > .025 * total, 'weak at ' + time)
    assert.ok((r - l) * pan > 0, 'reversed at ' + time)
    hits += l + r
  }
  assert.ok(hits > .9 * total, 'fraction within attacks: ' + hits / total)
  for (const c of channels) assert.equal(energy(c.subarray(rate, 2*rate)), 0)
})

// The hammer and the resonator have different pitches and decay times.
// Most of the file is quiet enough to look like the gap between two taps.
function struck(rate, seconds, pitch, life, impact) {
  return [0,1].map(side => Float32Array.from({length:seconds*rate}, (_,i) => {
    const t = i/rate - .0094
    if (t < 0) return 0
    const sin = hz => Math.sin(2*Math.PI*hz*t)
    let body = 0, hammer = 0
    for (let j = 1; j <= 8 && pitch*j < .45*rate; ++j) {
      const f = pitch*j*Math.sqrt(1+j*j*.00125)
      const pair = sin(f) + .68*sin(f*(1+.002*side)+1.1)
      body += Math.exp(-t*(.9+.1*j)/life)*pair/j**1.25
    }
    for (let j = 1; j <= 13; ++j) hammer += sin(82*j+2.7*j**1.4)
    return (.1*body + impact*.098*Math.exp(-t/.017)*hammer)*(1-Math.exp(-t/.0034))
  }))
}

for (const [seconds, pitch, life, impact] of [[1.8,3050,.083,1.2], [3.5,252,.194,0]]) {
  test('a sparse ' + pitch + ' Hz strike keeps the attack and its ringing tail', () => {
    const sampleRate = 32000
    const ref = struck(sampleRate,seconds,pitch,life,impact)
    const patch = fit(ref,sampleRate,{quality:'detailed'})
    const {spectrum,level5} = measure(ref,render(patch,{sampleRate,seconds}),sampleRate)
    assert.equal(patch.mode,'hit')
    assert.ok(spectrum < .046, 'spectral error '+spectrum)
    assert.ok(level5 < .024, '5 ms energy error '+level5)
  })
}

test('key speed is part of fitting when the entire gesture should transpose together', () => {
  const sampleRate = 32000
  const input = struck(sampleRate,2.1,94.3,.136,.4)
  const linked = fit(input,sampleRate,{root:47,quality:'detailed',keyTime:1})
  const patch = readPreset(vstPreset(linked))
  assert.equal(patch.keyTime,1)
  for (const [key,ratio] of [[47,1],[59,2],[35,.5]]) {
    // The example stays below 2 kHz. Interpolate at twice the rate
    // for the lower key and take every second sample for the upper.
    const ref = input.map(x=>Float32Array.from({length:x.length/ratio},(_,i)=>{
      const j = ratio*i
      return Number.isInteger(j) ? x[j] : .5*(x[Math.floor(j)]+(x[Math.ceil(j)] ?? 0))
    }))
    const out = render(patch,{sampleRate,key,seconds:ref[0].length/sampleRate})
    const {spectrum,level5} = measure(ref,out,sampleRate)
    assert.ok(spectrum < .065 && level5 < .044, JSON.stringify({key,spectrum,level5}))
  }
  for (const keyTime of [-1,1.01,NaN,'1']) {
    assert.throws(()=>fit(input,sampleRate,{quality:'detailed',keyTime}),/keyTime/)
  }
  assert.throws(()=>fit(input,sampleRate,{keyTime:1}),/detailed/)
})

test('detailed fitting is repeatable and leaves the source alone', () => {
  const channels = source('ring', rate)
  const before = structuredClone(channels)
  const one = fit(channels, rate, {quality:'detailed', seed:13})
  const two = fit(channels, rate, {quality:'detailed', seed:13})
  assert.deepEqual(encodePatch(one), encodePatch(two))
  assert.deepEqual(before, channels)
  assert.ok(encodePatch(one).length < 90000)
  assert.throws(() => fit(channels, rate, {quality:'invalid'}), /quality/)
})

test('repeated edges in a low saw wave are a sustained pitch', () => {
  const p = instrument('saw')
  assert.equal(p.mode, 'note')
  assert.equal(p.root, 27)
  const [x] = render({...p, mode: 'hit'})
  assert.ok(share(x, 38) > .44)
  assert.ok(share(x, 76) > .095)
})

function similarity(a, b) {
  const dot = a.reduce((sum, x, i) => sum + x*b[i], 0)
  return dot / Math.sqrt(energy(a) * energy(b))
}

test('beating layers and a dense cloud of trills retain coherent movement', () => {
  for (const name of ['pad', 'trills']) {
    const ref = source(name, rate)
    const p = fit(ref, rate, {mode:'hit', quality:'detailed'})
    const out = render(p)
    for (let c = 0; c < out.length; ++c) {
      const match = similarity(out[c], ref[c])
      assert.ok(match > .89, name + ' correlation ' + match)
    }
  }
})

test('the rapid accents of a rattle do not average into steady noise', () => {
  function levels(channel) {
    const count = Math.floor(channel.length / 96)
    return Float64Array.from({length: count}, (_, i) =>
      Math.sqrt(energy(channel.subarray(i*96, (i+1)*96))))
  }
  const ref = source('rattle', rate), [x] = ref
  const patch = {...instrument('rattle'), mode:'hit'}
  const [y] = render(patch)
  assert.ok(similarity(levels(x), levels(y)) > .9)
  // Individual clicks are closer together than the last TXL1 knots.
  // Keep their changing energy over a group of two or three contacts.
  const {level50} = measure(ref, render(compactPatch(patch)), rate)
  assert.ok(level50 < .16, 'compact level error '+level50)
})

test('an interior rest stays silent even when close layers span both edges', () => {
  const x = Float32Array.from({length: rate*.44}, (_,i) => {
    const t = i/rate
    if (t >= .16 && t < .25) return 0
    const s = f => Math.sin(2*Math.PI*f*t)
    return s(281.3)+.52*s(292.7)+.7*s(557.6)+.3*s(930.7)+.4*s(1267)
  })
  const p = fit([x],rate,{mode:'hit',quality:'detailed'})
  const [y] = render(p)
  assert.ok(energy(y.subarray(0,.15*rate)) > 1)
  assert.ok(energy(y.subarray(.26*rate)) > 1)
  assert.equal(energy(y.subarray(.161*rate,.249*rate)),0)
})

test('the compact projection of a 40 ms note has no empty control points', () => {
  const x = Float32Array.from({length: rate*.04}, (_,i) => Math.sin(2*Math.PI*440*i/rate))
  const p = fit([x],rate,{quality:'detailed'})
  assert.ok(p.model.envelope.every(v => v > .12))
})

test('tiny fitted weights survive the JSON and VST3 round trip byte for byte', () => {
  const x = Float32Array.from({length:1863}, (_,i) => Math.sin(2*Math.PI*29*i/44100))
  const p = fit([x,new Float32Array(x.length)],44100,{quality:'detailed'})
  const restored = JSON.parse(JSON.stringify(p))
  const before = vstPreset(p), after = vstPreset(restored)
  assert.equal(before.length, after.length)
  assert.equal(before.findIndex((x,i) => x !== after[i]),-1)
})

test('scattered mechanical clicks keep the phase and level of each side of the attack', () => {
  const channels = source('latch',rate,713)
  const p = fit(channels,rate,{quality:'detailed'})
  const out = render(readPreset(vstPreset(p)))
  for (const [side,ref] of channels.entries()) {
    const corr = similarity(ref,out[side])
    assert.ok(corr > .85,'correlation '+corr)
    for (const [time] of contacts) {
      const at = Math.round(time*rate)
      const attack = x => energy(x.subarray(at,at+48))/energy(x)
      const ratio = attack(out[side])/attack(ref)
      assert.ok(ratio > .52 && ratio < 1.75,time+' s, first millisecond power ratio '+ratio)
    }
  }
})

test('short taps over a sustained hum keep the hum between taps', () => {
  const channels = source('latch',rate,121).map(channel =>
    channel.map((v,i) => v+.034*Math.sin(2*Math.PI*109*i/rate)))
  const p = fit(channels,rate,{quality:'detailed',mode:'hit'})
  for (const x of render(p)) {
    assert.ok(energy(x.subarray(rate,2*rate)) > .01*energy(x))
    assert.ok(share(x.subarray(rate,2*rate),109) > .8)
  }
})

test('a silent endpoint cannot rotate the last few samples of an inverted pair', () => {
  let seed = 1253
  const data = Float32Array.from({length:1032}, (_,i) => {
    seed = Math.imul(seed,1664525)+1013904223|0
    return i >= 210 && i < 520 ? 0 : Math.exp(-.0007*(i%520)) *
      (Math.sin(2*Math.PI*257*i/24000) + .1*seed/2147483648)
  })
  const p = fit([data,data.map(v => -v)],24000,{quality:'detailed',mode:'hit'})
  for (const sampleRate of [8000,11025,24000,44100]) {
    const [l,r] = render(p,{sampleRate})
    assert.ok(energy(l)>0)
    assert.ok(energy(l.map((v,i) => v+r[i])) < 1e-7*energy(l), sampleRate+' Hz')
  }
})

test('a long rattle retains its irregular sub-millisecond attack pattern after a preset reload', () => {
  const ref = source('rattle',rate,4571)
  const p = fit(ref,rate,{quality:'detailed',mode:'hit'})
  const out = render(readPreset(vstPreset(p)))
  const rms = audio => Float64Array.from({length:audio.length/24}, (_,i) =>
    Math.sqrt(energy(audio.subarray(i*24,(i+1)*24))))
  const x = rms(ref[0]), y = rms(out[0])
  const corr = similarity(x,y)
  assert.ok(corr > .985, 'attack pattern correlation '+corr)
  assert.ok(similarity(ref[0],out[0]) > .71)
  assert.ok(encodePatch(p).length <= 199176)
})

test('a short metallic hit keeps the last quiet part of its ring', () => {
  const ref = Float32Array.from({length:rate*.22}, (_,i) => {
    const t = i/rate
    const sine = x => Math.sin(2*Math.PI*x)
    return Math.exp(-21*t)*(sine(1567*t)+.65*sine(1781*t)+.35*sine(3372*t+.1))
  })
  const p = fit([ref],rate,{mode:'hit',quality:'detailed'})
  const [out] = render(p)
  const tail = x => energy(x.subarray(Math.round(.146*rate)))/energy(x)
  assert.ok(tail(out) > .5*tail(ref) && tail(out) < 2*tail(ref), 'tail '+tail(out))
})

test('a single input impulse reaches low-rate playback and the shortest Time setting', () => {
  const rate = 64000
  for (const index of [282,0,2611,2623]) {
    const x = new Float32Array(2624)
    x[index] = .67
    const p = fit([x],rate,{mode:'hit',quality:'detailed'})
    for (const sampleRate of [8000,11025,44100,64000]) {
      for (const time of [.5,0,1]) {
        const [out] = render({...p,time},{sampleRate,seconds:.041*2**(4*time-2)})
        assert.ok(energy(out)>1e-10, JSON.stringify({index,sampleRate,time}))
        assert.equal(out.at(-1),0)
      }
    }
  }
})
