// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict'
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {movementCatalog, movementExample, performancePreset, presets, readPerformancePreset, readPreset, vstPreset} from '../index.mjs'

const dir = process.argv[2] || 'dist/Presets'
mkdirSync(dir, {recursive: true})
for (const p of presets) {
  const path = join(dir, p.name + '.vstpreset')
  writeFileSync(path, vstPreset(p))
  assert.deepEqual(readPreset(readFileSync(path)), p)
}
for (const i of movementCatalog.keys()) {
  const file = movementExample(i)
  const path = join(dir, file.name + '.vstpreset')
  writeFileSync(path, performancePreset(file))
  assert.deepEqual(readPerformancePreset(readFileSync(path)), file)
}
console.log('Wrote', presets.length + movementCatalog.length, 'VST3 presets to', dir)
