// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict'
import test from 'node:test'
import {createEngine, createTexel, encodePatch, extendPatch, presets, createMovementEngine,
  movementExample, prepareMovement, fitInstrument, prepareInstrument, createInstrumentEngine} from '../index.mjs'
import {packDetail} from '../src/detail.mjs'

const rate = 48000
globalThis.sampleRate = rate
let Processor
globalThis.AudioWorkletProcessor = class {
  port = {postMessage: message => this.receive(message), close() {}}
}
globalThis.registerProcessor = (name, handler) => { Processor = handler }
await import('../src/texel-worklet.js')

class Node {
  constructor(context, name, {processorOptions}) {
    this.options = structuredClone(processorOptions)
    this.processor = new Processor({processorOptions})
    this.messages = []
    this.responses = []
    this.processor.receive = value => this.responses.push(value)
    this.port = {
      postMessage: (message, transfer) => {
        const sent = structuredClone(message, {transfer})
        this.messages.push({sent,transferred:transfer?.length})
        this.processor.port.onmessage({data: sent})
      },
      close() {},
    }
  }
  connect() {}
  disconnect() {}
  audio() {
    const pair = [new Float32Array(128),new Float32Array(128)]
    assert.equal(this.processor.process([],[pair]),true)
    return pair
  }
  deliver() {
    for (const data of this.responses.splice(0)) this.port.onmessage?.({data})
  }
}
globalThis.AudioWorkletNode = Node
const context = {audioWorklet:{addModule:async () => {}}}

test('the player starts keyboard and movement voices with the imported track controls', async () => {
  const tone = Float32Array.from({length:12000},(_,i)=>.2*Math.sin(i*.11))
  const keys = fitInstrument([{channels:[tone],sampleRate:24000,key:60,velocity:110}],{method:'sample'})
  const controls = {color:.11,motion:.83}
  const ctx = {...context,sampleRate:rate}
  for (const [plan, create] of [[prepareMovement(movementExample(4)),createMovementEngine],
    [prepareInstrument(keys),createInstrumentEngine]]) {
    const live = await createTexel(ctx,{plan,controls,note:{key:60}})
    const reference = create(plan,rate,controls)
    reference.on(60,1)
    const expected = [new Float32Array(128),new Float32Array(128)]
    for (let i=0;i<50;i++) {
      reference.process(...expected)
      const actual = live.node.audio()
      assert(actual.every((c,k)=>c.every((v,n)=>v===expected[k][n])), 'Different output in block '+i)
    }
    live.dispose()
    await assert.rejects(createTexel(ctx,{plan,controls:{color:1.1}}),/control|Color|performance/)
  }
})

const detailed = {...extendPatch(presets[2]),mode:'note',root:69,release:0,neural:.21,
  detail:packDetail([[0,.1],[1,.08]],[[[0,440,.5,.5,0,.3],[1,441,.5,.4,0,0]]],[])}

test('worklet receives one binary state, applies expression, and rejects a corrupt replacement', async () => {
  const live = await createTexel(context,{patch:detailed,note:{key:69,id:7}})
  const {node} = live
  assert.deepEqual(node.options.state,encodePatch(detailed))
  assert.ok(!node.options.patch)
  const ref = createEngine(detailed)
  ref.on(69,1,7)
  function compare() {
    const pair = [new Float32Array(128),new Float32Array(128)]
    ref.process(...pair)
    assert.deepEqual(node.audio(),pair)
  }
  compare()
  for (const synth of [live,ref]) {
    synth.bend(.8,7)
    synth.pressure(.65,7)
    synth.wheel(.5)
    synth.pedal(true)
    synth.off(69,7)
  }
  for (let i = 0; i < 12; ++i) compare()
  const bad = encodePatch(detailed)
  bad[650] ^= 91
  node.port.postMessage({type:'setPatch',args:[bad],revision:200})
  node.port.postMessage({type:'set',args:[10,Infinity],revision:201})
  node.port.postMessage(null)
  compare()
  assert.equal(ref.active(),true)
  for (const synth of [live,ref]) {
    synth.setPatch(presets[0])
    synth.on(60)
  }
  assert.deepEqual(node.messages.at(-2).sent.args[0],encodePatch(presets[0]))
  assert.equal(node.messages.at(-2).transferred,1)
  compare()
  assert.throws(() => live.bend(85))
  live.dispose()
  assert.ok(!node.processor.process([],[]))
})

test('a key-up arriving after the final frame cannot hide the idle event', async () => {
  let idle = 0
  const live = await createTexel(context,{patch:{...presets[0],duration:.04},onIdle:()=>++idle})
  const {node} = live
  live.on(60)
  for (let i = 0; i < 32; i++) node.audio()
  live.off(60)
  live.wheel(.2)
  node.deliver()
  assert.equal(idle,1)
  live.on(60)
  for (let i = 0; i < 32; i++) node.audio()
  live.on(62)
  node.deliver()
  assert.equal(idle,1)
  live.dispose()
})
