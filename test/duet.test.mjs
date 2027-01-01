// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict'
import test from 'node:test'
import {fit, presets, readPreset, render, vstPreset} from '../index.mjs'
import {measure} from '../quality/measure.mjs'

function compare(source, sampleRate) {
  const fitAtRoot = fit(source(0),sampleRate,{quality:'detailed',mode:'hit',root:60})
  const patch = readPreset(vstPreset(fitAtRoot))
  for (const interval of [7,-12,0,12]) {
    const input = source(interval)
    const out = render(patch,{sampleRate,seconds:input[0].length/sampleRate,key:60+interval})
    const score = measure(input,out,sampleRate,2)
    const limit = interval ? .105 : .052
    assert.ok(score.spectrum < limit && score.level5 < limit && score.image < limit,
      JSON.stringify({interval,...score}))
  }
}

test('a compact organ recorded in stereo keeps the beat between its two ranks at other keys', () => {
  const sampleRate = 44100
  const organ = presets.find(p=>p.name === 'Glass organ')
  compare(interval=>render({...organ,mode:'hit'},{sampleRate,key:60+interval}),sampleRate)
})

// One oscillator on each side, with different overtone envelopes.
// Both share the pitch sweep. They can look like a single moving
// peak even when their interference is audible in both channels.
function pair(seconds,fundamental,spacing,motion,depth,orders,{sampleRate = 16000, swell = false} = {}) {
  const sin = x => Math.sin(2*Math.PI*x)
  compare(interval=>{
    const scale = 2**(interval/12)
    const left = new Float32Array(sampleRate*seconds), right = left.slice()
    for (let i = 0; i < left.length; ++i) {
      const t = i/sampleRate
      const envelope = .08*(1-Math.exp(-6*t))*(1-Math.exp(-5*(seconds-t)))
      for (const sign of [-1,1]) {
        const phase = scale*((fundamental+sign*spacing/2)*t+depth*sin(motion*t))
        let value = 0
        for (let h = 1; h <= orders; ++h) {
          const gain = swell ? (1+.47*sin((.11+.03*sign)*t+.48*h+.13*sign*h))/h**.73 :
            (1+.38*sin((.13+.025*sign)*t+.23*h))/h
          const angle = swell ? .48*sign : .071
          value += gain*sin(h*phase+.19*h*sign+angle*h*h)
        }
        left[i] += envelope*(1+.32*sign)*value
        right[i] += envelope*(1-.32*sign)*value
      }
    }
    return [left,right]
  },sampleRate)
}

test('a sparse pad can resolve two voices from a single overtone', () => {
  pair(11,148,.28,.87,.025,2)
})

test('a swelling overtone can briefly outweigh the two fundamentals', () => {
  pair(7,148,.335,.91,.025,2,{swell:true})
})

test('a moving pair keeps both siren pitches through a deep sweep', () => {
  pair(6,354,1.48,.19,2.12,6)
})

test('two moving pipes keep their beat even when stationary peaks suggest another tuning', () => {
  pair(5,263.2,1.08,.54,.48,6,{sampleRate:44100})
})

test('a thirty second drone keeps its detuning across analysis blocks', () => {
  pair(30,191,.23,.9,.09,8)
})

// The overtones of a moving stereo pad need not share a pan position
// or a fixed phase offset. Compare against fresh oscillator renders,
// preserving the timing of the filter movement at each key.
function shimmer(seconds,hz,spacing,rate,depth,count) {
  const sampleRate = 16000
  const sin = x => Math.sin(2*Math.PI*x)
  compare(interval=>{
    const scale = 2**(interval/12)
    const left = new Float32Array(sampleRate*seconds), right = left.slice()
    for (const sign of [-1,1]) {
      for (let h = 1; h <= count; ++h) {
        const pan = .46*sign+.22*sin(.315*h+.11*sign)
        const a = Math.sqrt(1-pan), b = Math.sqrt(1+pan)
        for (let i = 0; i < left.length; ++i) {
          const t = i/sampleRate
          const bend = depth*(sin(rate*t+.18*sign)-sin(.18*sign))
          const phase = h*scale*((hz+sign*spacing/2)*t+bend)
          const amplitude = .06*(1-Math.exp(-5*t))*(1-Math.exp(-6*(seconds-t)))
          const gain = (1+.39*sin(.137*t+sign*.081*h))/h**.87
          const value = amplitude*gain*sin(phase+.17*h*sign+.047*sin(.61*t+.11*h*sign))
          left[i] += a*value
          right[i] += b*value
        }
      }
    }
    return [left,right]
  },sampleRate)
}

test('the overtones of two voices can move through different stereo filters', () => {
  shimmer(11,236,1.29,.42,.31,8)
})

test('a bass pad keeps its slow beat when its upper partials spread across the image', () => {
  shimmer(18,103,.62,1.37,.119,14)
})
