// SPDX-License-Identifier: MIT
import {test} from 'node:test'
import assert from 'node:assert/strict'
import * as texel from '../index.mjs'

const {presets, catalog, readDesign, design, render, compactPatch, readPreset, vstPreset} = texel
const names = ['Porcelain','Copper plate','Reed','Glass organ','Shoreline','Static rain']
function measure(x) {
  let power = 0, peak = 0
  for (const side of x) for (const sample of side) {
    power += sample*sample
    peak = Math.max(peak,Math.abs(sample))
  }
  return {peak,rms:Math.sqrt(power/(2*x[0].length))}
}

test('the catalog preserves the first six positions and spans nine more families', () => {
  assert.deepEqual(catalog.slice(0,6).map(p => p.name),names)
  assert.deepEqual(presets.slice(0,6).map(p => p.version),names.map(()=>1))
  assert.ok(Object.isFrozen(presets) && Object.isFrozen(catalog))
  assert.equal(catalog.length,presets.length)
  assert.equal(catalog.length,60)
  assert.equal(new Set(catalog.map(p=>p.name)).size,catalog.length)
  for (const group of ['Originals','Pads','Keys','Bass and leads','Soundscapes','Foley','Drums','Effects',
    'Ensembles','Machines']) {
    assert.equal(catalog.filter(p => p.group === group).length,6,group)
  }
  assert.ok(catalog.every(p => Object.isFrozen(p) && /^[A-Z][A-Za-z0-9 ]{1,30}$/.test(p.name)))
})

test('each ensemble keeps the pitch of its sections editable after a VST3 save', () => {
  for (const [i,{name,group}] of catalog.entries()) {
    if (group !== 'Ensembles') continue
    const p = readPreset(vstPreset(presets[i]))
    const {tones} = readDesign(p)
    const carriers = new Set()
    for (const t of tones) if (t.harmonic) {
      carriers.add(t.carrier)
      assert.ok(Array.isArray(tones[t.carrier]),name)
    }
    assert.ok(carriers.size >= 3 && tones.length >= 80,name)
  }
})

test('each designed patch survives a host round trip and its compact model can play', () => {
  const details = new Set()
  for (let index = 6; index < catalog.length; ++index) {
    const p = presets[index]
    const {name,mode} = catalog[index]
    assert.equal(p.name,name)
    assert.equal(p.mode,mode)
    assert.ok(Object.isFrozen(p) && Object.isFrozen(p.model.weights))
    assert.ok(!details.has(p.detail),name)
    details.add(p.detail)
    assert.deepEqual(readPreset(vstPreset(p)),p)
    const q = compactPatch(p)
    const {peak,rms} = measure(render(q,{sampleRate:16000,seconds:Math.min(2,q.duration)}))
    assert.ok(rms > .0001 && peak < 1,[name,rms,peak].join())
    assert.equal(design(readDesign(p)).detail,p.detail)
  }
})

test('harmonic bass and lead presets share one pitch through bends and long sustains', () => {
  for (const name of ['Low current','Diode bass','Violet sync']) {
    const {tones} = readDesign(presets[catalog.findIndex(p => p.name === name)])
    assert.ok(tones.length >= 12 && Array.isArray(tones[0]))
    for (let i = 1; i < tones.length; ++i) assert.equal(tones[i].harmonic,i+1,name)
  }
})
