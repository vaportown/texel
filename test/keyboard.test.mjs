// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict'
import test from 'node:test'
import {fit, readPreset, render, vstPreset} from '../index.mjs'
import {measure} from '../quality/measure.mjs'
import {choir,ensembles} from '../quality/choir.mjs'

const rate = 24000

for (const name of Object.keys(ensembles)) {
  test('unison retains independent vibrato, beating, and stereo at other keys, '+name,() => {
    const sound = fit(choir(name,rate),rate,{quality:'detailed',root:60})
    const p = readPreset(vstPreset(sound))
    assert.equal(p.mode,'note')
    for (const [interval,stretch] of [[12,1],[0,1],[-12,1],[7,.5]]) {
      const out = render({...p,mode:'hit',time:.5+.25*Math.log2(stretch)},{
        sampleRate:rate,seconds:p.duration*stretch,key:60+interval,
      })
      const m = measure(choir(name,rate,interval,stretch),out,rate)
      assert.ok(m.spectrum<.13 && m.level50<.11,JSON.stringify({interval,stretch,...m}))
    }
  })
}

test('a detuned pair speeds up its beating by an octave on the keyboard', () => {
  const tones = [[110,.56], [111.58,.4], [165,.7], [166.84,.5], [330,.18], [332,.24]]
  function example(semitones) {
    const scale = 2 ** (semitones / 12)
    const channel = new Float32Array(rate * 3.8)
    for (const [hz,level] of tones) {
      const step = 2 * Math.PI * hz * scale / rate
      for (let i = 0; i < channel.length; ++i) channel[i] += level * Math.sin(step * i)
    }
    return channel
  }
  const p = readPreset(vstPreset(fit([example(0)], rate, {quality:'detailed', root:45})))
  for (const semitones of [0, -12, 12]) {
    const x = example(semitones)
    const out = render({...p, mode:'hit', motion:0}, {sampleRate:rate, key:45+semitones})
    const {spectrum, average} = measure([x,x], out, rate)
    assert.ok(spectrum < .13 && average < .08, JSON.stringify({semitones,spectrum,average}))
  }
})

test('the comparison removes a gain change and catches a moved partial or channel', () => {
  const x = Float32Array.from({length: rate/2}, (_,i) => Math.sin(2*Math.PI*440*i/rate))
  const y = x.map(v => v * .5)
  const z = Float32Array.from(x, (_,i) => Math.sin(2*Math.PI*660*i/rate))
  assert.ok(measure([x,y], [y,y.map(v => v*.5)], rate).spectrum < 1e-10)
  assert.ok(measure([x,y], [z,y], rate).spectrum > 1)
  assert.ok(measure([x,y], [y,x], rate).level5 > .6)
  assert.throws(() => measure([x,x], [x,x], 0))
})

test('the comparison distinguishes noise color and stereo phase from the random seed', () => {
  let s = 433
  const noise = () => Float32Array.from({length:rate}, ()=>
    (s = Math.imul(s,1664525)+1013904223|0)/2147483648)
  const a = noise(), b = noise()
  const matched = measure([a,a],[b,b],rate)
  assert.ok(matched.spectrum > .6 && matched.bands < .12)
  const reverse = measure([a,a],[a,a.map(v=>-v)],rate)
  assert.equal(reverse.bands,0)
  assert.ok(reverse.image > 1.4)
  let state = 0
  const dark = b.map(v=>(state+=.08*(v-state)))
  assert.ok(measure([a,a],[dark,dark],rate).bands > .6)
})

test('a metallic strike keeps its overlapping pitched tails at other keys', () => {
  const roots = [124,254.67,385.34,516.01]
  const resonances = []
  let seed = 59
  const noise = () => (seed = Math.imul(1664525,seed)+1013904223|0)/2147483648
  for (const [i,hz] of roots.entries()) {
    for (let h = 1; h <= 9; ++h) resonances.push({hz:hz*h,phase:noise(),pan:noise(),decay:2.8+.13*i*h,h})
  }
  function strike(interval) {
    const l = new Float32Array(2*rate), r = l.slice()
    for (const {hz,phase,pan,decay,h} of resonances) {
      const step = hz*2**(interval/12)/rate
      for (let j = 0; j < l.length; ++j) {
        const v = Math.sin(2*Math.PI*(step*j+phase))*Math.exp(-decay*j/rate)/h
        l[j] += v*(1-pan)
        r[j] += v*(1+pan)
      }
    }
    return [l,r]
  }
  const p = fit(strike(0),rate,{root:47,quality:'detailed'})
  assert.equal(p.mode,'hit')
  for (const semitones of [0,7,-12]) {
    const ref = strike(semitones)
    const out = render({...p,motion:0},{sampleRate:rate,key:47+semitones})
    const m = measure(ref,out,rate)
    assert.ok(m.spectrum < .14, JSON.stringify({semitones,...m}))
  }
})

test('two nearly coincident voices retain separate pan, rate of beating, and overtones', () => {
  const pair = [[110.1,-.83],[110.49,.8]]
  function chord(interval,stretch) {
    const l = new Float32Array(Math.round(rate*4.1*stretch)), r = l.slice()
    for (const [hz,pan] of pair) for (let h = 1; h <= 8; ++h) {
      const step = hz*h*2**(interval/12)/rate
      for (let i = 0; i < l.length; ++i) {
        const v = Math.sin(2*Math.PI*(step*i+.073*h*h+.09*pan))
        const x = v*(1+.17*Math.sin(2*Math.PI*(.64*i/(rate*stretch)+.15*h)))/h
        l[i] += (1-pan)*x
        r[i] += (1+pan)*x
      }
    }
    return [l,r]
  }
  const p = fit(chord(0,1),rate,{quality:'detailed',root:45,mode:'hit'})
  for (const [interval,stretch] of [[0,1],[12,1],[-12,1],[0,2]]) {
    const ref = chord(interval,stretch)
    const out = render({...p,motion:0,time:.5+.25*Math.log2(stretch)},
      {sampleRate:rate,key:45+interval,seconds:4.1*stretch})
    const m = measure(ref,out,rate)
    assert.ok(m.spectrum < .10 && m.average < .07, JSON.stringify({interval,stretch,...m}))
  }
})

import {bend,bends} from '../quality/bends.mjs'
test('estimate the key from separate harmonics even when the fundamental is missing', () => {
  for (const [root,orders] of [[45,[2,3,4,5]],[36,[3,4,5,6,7]],[64,[3,5,7,9]],[52,[1,2,3,4]]]) {
    const hz = 440*2**((root-69)/12)
    const data = Float32Array.from({length:rate},(_,i) =>
      orders.reduce((sum,h)=>sum+Math.sin(2*Math.PI*i*h*hz/rate)/h,0))
    assert.equal(fit([data],rate,{quality:'detailed'}).root,root)
  }
  const p = fit(bend('suppressed',rate),rate,{quality:'detailed'})
  assert.equal(p.root,45)
  assert.equal(p.mode,'note')
})

test('an octave pair and an isolated sine stay in their own register', () => {
  for (const h of [0,2]) {
    const x = Float32Array.from({length:rate},(_,i)=> {
      const t = i*2*Math.PI*220/rate
      return Math.sin(t)+.8*Math.sin(t*h)
    })
    const p = fit([x],rate,{quality:'detailed'})
    assert.equal(p.root,57)
    assert.equal(fit([x],rate,{quality:'detailed',root:51}).root,51)
  }
})

test('the cycles of a sub-bass are not isolated clicks', () => {
  for (const [hz,root,count,phase] of [[34.65,25,3,.46],[48.99,31,14,.51]]) {
    const signal = new Float32Array(rate)
    for (let k = 1; k <= count; ++k) {
      for (let i = 0; i < rate; ++i) {
        signal[i] += Math.cos(2*Math.PI*(k*hz*i/rate+phase*(k-1)**2))/k
      }
    }
    const patch = fit([signal],rate,{quality:'detailed'})
    assert.equal(patch.mode,'note')
    assert.equal(patch.root,root)
    const out = render({...patch,mode:'hit'},{sampleRate:rate})
    const m = measure([signal,signal],out,rate)
    assert.ok(m.spectrum < .08, JSON.stringify(m))
  }
})

for (const [name,{root,duration}] of Object.entries(bends)) {
  test(name+' keeps a shared pitch contour when edited', () => {
    const p = readPreset(vstPreset(fit(bend(name,rate),rate,{quality:'detailed',root,mode:'hit'})))
    for (const [interval,stretch] of [[0,1],[12,1],[-12,1],[7,1],[0,2]]) {
      const input = bend(name,rate,interval,stretch)
      const out = render({...p,motion:0,time:.5+.25*Math.log2(stretch)},
        {sampleRate:rate,key:root+interval,seconds:duration*stretch})
      const m = measure(input,out,rate)
      assert.ok(m.spectrum < .075 && m.average < .065 && m.level50 < .06,
        JSON.stringify({name,interval,stretch,...m}))
    }
  })
}

test('a bright pulsing bass follows the keyboard even with a high crest factor', () => {
  const signal = new Float32Array(3*rate)
  for (let i = 0; i < signal.length; ++i) {
    const t = i/rate
    const phase = 98*t+.057*Math.sin(2*Math.PI*t*3.43)
    const envelope = .23+Math.max(0,Math.sin(2*Math.PI*(t*3.14+.37)))**4
    for (let h = 1; h <= 42; ++h) {
      signal[i] += envelope*Math.cos(2*Math.PI*h*phase)/h**.73
    }
  }
  const p = fit([signal],rate,{quality:'detailed'})
  assert.equal(p.mode,'note')
  assert.equal(p.root,43)
})
