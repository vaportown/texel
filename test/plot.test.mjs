// SPDX-License-Identifier: MIT
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {design, presets} from '../index.mjs'
import {plot} from '../src/plot.mjs'

test('the display follows the carrier and its harmonic when the base is muted', () => {
  const patch = design({tones:[
    [[0,64,0],[1,512,0]],
    {harmonic:4,points:[[0,.5],[1,.5]]},
  ]})
  const data = plot(patch.detail)
  assert.equal(data.tones,2)
  assert.equal(data.bands,0)
  const peak = i => data.pitched.map(row => row.at(i)).indexOf(data.peak)
  assert.equal(peak(0),8)
  assert.equal(peak(-1),14)
})

test('a contact between columns appears at the right time and leaves the rest silent', () => {
  const patch = design({duration:15,envelope:[[0,0],[.713,0],[.7131,.11],[.7132,0],[1,0]],
    noise:[{low:2200,high:7200,points:[[0,.5],[1,.5]]}]})
  const data = plot(patch.detail)
  const column = Math.round(.7131*(data.diffuse[0].length-1))
  assert.ok(data.diffuse.some(r=>r[column]>0))
  for (const row of data.diffuse) assert.ok(row.every((v,i)=>i===column || !v))
  assert.ok(data.sustain[0] > .713 && data.sustain[1] < .7132)
})

test('all detailed presets have a drawable spectrum and a bounded sustain region', () => {
  for (const p of presets.slice(6)) {
    const {pitched,diffuse,sustain,peak} = plot(p.detail)
    assert.ok(Number.isFinite(peak) && peak > 0)
    const all = pitched.concat(diffuse)
    assert.ok(all.some(row => row.some(v => v > 0)),p.name)
    assert.ok(all.every(row => row.every(v => v >= 0 && v <= peak)),p.name)
    assert.ok(sustain[0] >= 0 && sustain[1] <= 1 && sustain[1] >= sustain[0],p.name)
  }
})
