// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict'
import test from 'node:test'
import {fit, presets, readPreset, render, vstPreset} from '../index.mjs'
import {measure} from '../quality/measure.mjs'
import {source} from '../quality/sources.mjs'

for (const [name,limit] of [['sleet',.27],['cloth',.69]]) {
  test(name+' keeps fast changes in level between contacts', () => {
    const sampleRate = 48000
    const input = source(name,sampleRate)
    const patch = fit(input,sampleRate,{quality:'detailed'})
    for (const seed of [1,321121,18927325]) {
      const output = render({...patch,mode:'hit',seed},{sampleRate})
      const score = measure(input,output,sampleRate,2)
      assert.ok(score.spectrum < limit && score.level5 < (seed === 1 ? .05 : .07),
        JSON.stringify({seed,...score}))
    }
  })
}

test('the scrape between metal contacts survives a fit and a preset round trip', () => {
  const sampleRate = 48000
  const source = presets.find(p=>p.name === 'Bolt latch')
  const input = render(source,{sampleRate})
  const fitted = fit(input,sampleRate,{quality:'detailed',mode:'hit',root:60})
  const patch = readPreset(vstPreset(fitted))
  for (const seed of [1,17453,615166]) {
    const output = render({...patch,seed},{sampleRate})
    const score = measure(input,output,sampleRate,2)
    assert.ok(score.spectrum < .24 && score.bands < .11 && score.level5 < .05 && score.image < .04,
      JSON.stringify(score))
  }
})

// Make an independent stereo impact. A low shell and a spray of
// high-frequency noise start together, then decay at different rates.
function impact(rate,seconds,decay,body) {
  let state = 84409
  const random = () => (state = (Math.imul(state,1664525)+1013904223)>>>0) / 2147483648-1
  const l = new Float32Array(Math.round(rate*seconds)), r = l.slice()
  let prev = 0
  for (let i = 0; i < l.length; ++i) {
    const t = i/rate
    const ring = body*Math.exp(-18*t)*Math.sin(2*Math.PI*(192*t-.37*Math.exp(-70*t)))
    const noise = random()
    const spray = .14*Math.exp(-decay*t)
    l[i] = ring+spray*(noise-prev+.28*random())
    r[i] = ring+spray*(.77*(noise-prev)+.39*random())
    prev = noise
  }
  return [l,r]
}

for (const [name,sampleRate,seconds,decay,body,limit] of [
  ['short brush',24000,.086,9,.022,.38],
  ['snare',32000,.45,9,.18,.31],
  ['closed hat',44100,.26,24,0,.44],
  ['open hat',32000,1.4,3,0,.48],
]) {
  test(name+' keeps its attack and decay across noise seeds', () => {
    const input = impact(sampleRate,seconds,decay,body)
    const fitted = fit(input,sampleRate,{quality:'detailed',mode:'hit',root:60})
    const patch = readPreset(vstPreset(fitted))
    for (const seed of [17077,53093,3536667]) {
      const output = render({...patch,seed},{sampleRate})
      const score = measure(input,output,sampleRate,2)
      assert.ok(score.spectrum < limit && score.bands < .17 && score.level5 < .075,
        JSON.stringify(score))
    }
  })
}
