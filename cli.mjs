#!/usr/bin/env node
// SPDX-License-Identifier: MIT
import {closeSync, constants, fstatSync, openSync, readSync, writeFileSync} from 'node:fs'
import {parseArgs} from 'node:util'
import {encodeWav, fit, presets, readPreset, readWav, render, validatePatch, vstPreset} from './index.mjs'

const help = `texel presets
texel fit INPUT.wav OUTPUT [--start S] [--seconds S] [--mode hit|note|texture]
          [--root MIDI] [--name NAME] [--seed N]
texel preset PATCH OUTPUT
texel render PATCH OUTPUT.wav [--seconds S] [--key MIDI] [--velocity 0..1] [--gate S]

PATCH can be a factory name, a Texel JSON file, or a .vstpreset.
For fit and preset, use .texel.json or .vstpreset for OUTPUT.
Fit reads up to eight seconds of mono or stereo audio. Times are in seconds.
Render writes a 48 kHz stereo WAV. Files must use new paths.`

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
  const factory = presets.find(p => p.name.toLowerCase() === path.toLowerCase())
  if (factory) return factory
  const bytes = input(path, 1)
  if (/\.vstpreset$/i.test(path)) return readPreset(bytes)
  try { return validatePatch(JSON.parse(bytes)) }
  catch { throw Error('Choose a factory name, Texel JSON file, or .vstpreset.') }
}

function main([command, ...args]) {
  if (!command || ['--help', '-h', 'help'].includes(command)) return console.log(help)
  if (command === 'presets' && !args.length) {
    for (const patch of presets) console.log(patch.name + '\t' + patch.mode)
    return
  }
  const keys = command === 'fit' ? ['start', 'seconds', 'mode', 'root', 'name', 'seed'] :
    command === 'render' ? ['seconds', 'key', 'velocity', 'gate'] : []
  const options = Object.fromEntries(keys.map(k => [k, {type: 'string'}]))
  const {values, positionals} = parseArgs({args, options, allowPositionals: true})
  if (positionals.length !== 2 || !['fit', 'preset', 'render'].includes(command)) throw Error(help)
  const [path, output] = positionals
  for (const [k, v] of Object.entries(values)) {
    if (k === 'mode' || k === 'name') continue
    if (!v.trim() || !Number.isFinite(Number(v))) throw Error('Choose a number for --' + k + '.')
    values[k] = Number(v)
  }
  let patch, data
  if (command === 'fit') {
    const {start, seconds, ...controls} = values
    const {channels, sampleRate} = readWav(input(path, 128), {start, seconds})
    patch = fit(channels, sampleRate, controls)
  } else patch = load(path)
  if (command === 'render') {
    if (!/\.wav$/i.test(output)) throw Error('Use a .wav output file.')
    const length = patch.duration * 2 ** (4 * patch.time - 2)
    const release = patch.mode === 'hit' ? .01 : .26
    const gate = values.gate ?? (values.seconds === undefined ? length :
      Math.max(values.seconds - release, values.seconds * .75))
    data = encodeWav(render(patch, {...values, seconds: values.seconds ?? gate + release, gate}))
  } else if (/\.vstpreset$/i.test(output)) data = vstPreset(patch)
  else if (/\.json$/i.test(output)) data = JSON.stringify(patch) + '\n'
  else throw Error('Use a .texel.json or .vstpreset output file.')
  writeFileSync(output, data, {flag: 'wx', mode: 0o600})
  console.log(patch.name + ' (' + patch.mode + ') → ' + output)
}

try { main(process.argv.slice(2)) }
catch (error) {
  console.error(error.code === 'EEXIST' ? 'That output file exists. Choose a new path.' : error.message)
  process.exitCode = 1
}
