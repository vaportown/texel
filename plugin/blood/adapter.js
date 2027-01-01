// SPDX-License-Identifier: MIT
// One module and one scratch tile per WebKit view. The editor remains
// responsible for physical pointer capture, keyboard focus, and VST gestures.
import '../../web/editor.js'

function mount() {
  const bytes = Uint8Array.from(atob(TEXEL_DIALS), c => c.charCodeAt(0))
  const api = new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports
  api.__wasm_call_ctors?.()
  const size = 144, count = size * size
  const polar = api.blood_alloc(count * 8, 16) >>> 0
  const pixels = api.blood_alloc(count * 4, 16) >>> 0
  if (!polar || !pixels || !api.dial_geometry(polar, 2 * count)) throw Error('Cannot prepare dials.')
  const frames = new WeakMap()
  return {
    turn(id, start, delta, fine) {
      const value = api.dial_turn(id, start, delta, +fine)
      return value < 0 ? start : value
    },
    draw(input, id, value, held) {
      if (input.closest('.rack').hidden) return
      let frame = frames.get(input)
      if (frame && frame.value === value && frame.held === held) return
      if (!api.dial_paint(id, value, +held, polar, 2 * count, pixels, count)) return
      if (!frame) {
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = size
        canvas.setAttribute('aria-hidden', 'true')
        canvas.style.pointerEvents = 'none'
        const context = canvas.getContext('2d')
        if (!context) return
        const dial = input.parentElement
        dial.querySelector('svg').remove()
        dial.querySelector('.disc').remove()
        input.before(canvas)
        frame = {context}
        frames.set(input, frame)
      }
      // A Wasm allocation can replace the memory buffer.
      const rgba = new Uint8ClampedArray(api.memory.buffer, pixels, count * 4)
      frame.context.putImageData(new ImageData(rgba, size, size), 0, 0)
      frame.value = value
      frame.held = held
    },
  }
}

const editor = document.querySelector('texel-editor')
// A host can disable WebAssembly. Keep the browser dials in that case.
try {
  editor.dials = mount()
} catch {
  console.warn('Texel could not start WebAssembly. Using the browser dials.')
}
if (editor.dials) editor.paint()
