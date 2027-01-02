// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict'
import {execFileSync, spawnSync} from 'node:child_process'
import {existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {encodeWav, fitNoiseLayer, readWav, render, validatePatch, readPreset, presets} from '../index.mjs'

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
    for (const path of files) assert.match(path, /^(?:LICENSE|README\.md|package\.json|index\.d\.mts|(?:cli|index)\.mjs|web\/editor\.js|src\/(?:bank\/)?[\w-]+\.m?js)$/)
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
  assert.equal(cli('movements').trim().split('\n').length,12)
  cli('preset','Metal pulse','pulse.vstpreset')
  cli('preset','pulse.vstpreset','playable.json')
  assert.equal(JSON.parse(read('playable.json')).format,'TXM1')
  // A host can write an Info chunk before the component.
  const preset = read('pulse.vstpreset')
  const table = Number(preset.readBigUInt64LE(40))
  const info = Buffer.from('<metadata/>')
  const out = Buffer.concat([preset.subarray(0,48),info,preset.subarray(48),Buffer.alloc(20)])
  const list = table+info.length
  out.writeBigUInt64LE(BigInt(list),40)
  out.writeUInt32LE(2,list+4)
  out.writeBigUInt64LE(BigInt(48+info.length),list+12)
  out.write('Info',list+28,'ascii')
  out.writeBigUInt64LE(48n,list+32)
  out.writeBigUInt64LE(BigInt(info.length),list+40)
  writeFileSync(join(cwd,'host.vstpreset'),out)
  cli('preset','host.vstpreset','host.json')
  assert.deepEqual(read('host.json'),read('playable.json'))
  cli('render','playable.json','pulse.wav','--seconds','1.2')
  assert(readWav(read('pulse.wav')).channels[0].some(x=>Math.abs(x)>.01))
  cli('render','Porcelain','cup.wav','--seconds','.8')
  assert.equal(readWav(read('cup.wav')).duration, .8)
  assert.equal(read('cup.wav').readUInt16LE(34),24)
  cli('fit','cup.wav','cup.texel.json','--name','Cup','--start','0.1','--seconds','0.4','--root','61','--mode','hit')
  const patch = validatePatch(JSON.parse(read('cup.texel.json')))
  assert.equal(patch.name, 'Cup')
  assert.equal(patch.version,2)
  assert.equal(patch.duration, Math.fround(.4))
  assert.equal(patch.root, 61)
  cli('preset','cup.texel.json','Cup.vstpreset')
  assert.deepEqual(readPreset(read('Cup.vstpreset')), patch)
  cli('render','Cup.vstpreset','new.wav','--key','64')
  assert.ok(readWav(read('new.wav')).channels[0].some(v => v > .001))
  cli('fit','cup.wav','compact.json','--quality','compact')
  assert.equal(validatePatch(JSON.parse(read('compact.json'))).version,1)
  cli('unpack','Violet sync','sync.design.json')
  cli('design','sync.design.json','lead.vstpreset')
  assert.deepEqual(readPreset(read('lead.vstpreset')),presets[22])
  cli('preset','lead.vstpreset','legacy.vstpreset','--compact')
  assert.equal(readPreset(read('legacy.vstpreset')).version,1)
  cli('render','lead.vstpreset','lead.wav','--format','float32','--rate','96000','--gate','.1')
  const lead = readWav(read('lead.wav'))
  assert.equal(lead.sampleRate,96000)
  assert.ok(lead.duration > 1)
  assert.equal(read('lead.wav').readUInt16LE(20),3)
  cli('noise','cup.wav','noise.vstpreset','--low','1600','--high','7000','--name','Dust','--guard','.3')
  assert.equal(readPreset(read('noise.vstpreset')).name,'Dust')
  const take = readWav(read('cup.wav')).channels
  const partial = take.map(x => x.map((v,i)=>i < 12000 ? 0 : v))
  writeFileSync(join(cwd,'mix.wav'),encodeWav(partial,48000,{format:'float32'}))
  const extra = fitNoiseLayer(take,partial,48000,{low:1600,high:7000})
  const against = ['--low','1600','--high','7000','--against','mix.wav']
  cli('noise','cup.wav','layer.vstpreset',...against)
  assert.deepEqual(readPreset(read('layer.vstpreset')),extra.patch)
  cli('noise','cup.wav','layer.wav',...against)
  const stems = render(extra.patch,{seconds:.8}).map(x=>x.map(v=>v*extra.gain))
  assert.deepEqual(readWav(read('layer.wav')).channels,stems)
  cli('noise','cup.wav','short.wav',...against,'--start','.1','--seconds','.2')
  assert.equal(readWav(read('short.wav')).duration,.2)
  // This band is available in the analysis but sits above the playback
  // filter cutoff at the original sample rate. The preset can play at 48 kHz.
  let state = 4
  const noise = Float32Array.from({length:16000},()=>{
    state = Math.imul(1664525,state)+1013904223|0
    return state/2**32
  })
  const half = noise.map(v=>v*.5)
  writeFileSync(join(cwd,'top.wav'),encodeWav([noise,noise],16000))
  writeFileSync(join(cwd,'half.wav'),encodeWav([half,half],16000))
  const range = ['--low','7800','--high','8000']
  for (const compare of [[],['--against','half.wav']]) {
    const result = spawnSync(bin,['noise','top.wav','silent.wav',...range,...compare],{cwd,encoding:'utf8'})
    assert.equal(result.status,1)
    assert.match(result.stderr,/higher sample rate/)
    assert.ok(!existsSync(join(cwd,'silent.wav')))
  }
  cli('noise','top.wav','top.vstpreset',...range,'--against','half.wav')
  assert.ok(render(readPreset(read('top.vstpreset')),{sampleRate:48000})[0].some(v=>Math.abs(v)>.01))
  cli('vocoder','cup.wav','air.vstpreset','--name','Air','--focus','mid')
  assert.equal(readPreset(read('air.vstpreset')).name,'Air')
  cli('vocode','air.vstpreset','lead.wav','shaped.wav','--seconds','1','--tone','.74','--range','6')
  const output = readWav(read('shaped.wav'))
  assert.equal(output.duration,1)
  assert.equal(output.sampleRate,96000)
  assert.equal(read('shaped.wav').readUInt16LE(20),3)
  assert.ok(output.channels[0].some(v=>v>.003))
  assert.ok(output.channels[0].some((v,i)=>Math.abs(v-lead.channels[0][i])>.001))
  const before = read('new.wav')
  for (const args of [['render','Reed','new.wav'], ['render','Reed','x.wav','--key','128'],
    ['render','Reed','y.wav','--seconds','NaN'], ['fit','cup.wav','cup.json','--mode','vocal'],
    ['render','Reed','bad.wav','--rate','0'], ['render','Reed','bad.wav','--format','bad'],
    ['vocode','Reed','cup.wav','bad.wav'], ['vocode','air.vstpreset','cup.wav','bad.wav','--stereo','1.1'],
    ['noise','cup.wav','bad.json','--guard','-1'], ['vocoder','cup.wav','bad.json','--focus','other'],
    ['noise','cup.wav','covered.wav','--against','cup.wav'],
    ['noise','cup.wav','wrong-rate.wav','--against','lead.wav'],
    ['noise','cup.wav','short-mix.wav','--against','short.wav'],
    ['noise','cup.wav','new.wav',...against],
    ['unpack','Porcelain','design.json'], ['fit','cup.wav','test.json','--quality','tiny']]) {
    const result = spawnSync(bin,args,{cwd})
    assert.equal(result.status, 1)
  }
  assert.deepEqual(read('new.wav'), before)
  console.log('Installed package, exports, and CLI round trip passed.')
} finally { rmSync(cwd, {recursive: true, force: true}) }
