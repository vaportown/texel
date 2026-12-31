// SPDX-License-Identifier: MIT
import './editor.js'
import {connectEditor, encodeWav, fitAsync, readPreset, readWav, render, validatePatch, vstPreset} from '../index.mjs'

const get = id => document.getElementById(id)
const play = get('play'), open = get('open'), save = get('save'), file = get('file')
function message(text, bad = false) {
  get('status').textContent = text
  get('status').toggleAttribute('data-error', bad)
}

const standalone = typeof __TEXEL_WORKLET__ === 'string'
const scriptURL = text => 'data:text/javascript;charset=utf-8,' + encodeURIComponent(text)
const workletURL = standalone ? scriptURL(__TEXEL_WORKLET__) : undefined
const workerURL = standalone ? scriptURL(__TEXEL_WORKER__) : undefined
let job, selected = 0
function cancel() {
  job?.abort()
  job = null
  open.textContent = 'Open file'
}

const editor = connectEditor(document.querySelector('texel-editor'), {
  workletURL,
  onError: () => message('The browser could not start audio. Check its audio permissions.', true),
  onChange({playing, factory}) {
    play.textContent = playing >= 0 ? 'Stop' : 'Play sound'
    if (factory >= 0 && factory !== selected) {
      cancel()
      message('Play a key or press Play sound.')
    }
    selected = factory
  },
})
play.disabled = open.disabled = save.disabled = false
message('Choose a patch, or open a WAV to fit its first eight seconds.')
play.onclick = () => editor.playing >= 0 ? editor.stop() : editor.play()
open.onclick = () => {
  if (!job) return file.click()
  cancel()
  message('Fit canceled.')
}
window.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    editor.stop()
    if (job) open.click()
  }
})
file.onchange = async () => {
  const input = file.files[0]
  if (!input) return
  file.value = ''
  editor.stop()
  cancel()
  job = new AbortController()
  const {signal} = job
  open.textContent = 'Cancel'
  message('Reading…')
  try {
    const audio = /\.wav$/i.test(input.name)
    if (input.size > (audio ? 128 : 1) * 1048576) throw Error('Open a patch up to 1 MiB or a WAV up to 128 MiB.')
    const data = new Uint8Array(await input.arrayBuffer())
    if (signal.aborted) return
    let patch
    if (audio) {
      const {channels, sampleRate} = readWav(data)
      message('Fitting…')
      patch = await fitAsync(channels, sampleRate, {workerURL, signal})
    } else if (/\.vstpreset$/i.test(input.name)) patch = readPreset(data)
    else {
      try { patch = validatePatch(JSON.parse(new TextDecoder().decode(data))) }
      catch { throw Error('Choose a Texel JSON file, VST3 preset, or WAV.') }
    }
    if (!signal.aborted) {
      editor.load(patch)
      message((audio ? 'Fitted ' : 'Loaded ') + patch.name + ' in ' + patch.mode + ' mode.')
    }
  } catch (error) {
    if (!signal.aborted) message(error.message, true)
  } finally { if (!signal.aborted) cancel() }
}

save.onclick = () => {
  const p = editor.patch, format = get('format').value
  const gate = p.duration * 2 ** (4 * p.time - 2)
  const source = format === 'json' ? JSON.stringify(p) : format === 'vstpreset' ? vstPreset(p) :
    encodeWav(render(p, {gate, seconds: gate + (p.mode === 'hit' ? .01 : .26)}))
  const link = document.createElement('a')
  link.download = (p.name.replace(/[^A-Za-z0-9 _-]/g, '').trim() || 'Texel') +
    (format === 'json' ? '.texel.json' : '.' + format)
  link.href = URL.createObjectURL(new Blob([source], {type: 'application/octet-stream'}))
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 60000)
}
