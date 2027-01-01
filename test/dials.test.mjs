// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import test from 'node:test'
import {parameters} from '../src/patch.mjs'

test('the embedded Blood module paints patch controls and rejects invalid frames', () => {
  const bytes = readFileSync(new URL('../plugin/blood/dials.wasm',import.meta.url))
  const module = new WebAssembly.Module(bytes)
  assert.deepEqual(WebAssembly.Module.imports(module), [])
  const api = new WebAssembly.Instance(module).exports
  api.__wasm_call_ctors?.()
  const n = 144 * 144, polar = api.blood_alloc(n * 8, 16), frame = api.blood_alloc(n * 4, 16)
  const paint = (id, value, length = n) => api.dial_paint(id, value, 0, polar, n * 2, frame, length)
  assert.equal(api.dial_geometry(polar, n * 2 - 1), 0)
  assert.equal(api.dial_geometry(polar, n * 2), 1)
  const buffer = new Uint32Array(api.memory.buffer, frame, n)
  buffer.fill(1234)
  for (const value of [NaN, Infinity, -1, 1.001]) assert.equal(paint(0, value), 0)
  assert.equal(paint(2, .5, n - 1), 0)
  assert.equal(paint(-1, .5), 0)
  assert.equal(paint(parameters.length, .5), 0)
  assert.equal(paint(parameters.indexOf('mode'), .5), 0)
  assert.ok(buffer.every(word => word === 1234))
  for (const [id, name] of parameters.entries()) {
    if (name === 'mode') continue
    assert.equal(paint(id, 0), 1, name)
    const low = buffer.slice()
    assert.equal(paint(id, 1), 1, name)
    assert.ok(buffer.some((word,i) => word !== low[i]), name)
  }
})
