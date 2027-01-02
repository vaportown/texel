#!/usr/bin/env node
// SPDX-License-Identifier: MIT
import {closeSync, constants, fstatSync, openSync, readSync, writeFileSync} from 'node:fs'
import {parseArgs} from 'node:util'
import {isPerformancePreset, movementCatalog, movementExample, performancePreset, readPerformanceProgram, renderInstrument,
  renderMovement, validateInstrument, validateMovement} from './index.mjs'
import {bounce, catalog, compactPatch, design, encodeWav, extractNoise, fit, fitNoiseLayer, fitVocoder, presets, readDesign,
  readPreset, readWav, render, validatePatch, vocode, vstPreset} from './index.mjs'

const help = `texel presets
texel movements
texel fit INPUT.wav OUTPUT [--start S] [--seconds S] [--mode hit|note|texture]
          [--root MIDI] [--key-time 0..1] [--name NAME] [--seed N] [--quality detailed|compact]
texel vocoder MODULATOR.wav OUTPUT [--start S] [--seconds S] [--name NAME] [--seed N]
              [--focus full|bass|mid|treble|attack]
texel noise INPUT.wav OUTPUT [--against MIX.wav] [--start S] [--seconds S] [--name NAME] [--seed N]
            [--low HZ] [--high HZ] [--bands 1..24] [--guard 0..1] [--window S]
texel vocode PATCH CARRIER.wav OUTPUT.wav [--start S] [--seconds S]
             [--tone 0..1] [--dynamics 0..1] [--stereo 0..1] [--range 0..24]
texel design DESIGN.json OUTPUT
texel unpack PATCH DESIGN.json
texel preset PATCH OUTPUT [--compact]
texel render PATCH OUTPUT.wav [--seconds S] [--key MIDI] [--velocity 0..1] [--gate S]
             [--rate HZ] [--format pcm16|pcm24|float32]

PATCH can be a factory name, a Texel JSON file, or a .vstpreset.
Use preset or render with a movement name or a saved playable instrument.
Full instrument presets require Texel 0.4. They include the editable source.
For fit, vocoder, design, and preset, use .texel.json or .vstpreset for OUTPUT.
Noise also accepts .wav.
Fit reads up to 30 seconds. Choose compact for the eight-second TXL1 model.
With detailed fitting, --key-time 1 plays an octave up in half the time.
Vocoder captures 24 noise bands. Vocode transfers their movement to up to
30 seconds of a carrier and writes stereo float32 at the carrier rate.
Range limits band gain and overall gain separately in dB. Stereo can move
more level between channels. Use --range 0 to bypass all corrections.
Noise isolates a texture between two frequencies. Guard turns down sustained
tones. Window sets the measurement time in seconds from 0.005 to 0.12.
Use --against with an aligned, level-matched WAV to reduce the noise where
the mix covers those frequencies. Both selections need the same sample rate
and length. For noise, a .wav output saves the layer as stereo float32 with
the measured trim applied. A fully covered range produces no file.
Unpack opens a detailed patch as editable curves. Design builds a patch from them.
Render writes stereo PCM24 at 48 kHz. It includes the release and effects
unless --seconds sets an exact length. Use a new path for each output.`

function input(path, limit) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK)
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.size > limit * 1048576) throw Error('Choose a file up to ' + limit + ' MiB.')
    const bytes = Buffer.alloc(stat.size)
    let at = 0
    while (at < bytes.length) {
      const n = readSync(fd, bytes, at, bytes.length - at, at)
      if (!n) throw Error('The input file ended early.')
      at += n
    }
    return bytes
  } finally { closeSync(fd) }
}

function load(path) {
  const factory = catalog.findIndex(p => p.name.toLowerCase() === path.toLowerCase())
  if (factory >= 0) return presets[factory]
  const movement=movementCatalog.findIndex(p=>p.name.toLowerCase()===path.toLowerCase())
  if(movement>=0)return movementExample(movement)
  const vst=/\.vstpreset$/i.test(path)
  const bytes = input(path, vst?23:2)
  if (vst) return isPerformancePreset(bytes) ? readPerformanceProgram(bytes) : readPreset(bytes)
  try {
    const file=JSON.parse(bytes)
    if(file?.format==='TXI1')return validateInstrument(file)
    if(file?.format==='TXM1')return validateMovement(file)
    return validatePatch(file)
  }
  catch { throw Error('Choose a factory name, Texel JSON file, or .vstpreset.') }
}

function main([command, ...args]) {
  if (!command || ['--help', '-h', 'help'].includes(command)) return console.log(help)
  if(command==='movements'&&!args.length){
    for(const file of movementCatalog)console.log(file.name+'\t'+file.mode)
    return
  }
  if (command === 'presets' && !args.length) {
    for (const patch of catalog) console.log(patch.name + '\t' + patch.mode)
    return
  }
  const keys = command === 'vocoder' ? ['start','seconds','name','seed','focus'] :
    command === 'noise' ? ['start','seconds','name','seed','low','high','bands','guard','window','against'] :
    command === 'vocode' ? ['start','seconds','tone','dynamics','stereo','range'] :
    command === 'fit' ? ['start', 'seconds', 'mode', 'root', 'key-time', 'name', 'seed', 'quality'] :
    command === 'render' ? ['seconds', 'key', 'velocity', 'gate', 'rate', 'format'] : []
  const options = Object.fromEntries(keys.map(k => [k, {type: 'string'}]))
  if (command === 'preset') options.compact = {type:'boolean'}
  const {values, positionals} = parseArgs({args, options, allowPositionals: true})
  if (positionals.length !== (command === 'vocode' ? 3 : 2) ||
    !['fit','vocoder','vocode','noise','preset','render','design','unpack'].includes(command)) throw Error(help)
  const path = positionals[0], output = positionals.at(-1)
  for (const [k, v] of Object.entries(values)) {
    if (['mode','name','format','quality','compact','focus','against'].includes(k)) continue
    if (!v.trim() || !Number.isFinite(Number(v))) throw Error('Choose a number for --' + k + '.')
    values[k] = Number(v)
  }
  let patch, data, gain, macros
  if (command === 'fit' || command === 'vocoder' || command === 'noise') {
    const {start, seconds, quality = 'detailed', 'key-time':keyTime, ...controls} = values
    const {channels, sampleRate} = readWav(input(path, 128), {start, seconds, quality})
    if (command === 'noise') {
      const {against,...settings} = controls
      let layer
      if (against === undefined) layer = extractNoise(channels,sampleRate,settings)
      else {
        const mix = readWav(input(against,128),{start,seconds,quality})
        if (mix.sampleRate !== sampleRate) throw Error('Use the same sample rate for the reference and the mix.')
        layer = fitNoiseLayer(channels,mix.channels,sampleRate,settings)
        if (!layer) throw Error('No noise to add in this range. Try a different selection or frequency range.')
      }
      patch = layer.patch
      gain = layer.gain
      if (/\.wav$/i.test(output)) {
        const audio = render(patch,{sampleRate,seconds:channels[0].length/sampleRate})
        for (const side of audio) for (let i = 0; i < side.length; ++i) side[i] *= gain
        if (!audio.some(side=>side.some(v=>v!==0))) {
          throw Error('The noise layer is silent at ' + sampleRate + ' Hz. Choose a lower band or save a preset and play it at a higher sample rate.')
        }
        data = encodeWav(audio,sampleRate,{format:'float32'})
      }
    } else if (command === 'vocoder') patch = fitVocoder(channels,sampleRate,controls)
    else patch = fit(channels,sampleRate,{...controls,quality,keyTime})
  } else if (command === 'design') {
    const definition = input(path,16)
    let curves
    try { curves = JSON.parse(definition) } catch { throw Error('Choose a Texel design JSON file.') }
    patch = design(curves)
  } else {
    const loaded = load(path)
    if (loaded.program) {
      patch = loaded.program
      macros = loaded.controls
    } else patch = loaded
  }
  if(patch.format&&(values.compact||!['preset','render'].includes(command))){
    throw new Error('Use preset or render for a playable instrument. Freeze one note in the editor for a compact patch.')
  }
  if (values.compact) patch = compactPatch(patch)
  if (command === 'vocode') {
    if (!/\.wav$/i.test(output)) throw Error('Use a .wav output file.')
    const {start,seconds,...settings} = values
    const {channels,sampleRate} = readWav(input(positionals[1],128),{start,seconds,quality:'detailed'})
    data = encodeWav(vocode(channels,sampleRate,patch,settings),sampleRate,{format:'float32'})
  } else if (command === 'render') {
    if (!/\.wav$/i.test(output)) throw Error('Use a .wav output file.')
    const {format = 'pcm24', rate:sampleRate = 48000, seconds, key, velocity} = values
    if (!Number.isInteger(sampleRate) || sampleRate < 8000 || sampleRate > 384000) {
      throw Error('Choose a whole number from 8000 to 384000 for --rate.')
    }
    const note = {sampleRate,key,velocity,gate:values.gate,...macros}
    if (seconds !== undefined && note.gate === undefined) {
      const release = patch.mode === 'hit' ? .01 : .26
      note.gate = Math.max(seconds - release,seconds*.75)
    }
    const audio = patch.format==='TXM1'?renderMovement(patch,{...note,seconds}):
      patch.format==='TXI1'?renderInstrument(patch,{...note,seconds:seconds??(note.gate?note.gate+.1:undefined)}):
      seconds === undefined ? bounce(patch,note) : render(patch,{...note,seconds})
    data = encodeWav(audio,sampleRate,{format})
  } else if (command === 'unpack') {
    if (!/\.json$/i.test(output)) throw Error('Use a .json output file.')
    data = JSON.stringify(readDesign(patch),null,2) + '\n'
  } else if (data === undefined) {
    if (/\.vstpreset$/i.test(output)) data = patch.format?performancePreset(patch,macros):vstPreset(patch)
    else if (/\.json$/i.test(output)) data = JSON.stringify(patch) + '\n'
    else throw Error('Use a .texel.json or .vstpreset output file.')
  }
  writeFileSync(output, data, {flag: 'wx', mode: 0o600})
  console.log(patch.name + ' (' + (patch.mode??patch.kind) + ') → ' + output)
  if (gain !== undefined) {
    const label = /\.wav$/i.test(output) ? 'Applied trim ' : 'Approximate source trim '
    console.log(label + (20*Math.log10(gain)).toFixed(2) + ' dB')
  }
}

try { main(process.argv.slice(2)) }
catch (error) {
  console.error(error.code === 'EEXIST' ? 'That output file exists. Choose a new path.' : error.message)
  process.exitCode = 1
}
