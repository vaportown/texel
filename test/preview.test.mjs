// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict'
import test from 'node:test'
import {comparison} from '../web/preview.mjs'

const clip = () => ({original:[new Float32Array(800)], fitted:[new Float32Array(800)],sampleRate:8000})

function setup(resume = async () => {}) {
  const sources = [], levels = [], changes = [], errors = []
  globalThis.matchMedia = () => ({matches:true})
  globalThis.cancelAnimationFrame = () => {}
  globalThis.AudioContext = class {
    currentTime = 1
    resume = resume
    createBuffer(count,n,rate) { return {duration:n/rate,copyToChannel() {}} }
    createBufferSource() {
      const node = {
        connect() {},
        start(t) {
          if (sources[1] === this) throw Error('Device disconnected')
          this.begin = t
        },
        stop() {
          if (!this.begin) throw Error('Stopped before start')
          this.stopped = true
        },
        disconnect() { this.closed = true },
      }
      sources.push(node)
      return node
    }
    createGain() {
      const gain = {value:0,cancelScheduledValues(){},setValueAtTime(){},
        linearRampToValueAtTime(v,t) {this.value = v; this.time = t}}
      const level = {gain,connect() {},disconnect() {this.closed = true}}
      levels.push(level)
      return level
    }
  }
  const player = comparison({onChange:value=>changes.push(value),onError:e=>errors.push(e.message),onPosition(){}})
  return {player,sources,levels,changes,errors}
}

test('a failed second start disconnects both sides and leaves comparison usable',async () => {
  const {player,sources,levels,changes,errors} = setup()
  await player.toggle(0,clip)
  assert.deepEqual(errors,['Device disconnected'])
  assert.deepEqual(changes,[0,-1])
  assert.ok(sources[0].stopped && !sources[1].stopped)
  assert.ok([...sources,...levels].every(x=>x.closed))
  await player.toggle(1,clip)
  assert.equal(sources[2].begin,sources[3].begin)
  await player.toggle(0,clip)
  assert.equal(sources.length,4)
  assert.equal(levels[2].gain.time,levels[3].gain.time)
  assert.equal(levels[2].gain.value,1)
  assert.equal(levels[3].gain.value,0)
  sources[2].onended()
  assert.deepEqual(changes,[0,-1,1,0,-1])
  assert.ok([...sources,...levels].every(x=>x.closed))
})

test('a dismissed selection cannot play when the device becomes available',async () => {
  const pending = Promise.withResolvers()
  const {player,sources,changes,errors} = setup(()=>pending.promise)
  const request = player.toggle(0,clip)
  player.stop()
  pending.resolve()
  await request
  assert.deepEqual(changes,[0,-1])
  assert.equal(sources.length,0)
  assert.deepEqual(errors,[])
})
