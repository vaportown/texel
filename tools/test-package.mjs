// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict'
import {execFileSync, spawnSync} from 'node:child_process'
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {readWav, validatePatch, readPreset, presets} from '../index.mjs'

const cwd = mkdtempSync(join(tmpdir(), 'texel-install-'))
const read = file => readFileSync(join(cwd,file))
const command = (bin, ...args) => execFileSync(bin, args, {cwd, encoding: 'utf8'})
try {
  let file = process.argv[2]
  if (!file) {
    const [packed] = JSON.parse(execFileSync('npm', ['pack','--json','--ignore-scripts','--pack-destination',cwd]))
    const files = packed.files.map(f => f.path)
    for (const name of ['index.d.mts', 'cli.mjs', 'web/editor.js', 'src/texel-worker.js', 'src/texel-worklet.js',
      'src/wasm.mjs', 'LICENSE']) assert.ok(files.includes(name), name)
    for (const path of files) assert.match(path, /^(?:LICENSE|README\.md|package\.json|index\.d\.mts|(?:cli|index)\.mjs|web\/editor\.js|src\/[\w-]+\.m?js)$/)
    file = join(cwd, packed.filename)
  }
  writeFileSync(join(cwd,'package.json'), '{"private":true,"type":"module"}')
  command('npm','install','--offline','--ignore-scripts','--no-audit','--no-fund',resolve(file))
  command(process.execPath, '--input-type=module', '-e', `
    import {presets, render} from '@vaportown/texel'
    for (const name of ['editor','worker','worklet']) import.meta.resolve('@vaportown/texel/' + name)
    if (!render(presets[0])[0].some(x => x !== 0)) throw Error('Silent output.')
  `)
  const bin = join(cwd, 'node_modules/.bin/texel')
  const cli = (...args) => command(bin, ...args)
  assert.equal(cli('presets').trim().split('\n').length, presets.length)
  cli('render','Porcelain','cup.wav','--seconds','.8')
  assert.equal(readWav(read('cup.wav')).duration, .8)
  cli('fit','cup.wav','cup.texel.json','--name','Cup','--start','0.1','--seconds','0.4','--root','61','--mode','hit')
  const patch = validatePatch(JSON.parse(read('cup.texel.json')))
  assert.equal(patch.name, 'Cup')
  assert.equal(patch.duration, Math.fround(.4))
  assert.equal(patch.root, 61)
  cli('preset','cup.texel.json','Cup.vstpreset')
  assert.deepEqual(readPreset(read('Cup.vstpreset')), patch)
  cli('render','Cup.vstpreset','new.wav','--key','64')
  assert.ok(readWav(read('new.wav')).channels[0].some(v => v > .001))
  const before = read('new.wav')
  for (const args of [['render','Reed','new.wav'], ['render','Reed','x.wav','--key','128'],
    ['render','Reed','y.wav','--seconds','NaN'], ['fit','cup.wav','cup.json','--mode','vocal']]) {
    const result = spawnSync(bin,args,{cwd})
    assert.equal(result.status, 1)
  }
  assert.deepEqual(read('new.wav'), before)
  console.log('Installed package, exports, and CLI round trip passed.')
} finally { rmSync(cwd, {recursive: true, force: true}) }
