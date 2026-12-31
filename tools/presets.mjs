// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict'
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {presets, readPreset, vstPreset} from '../index.mjs'

const dir = process.argv[2] || 'dist/Presets'
mkdirSync(dir, {recursive: true})
for (const p of presets) {
  const path = join(dir, p.name + '.vstpreset')
  writeFileSync(path, vstPreset(p))
  assert.deepEqual(readPreset(readFileSync(path)), p)
}
console.log('Wrote', presets.length, 'VST3 presets to', dir)
