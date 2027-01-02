// SPDX-License-Identifier: MIT
import './editor.js'
import './wave.js'
import {comparison} from './preview.mjs'
import {connectEditor, connectMaker, design, exportWav, fitWithPreview, isPerformancePreset, parameters, presets, readDesign, readPreset,
  readWav, validatePatch, vstPreset, canEditStrike, strikePreview} from '../index.mjs'
import {selectionLimit} from '../src/patch.mjs'
import {wavSource} from '../src/wav.mjs'

const get = id => document.getElementById(id)
const play = get('play'), open = get('open'), save = get('save'), file = get('file')
const format = get('format'), cancel = get('cancel'), reset = get('reset'), refit = get('fit')
const start = get('start'), length = get('length'), quality = get('quality'), original = get('original')
const surface = document.querySelector('texel-editor'), wave = document.querySelector('texel-waveform')
const standalone = typeof __TEXEL_WORKLET__ === 'string'
const scriptURL = text => 'data:text/javascript;charset=utf-8,' + encodeURIComponent(text)
const workletURL = standalone ? scriptURL(__TEXEL_WORKLET__) : undefined
const workerURL = standalone ? scriptURL(__TEXEL_WORKER__) : undefined
let job, source
const fitted = get('fitted'), edited = get('edited')
let lastDetail, lastMode
let selected = 0, initial = presets[0]

function message(text, bad = false) {
  get('status').textContent = text
  get('status').toggleAttribute('data-error',bad)
}

function endJob() {
  job?.abort()
  job = null
  cancel.hidden = true
  refit.disabled = save.disabled = false
}
function begin(text) {
  endJob()
  job = new AbortController()
  cancel.hidden = false
  refit.disabled = save.disabled = true
  message(text)
  return job.signal
}
cancel.onclick = () => {
  endJob()
  message('Canceled. Your patch is unchanged.')
}

const {stop:stopOriginal,toggle} = comparison({
  onChange(side) {
    original.textContent = side === 0 ? 'Stop original' : 'Play original'
    fitted.textContent = side === 1 ? 'Stop fit' : 'Play fit'
    edited.textContent = side === 2 ? 'Stop edit' : 'Play edit'
    edited.setAttribute('aria-pressed',String(side === 2))
    original.setAttribute('aria-pressed',String(side === 0))
    fitted.setAttribute('aria-pressed',String(side === 1))
  },
  onPosition:t => wave.position(t),
  onError:() => message('The browser could not play this selection.',true),
})
function pair(preview) {
  source.preview = preview
  fitted.disabled = !preview
  edited.hidden = true
  // The user can choose Hit after a fit initially classified as Note.
  source.strike = Boolean(preview && canEditStrike({...preview.patch,mode:'hit'}))
  get('note').textContent = preview ?
    'Switch during playback to hear the unedited fit at a matched level, without looping.' :
    'Fit the selection to compare both sounds at a matched level.'
}
function removeAudio() {
  stopOriginal()
  source = undefined
  wave.clear()
  get('excerpt').hidden = true
}
function resetState(patch) {
  reset.disabled = parameters.every(k => patch[k] === initial[k]) &&
    (initial.detail ?? null) === (patch.detail ?? null)
  if (patch.detail !== lastDetail || patch.mode !== lastMode) {
    stopOriginal()
    lastDetail = patch.detail
    lastMode = patch.mode
  }
  edited.hidden = !source?.strike || patch.mode !== 'hit' ||
    source.preview.patch.detail !== initial.detail || initial.detail === patch.detail
  if (source?.strike) {
    get('note').textContent = patch.mode !== 'hit' ?
      'Choose Hit to edit the strike of this sound.' : edited.hidden ?
      'Open Strike to change the contact or shorten the ring.' :
      'Switch between the original, fit, and strike edit at matched levels.'
  }
  format.querySelector('option[value=design]').disabled = !patch.detail
  if (!patch.detail && format.value === 'design') format.value = 'json'
}
const editor = connectEditor(surface, {
  workletURL,
  onError: () => message('The browser could not start audio. Check its audio permissions.',true),
  onChange({playing,factory,patch}) {
    if (playing >= 0) stopOriginal()
    play.textContent = playing >= 0 ? 'Stop' : 'Play sound'
    if (factory >= 0 && factory !== selected) {
      initial = presets[factory]
      if (source) pair(null)
      endJob()
      message('Play a key or press Play sound.')
    }
    selected = factory
    resetState(patch)
  },
})
// Never overwrite a newer edit when an earlier fit finishes.
surface.addEventListener('texel-change',e => {
  const [code,,phase] = e.detail
  if (job && phase === 1 && code !== 9 && code !== 10) cancel.click()
},true)
play.disabled = open.disabled = save.disabled = false
const maker=connectMaker({workerURL,workletURL,onEdit(patch){
  endJob()
  removeAudio()
  selected=-1
  initial=patch
  editor.load(initial)
  message('Editing '+patch.name+'. Open Build instrument to return to your instrument.')
}})
get('maker').disabled=false
get('maker').onclick=()=>{
  endJob()
  stopOriginal()
  editor.stop()
  maker.open({patch:editor.patch})
}
message('Choose a patch or open a WAV to fit up to 30 seconds.')
play.onclick = () => editor.playing >= 0 ? editor.stop() : editor.play()
open.onclick = () => file.click()
reset.onclick = () => {
  endJob()
  stopOriginal()
  if (selected >= 0) surface.choose(selected)
  else editor.load(initial)
  message('Restored ' + initial.name + '.')
}
window.addEventListener('keydown',e => {
  if (e.key !== 'Escape') return
  editor.stop()
  stopOriginal()
  if (job) cancel.click()
})
window.addEventListener('pagehide',() => { endJob(); stopOriginal() })
get('remove').onclick = () => {
  endJob()
  removeAudio()
  message('Source removed. You can keep playing the patch.')
}

const stages = {analysis:'Measuring tones and noise…', training:'Fitting the neural model…',
  comparison:'Comparing synthesized sounds…'}
const seconds = n => Number(n.toFixed(6))
function range(from, span, write = true) {
  const limit = selectionLimit(quality.value)
  const last = (source.frames-Math.round(.04*source.sampleRate))/source.sampleRate
  const at = Math.max(0,Math.min(last,Number.isFinite(from) ? from : 0))
  const max = Math.max(.04,Math.min(limit,source.duration-at))
  const size = Math.max(.04,Math.min(max,Number.isFinite(span) ? span : max))
  if (at !== source.start || size !== source.seconds || quality.value !== source.previewQuality) pair(null)
  source.start = at
  source.seconds = size
  start.max = String(seconds(last))
  length.max = String(seconds(max))
  if (write) {
    start.value = String(seconds(at))
    length.value = String(seconds(size))
  }
  wave.select(at,size,limit)
}
function change(from,span,write) {
  if (!source) return
  endJob()
  stopOriginal()
  range(from,span,write)
  message('Choose up to '+selectionLimit(quality.value)+' seconds, then press Fit selection.')
}
wave.addEventListener('texel-select',({detail}) => change(detail.start,detail.length,true))
for (const input of [start,length]) {
  input.oninput = () => change(start.valueAsNumber,length.valueAsNumber,false)
  input.onchange = () => change(start.valueAsNumber,length.valueAsNumber,true)
}
quality.onchange = () => change(start.valueAsNumber,length.valueAsNumber,true)
function selection() {
  return readWav(source.data,{quality:quality.value,start:source.start,seconds:source.seconds})
}

function selectedClip() {
  if (source.preview) return edited.hidden ? source.preview : strikePreview(source.preview,editor.patch)
  const {channels,sampleRate} = selection()
  return {original:channels,sampleRate}
}
original.onclick = () => { editor.stop(); toggle(0,selectedClip) }
fitted.onclick = () => { editor.stop(); toggle(1,selectedClip) }
edited.onclick = () => { editor.stop(); toggle(2,selectedClip) }

function load(patch, fitted) {
  editor.load(patch)
  initial = editor.patch
  resetState(initial)
  message(fitted ? 'Fitted '+Number(patch.duration.toFixed(3))+' s in '+patch.mode+
    ' mode. Drag on the waveform to choose another sound.' : 'Loaded '+patch.name+' in '+patch.mode+' mode.')
}
async function learn(signal, {channels,sampleRate}) {
  const preview = await fitWithPreview(channels,sampleRate,{workerURL,signal,quality:quality.value,
    name:source.name,onProgress:stage => { if (!signal.aborted) message(stages[stage]) }})
  if (signal.aborted) return
  stopOriginal()
  source.previewQuality = quality.value
  pair(preview)
  load(preview.patch,true)
}
refit.onclick = async () => {
  editor.stop()
  stopOriginal()
  const signal = begin('Reading the selection…')
  try { await learn(signal,selection()) }
  catch (error) { if (!signal.aborted) message(error.message,true) }
  finally { if (!signal.aborted) endJob() }
}

file.onchange = async () => {
  const input = file.files[0]
  if (!input) return
  file.value = ''
  editor.stop()
  stopOriginal()
  const signal = begin('Reading…')
  try {
    const wav = /\.wav$/i.test(input.name)
    if (input.size > (wav ? 128 : /\.vstpreset$/i.test(input.name)?23:4)*1048576) throw Error('Open a patch up to 4 MiB, a preset up to 23 MiB, or a WAV up to 128 MiB.')
    const data = new Uint8Array(await input.arrayBuffer())
    if (signal.aborted) return
    if (wav) {
      const excerpt = readWav(data,{quality:quality.value})
      const view = wavSource(data)
      const name = input.name.slice(0,-4).replace(/[^ -~]/g,'').trim().slice(0,31) || 'Fitted sound'
      source = {...view,data,name}
      const clip = source
      get('filename').textContent = input.name
      get('source-info').textContent = Number(view.duration.toFixed(3))+' s · '+view.sampleRate/1000+' kHz'
      get('excerpt').hidden = false
      wave.hidden = false
      wave.load(view).catch(() => { if (source === clip) wave.hidden = true })
      range(0,selectionLimit(quality.value))
      await learn(signal,excerpt)
      return
    }
    let patch
    if (/\.vstpreset$/i.test(input.name)) {
      if (isPerformancePreset(data)) {
        const opened = await maker.open({patch:editor.patch,program:data})
        if (!signal.aborted) message(opened ? 'Opened the editable instrument. Host automation stays in your session.' : 'Instrument not opened.')
        return
      }
      patch = readPreset(data)
    }
    else {
      let parsed
      try { parsed = JSON.parse(new TextDecoder().decode(data)) }
      catch { throw Error('Choose a Texel patch, design JSON, VST3 preset, or WAV.') }
      if (parsed?.format==='TXI1'||parsed?.format==='TXM1'){
        const opened = await maker.open({patch:editor.patch,program:data})
        if (!signal.aborted) message(opened ? 'Use Build instrument to return to your instrument.' : 'Instrument not opened.')
        return
      }
      patch = parsed?.version === undefined ? design(parsed) : validatePatch(parsed)
    }
    removeAudio()
    load(patch,false)
  } catch (error) {
    if (!signal.aborted) message(error.message,true)
  } finally { if (!signal.aborted) endJob() }
}

save.onclick = async () => {
  const patch = editor.patch, kind = format.value
  const wav = kind === 'wav' || kind === 'float'
  const signal = begin(wav ? 'Rendering stereo at 48 kHz…' : 'Preparing the patch…')
  try {
    const bytes = wav ? await exportWav(patch,{signal,workerURL,format:kind === 'float' ? 'float32' : 'pcm24'}) :
      kind === 'vstpreset' ? vstPreset(patch) :
      JSON.stringify(kind === 'design' ? readDesign(patch) : patch)
    if (signal.aborted) return
    const extension = {json:'texel.json',design:'design.json',vstpreset:'vstpreset',wav:'wav',float:'wav'}[kind]
    const type = wav ? 'audio/wav' : kind === 'vstpreset' ? 'application/octet-stream' : 'application/json'
    const link = document.createElement('a')
    link.download = (patch.name.replace(/[^A-Za-z0-9 _-]/g,'').trim() || 'Texel')+'.'+extension
    link.href = URL.createObjectURL(new Blob([bytes],{type}))
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href),60000)
    message('Prepared '+link.download+'.')
  } catch (error) {
    if (!signal.aborted) message(error.message,true)
  } finally { if (!signal.aborted) endJob() }
}
