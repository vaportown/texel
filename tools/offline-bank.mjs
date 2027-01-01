// SPDX-License-Identifier: MIT
// Loaded in place of src/presets.mjs only by the single-file build.
// Use the VST3 bank's binary representation. Keep unopened patches packed.
import {decodePatch,maxPatchBytes} from '../src/patch.mjs'
import {unbase64} from '../src/detail.mjs'

export const catalog = Object.freeze(__TEXEL_CATALOG__.map(item=>Object.freeze(item)))
export const presets = []
for (const state of __TEXEL_STATES__) {
  let patch
  Object.defineProperty(presets,presets.length,{enumerable:true,get() {
    if (!patch) {
      patch = decodePatch(unbase64(state,maxPatchBytes))
      for (const value of Object.values(patch.model)) if (Array.isArray(value)) Object.freeze(value)
      Object.freeze(patch.model)
      Object.freeze(patch)
    }
    return patch
  }})
}
Object.freeze(presets)
