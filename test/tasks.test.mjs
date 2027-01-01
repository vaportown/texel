// SPDX-License-Identifier: MIT
import {test} from 'node:test'
import assert from 'node:assert/strict'
import * as texel from '../index.mjs'

const channel = Float32Array.from({length:1600},(_,i)=>Math.sin(i*.31))
const workerURL = new URL('../src/texel-worker.js',import.meta.url)

// Use the same worker entry and message protocol as the standalone
// editor. Deliver messages after the call returns, including a late
// result queued before abort. Browser tests exercise worker startup.
globalThis.self = {}
await import(workerURL)
let count = 0
globalThis.Worker = class {
  constructor(url) {
    assert.equal(url.href,workerURL.href)
    ++count
  }
  postMessage(message) {
    const copy = structuredClone(message)
    queueMicrotask(() => {
      self.postMessage = (value,transfer) => {
        const data = structuredClone(value,{transfer})
        queueMicrotask(()=>this.onmessage?.({data}))
      }
      self.onmessage({data:copy})
    })
  }
  terminate() { --count }
}

test('fit reports stages and preserves the input, then export returns the offline bounce', async () => {
  const before = channel.slice()
  const stages = []
  const p = await texel.fitAsync([channel],16000,{quality:'detailed',onProgress:s=>stages.push(s)})
  assert.equal(count,0)
  assert.deepEqual(stages,['analysis','training','comparison'])
  assert.deepEqual(channel,before)
  assert.deepEqual(p,texel.fit([channel],16000,{quality:'detailed'}))
  const bytes = await texel.exportWav(p,{workerURL,sampleRate:32000,key:40})
  const expected = texel.encodeWav(texel.bounce(p,{sampleRate:32000,key:40}),32000,{format:'pcm24'})
  assert.deepEqual(bytes,expected)
  assert.equal(count,0)
})

test('abort, malformed audio, and observer failure dispose the worker exactly once', async () => {
  const e = new Error('Stopped')
  const control = new AbortController()
  const stages = []
  await assert.rejects(texel.fitAsync([channel],16000,{signal:control.signal,
    onProgress:s=>{ stages.push(s); control.abort(e) }}),e)
  assert.deepEqual(stages,['analysis'])
  await assert.rejects(texel.exportWav(texel.presets[0],{signal:control.signal}),e)
  await assert.rejects(texel.fitAsync([],16000),/channels/)
  await assert.rejects(texel.fitAsync([channel],16000,{onProgress(){throw e}}),e)
  await assert.rejects(texel.fitAsync([channel],16000,{name:()=>true}))
  await assert.rejects(texel.exportWav(texel.presets[1],{format:'bad'}),/pcm16/)
  assert.equal(count,0)
})

test('fractional key mapping leaves the comparison at the recorded pitch',async () => {
  const options = {quality:'detailed',mode:'note'}
  const a = await texel.fitWithPreview([channel],16000,{...options,root:60})
  const b = await texel.fitWithPreview([channel],16000,{...options,root:60.375})
  assert.equal(b.patch.root,60.375)
  assert.ok(b.fitted.every((ch,i)=>ch.every((v,j)=>v === a.fitted[i][j])))
})

test('fit previews compare every frame at equal RMS and retain the playable mode', async () => {
  const signal = Float32Array.from({length:19200},(_,i)=>.018*Math.sin(i*.114)*(i<13700 ? .38 : 1))
  const saved = signal.slice()
  const energy = pair => {
    let power = 0
    for (const x of pair) for (const v of x) {
      assert.ok(Math.abs(v)<=.850001)
      power += v*v
    }
    return power
  }
  for (const quality of ['compact','detailed']) {
    const channels = quality==='compact' ? [signal] : [signal,signal.map(v=>-v*.5)]
    const {patch, original, fitted, sampleRate} = await texel.fitWithPreview(channels,16000,{quality,mode:'note'})
    assert.deepEqual(signal,saved)
    assert.equal(sampleRate,16000)
    assert.equal(patch.mode,'note')
    assert.deepEqual(patch,texel.fit(channels,sampleRate,{quality,mode:'note'}))
    assert.ok(Math.abs(energy(original)/energy(fitted)-1)<1e-6)
    const expected = texel.render({...patch,mode:'hit'},{sampleRate,seconds:1.2})
    const gain = Math.sqrt(energy(fitted)/energy(expected))
    for (let i = 0; i < 2; ++i) {
      assert.equal(original[i].length,signal.length)
      assert.equal(fitted[i].length,signal.length)
      assert.ok(fitted[i].every((v,j)=>Math.abs(v-gain*expected[i][j])<1e-6))
    }
    const scale = quality==='compact' ? 1 : -.5
    assert.ok(original[1].every((v,j)=>Math.abs(v-scale*original[0][j])<1e-6))
  }
  const stopped = AbortSignal.abort()
  await assert.rejects(texel.fitWithPreview([channel],16000,{signal:stopped}),{name:'AbortError'})
  assert.equal(count,0)
})
