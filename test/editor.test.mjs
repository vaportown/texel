// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict'
import test from 'node:test'
import {setImmediate as flush} from 'node:timers/promises'
import {connectEditor, editStrike, presets} from '../index.mjs'

globalThis.window = new EventTarget()
globalThis.AudioWorkletNode = class {
  constructor(context) {
    context.nodes.push(this)
    this.port = {
      postMessage: m => context.events.push([m.type, ...m.args]),
      close: () => { this.closed = true },
    }
  }
  connect() {}
  disconnect() { this.disconnected = true }
}

function setup({resume, load} = {}) {
  const editor = new EventTarget()
  const events = [], nodes = [], errors = [], displays = []
  const context = {
    state:'suspended', destination:{}, nodes, events, resume:resume ?? (async () => {}),
    audioWorklet:{addModule:load ?? (async () => {})},
  }
  editor.stopKeys = () => {}
  editor.update = state => displays.push(state)
  const instrument = connectEditor(editor,{context,onError:e=>errors.push(e)})
  const send = (code,v,phase=1) => editor.dispatchEvent(new CustomEvent('texel-change',{detail:[code,v,phase]}))
  const strike = (hardness,damping,source=displays.at(-1).source) =>
    editor.dispatchEvent(new CustomEvent('texel-change',{detail:[11,hardness,1,damping,source]}))
  return {context,events,nodes,errors,displays,instrument,send,strike}
}

test('a chord and quick releases keep their order across a suspended first key',async () => {
  const consent = Promise.withResolvers()
  let requests = 0
  const {send,events,instrument} = setup({resume:() => ++requests === 1 ? consent.promise : Promise.resolve()})
  send(8,6)
  send(9,57)
  send(9,61)
  send(10,57)
  send(9,57)
  send(10,61)
  send(10,57)
  await flush()
  consent.resolve()
  await flush()
  assert.deepEqual(events.filter(([op])=>op==='on'||op==='off'),[
    ['on',57,1,57],['on',61,1,61],['off',57,57],['on',57,1,57],['off',61,61],['off',57,57],
  ])
  assert.equal(requests,1)
  await instrument.dispose()
})

test('on-screen velocity survives asynchronous loading and invalid values are ignored', async () => {
  const {send,events,instrument} = setup()
  for (const invalid of [0,1.2,NaN,'1',-.1]) send(9,60,invalid)
  send(9,60,.4)
  send(10,60)
  await flush()
  assert.deepEqual(events.filter(([op])=>op==='on'||op==='off'),[['on',60,.4,60],['off',60,60]])
  await instrument.dispose()
})

test('a worklet that finishes loading after permission failed cannot keep a connection open',async () => {
  const load = Promise.withResolvers()
  const {context,instrument,nodes,errors} = setup({
    resume:async () => { throw Error('No audio permission') },load:()=>load.promise,
  })
  await instrument.play()
  assert.equal(errors.length,1)
  assert.equal(instrument.playing,-1)
  load.resolve()
  await flush()
  assert.equal(nodes.filter(node=>!node.disconnected || !node.closed).length,0)
  context.resume = async () => {}
  await instrument.play()
  assert.equal(context.events.at(-1)[0],'on')
  assert.equal(nodes.filter(node=>!node.disconnected).length,1)
  await instrument.dispose()
  assert.ok(nodes.every(node=>node.disconnected))
})

test('stopping, replacing a program, and disconnecting invalidate queued audio',async () => {
  const consent = Promise.withResolvers()
  const {context,instrument,send,nodes,events} = setup({resume:()=>consent.promise})
  send(9,65)
  send(8,20)
  instrument.stop()
  context.resume = async () => {}
  await instrument.play()
  consent.resolve()
  await flush()
  assert.deepEqual(events.filter(([op])=>op==='on'),[['on',presets[20].root,1,128]])
  const interrupted = instrument.play(46)
  await instrument.dispose()
  await interrupted
  assert.equal(events.filter(([op])=>op==='on').length,1)
  assert.ok(nodes.every(node=>node.disconnected))
})

test('a control edit promotes an original patch only for an extended parameter',async () => {
  const {instrument,send} = setup()
  send(4,.6)
  send(15,.2)
  send(36,.2,0)
  send(44,.2)
  assert.equal(instrument.patch.version,1)
  send(36,.25)
  const p = instrument.patch
  assert.equal(p.version,2)
  assert.equal(p.detail,null)
  assert.equal(p.time,Math.fround(.6))
  assert.equal(p.space,.25)
  assert.equal(p.mode,presets[0].mode)
  assert.deepEqual(p.model,presets[0].model)
  await instrument.dispose()
})

test('strike edits retain the capture, stop voices and ignore a late message after recall',async () => {
  const {instrument,displays,send,strike,events} = setup()
  const drum = presets[36]
  instrument.load(drum)
  const source = displays.at(-1).source
  send(2,.375)
  const captured = instrument.patch
  await instrument.play()
  strike(0,.8)
  assert.equal(instrument.playing,-1)
  assert.deepEqual(instrument.patch,editStrike(captured,{hardness:0,damping:.8}))
  const soft = instrument.patch
  strike(1,0)
  assert.deepEqual(instrument.patch,editStrike(captured,{hardness:1}))
  strike(.5,0)
  assert.deepEqual(instrument.patch,captured)
  for (const args of [[1,NaN],[1,2],[-1,0],[.5,0,source-1]]) strike(...args)
  assert.deepEqual(instrument.patch,captured)
  send(7,.5)
  strike(.2,0)
  assert.equal(instrument.patch.detail,captured.detail)
  instrument.load(soft)
  assert.equal(displays.at(-1).hardness,.5)
  assert.equal(displays.at(-1).damping,0)
  assert.equal(displays.at(-1).captured,soft.detail)
  const count = events.length
  strike(1,0,source)
  assert.equal(events.length,count)
  assert.deepEqual(instrument.patch,soft)
  await instrument.dispose()
})
