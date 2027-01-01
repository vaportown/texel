// SPDX-License-Identifier: MIT
import {test} from 'node:test'
import assert from 'node:assert/strict'
import * as texel from '../index.mjs'
const {bounce, design, encodeWav, readWav, render} = texel

test('a bounce follows Time and continues through the release and the last echo', () => {
  const sampleRate = 24000
  const sound = design({duration:.3, root:69, mode:'note',
    tones:[[[0,440,.8],[1,440,.8]]],
    controls:{time:.75,release:.6,delay:.9,echo:.7,feedback:.63,space:.17,size:.48}})
  const out = bounce(sound,{sampleRate})
  assert.ok(out[0].length > 3*sampleRate && out[0].length < 25*sampleRate)
  const expected = render(sound,{sampleRate,seconds:out[0].length/sampleRate,gate:.6})
  for (const [side,x] of out.entries()) {
    assert.deepEqual(x,expected[side])
    assert.ok(x.subarray(sampleRate*2).some(v=>Math.abs(v) > .0001))
    assert.ok(Math.abs(x.at(-1)) < .00001)
  }
})

test('a wet-only delay can start in silence, even after the key has lifted', () => {
  const sound = design({duration:.15, mode:'note',
    tones:[[[0,200,.7],[1,200,.7]]], controls:{delay:1,echo:1,feedback:0}})
  const [x] = bounce(sound,{gate:.06})
  assert.ok(x.subarray(0,24000).every(v => v === 0))
  assert.ok(x.subarray(24000).some(v => Math.abs(v) > .01))
  for (const gate of [0,-1,NaN,Infinity,151]) assert.throws(()=>bounce(sound,{gate}))
  assert.throws(()=>bounce(sound,{gate:61,sampleRate:384000}))
})

test('a dry one-shot plays the whole hit, independent of note length', () => {
  const sound = design({duration:.32,mode:'hit',controls:{time:.25},
    tones:[[[0,320,.9],[1,320,.9]]]})
  assert.deepEqual(bounce(sound,{gate:.02}),render(sound,{seconds:.16}))
})

test('an omitted gate follows key speed through a late attack without retiming a texture', () => {
  const patch = design({mode:'note',duration:1,root:60,controls:{loop:0,keyTime:1},
    envelope:[[0,0],[.72,0],[.76,.1],[1,.1]],tones:[[[0,440,1],[1,440,1]]]})
  for (const [key,seconds] of [[48,2],[72,.5],[24,4],[96,.25]]) {
    const [audio] = bounce(patch,{key})
    assert.equal(audio.length,seconds*48000)
    assert.ok(audio.some(v => Math.abs(v) > .01))
    assert.deepEqual(audio,render(patch,{key,seconds})[0])
  }
  const [short] = bounce(patch,{key:48,gate:.5})
  assert.equal(short.length,24000)
  assert.ok(!short.some(Boolean))
  const texture = {...patch,mode:'texture'}
  assert.deepEqual(bounce(texture,{key:48}),bounce(texture,{key:48,gate:1}))
  for (const gate of [null,'1',NaN]) assert.throws(()=>bounce(patch,{gate}))
})

test('PCM24 and float32 exports preserve quiet signals and channel order', () => {
  const l = Float32Array.from({length:4096},(_,i) => Math.sin(.017*i)*.000004)
  const r = Float32Array.from(l,(_,i) => .95*Math.cos(.019*i))
  for (const format of ['pcm24','float32']) {
    const bytes = Buffer.from(encodeWav([l,r],48000,{format}))
    assert.equal(bytes.readUInt16LE(34),format === 'pcm24' ? 24 : 32)
    if (format === 'float32') {
      assert.equal(bytes.toString('ascii',38,42),'fact')
      assert.equal(bytes.readUInt32LE(46),l.length)
    }
    const {channels} = readWav(bytes)
    for (const [ch,ref] of [l,r].entries()) {
      const tolerance = format === 'pcm24' ? 2**-24 : 0
      assert.ok(channels[ch].every((v,i) => Math.abs(v-ref[i]) <= tolerance))
    }
  }
  assert.deepEqual(encodeWav([l,r]),encodeWav([l,r],48000,{format:'pcm16'}))
  assert.throws(()=>encodeWav([l,r],48000,{format:'unknown'}))
})

test('extensible WAV validates the entire subformat and reads left-aligned PCM', () => {
  const samples = new Float32Array(2048).fill(-.375)
  const wave = Buffer.alloc(68+8*samples.length)
  Buffer.from(encodeWav([samples,samples])).copy(wave,0,0,36)
  wave.writeUInt32LE(wave.length-8,4)
  wave.writeUInt32LE(40,16)
  wave.writeUInt16LE(0xfffe,20)
  wave.writeUInt32LE(48000*8,28)
  wave.writeUInt16LE(8,32)
  wave.writeUInt16LE(32,34)
  wave.writeUInt16LE(22,36)
  wave.writeUInt16LE(24,38)
  wave.writeUInt32LE(3,40)
  Buffer.from('0100000000001000800000aa00389b71','hex').copy(wave,44)
  wave.write('data',60)
  wave.writeUInt32LE(wave.length-68,64)
  for (let i = 68; i < wave.length; i += 4) wave.writeInt32LE(-.375*2**31,i)
  assert.deepEqual(readWav(wave).channels,[samples,samples])
  for (const [at,value] of [[36,20],[38,33],[40,1],[44,7],[47,2],[57,0]]) {
    const bad = Buffer.from(wave)
    bad[at] = value
    assert.throws(()=>readWav(bad))
  }
  wave[44] = 3
  wave[38] = 32
  for (let i = 68; i < wave.length; i += 4) wave.writeFloatLE(-.375,i)
  assert.deepEqual(readWav(wave).channels,[samples,samples])
})
