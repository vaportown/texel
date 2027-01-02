// SPDX-License-Identifier: MIT
import {canEditStrike, editStrike, strikePreview, fit, fitAsync, fitWithPreview, fitVocoder, freezeVocoder, vocode, extractNoise, fitNoiseLayer, design, readDesign, bounce, exportWav, extendPatch, compactPatch, createEngine,
  createTexel, presets, catalog, parameters, readWav, encodeWav, validatePatch,
  type CompactPatch, type DetailedPatch, type FitOptions, type Stereo} from '@vaportown/texel'

const recipe = {
  tones:[
    [[0,180,.7],[1,182,.64,.8,null,.25]],
    {harmonic:2, points:[[0,.3],[1,.07]]},
    [[0,182,.5],[1,184,.6]],
    {carrier:2,harmonic:3,points:[[0,.25],[1,.11]]},
  ],
  noise:[{low:2000,high:6400,points:[[0,.02,.07,-.2],[1,0]]}],
  controls:{attack:.3,space:.2},
} as const
const p: DetailedPatch = design(recipe)
const edit = readDesign(p)
edit.controls.cutoff = .6
edit.envelope[0][2] = 0
const partial = edit.tones[0]
if (Array.isArray(partial)) partial[0][1] += 1
else partial.points[0][1] *= .8
const q = design(edit)
const pair: Stereo = bounce(q,{gate:.2})
const wave = encodeWav(pair,48000,{format:'float32'})
const {channels,sampleRate} = readWav(wave,{quality:'detailed'})
const control: DetailedPatch = fitVocoder(channels,sampleRate,{name:'Texture',seed:18,focus:'bass'})
const layer = extractNoise(channels,sampleRate,{low:4000,high:12000,window:.01,guard:.7})
const bed: DetailedPatch = layer.patch
const trim: number = layer.gain
const shaped: Stereo = vocode(pair,48000,control,{tone:.6,dynamics:.5,stereo:.3,range:7})
const mix = freezeVocoder(pair,48000,control)
const stems64 = pair.map(x=>Float64Array.from(x))
const extra = fitNoiseLayer(pair,stems64,48000,{bands:14})
if (extra) {
  const addition: DetailedPatch = extra.patch
  const gain: number = extra.gain
}
const fx64: [Float64Array,Float64Array] = mix.applyStem(stems64)
const pass64: [Float64Array,Float64Array] = freezeVocoder(fx64,48000,control).output
const next64: [Float64Array,Float64Array] = vocode(pass64,48000,control)
// @ts-expect-error The two channels must share one precision.
vocode([next64[0],pair[1]],48000,control)
mix.applyStem(pair)
const edited: Stereo = mix.apply(mix.output)
// @ts-expect-error The carrier pitch stays intact.
vocode(shaped,48000,control,{pitch:.8})
const first: CompactPatch = fit(channels,sampleRate)
const next: DetailedPatch = fit(channels,sampleRate,{quality:'detailed',keyTime:1,onProgress:stage=>stage.toUpperCase()})
const options: FitOptions = {mode:'note',root:36}
const sound = fit(channels,sampleRate,options)
if (sound.version === 2) sound.chorus = .45
const timed = extendPatch(first,{time:.3,release:.5})
const engine = createEngine(catalog[0].mode === 'hit' ? timed : presets[1])
engine.setPatch(validatePatch(next))
engine.set(parameters.indexOf('feedback'),.5)
engine.bend(-.35,7)
engine.pedal(true)
engine.process(...pair)

export async function inBrowser(context: AudioContext, signal: AbortSignal) {
  const p: DetailedPatch = await fitAsync(channels,sampleRate,{quality:'detailed',signal})
  const sample = await fitWithPreview(channels,sampleRate,{quality:'detailed',signal})
  const state: DetailedPatch = sample.patch
  const reference: Stereo = sample.original
  const rendered: Stereo = sample.fitted
  if (canEditStrike(state)) {
    const strike: DetailedPatch = editStrike(state,{hardness:1,damping:.1})
    const changed: Stereo = strikePreview(sample,strike).edited
    // @ts-expect-error Strike uses the captured frequencies.
    editStrike(state,{tune:.6})
  }
  const player = await createTexel(context,{patch:p})
  player.pressure(.55,3)
  player.wheel(.4)
  player.dispose()
  return exportWav(compactPatch(p),{format:'pcm24',signal})
}

// @ts-expect-error Compact states do not contain the optional tone layer.
first.detail
// @ts-expect-error A tone needs a time, frequency, and amplitude.
design({tones:[[[0,300],[1,305]]]})
// @ts-expect-error Keyboard mode is discrete.
extendPatch(p,{mode:.5})
// @ts-expect-error Catch misspelled controls in a design.
design({controls:{dampening:.5}})

import {movement, prepareMovement, createMovementEngine, renderMovement, fitInstrument, instrumentRack,
  performancePreset, readPerformanceProgram,
  instrumentNote, instrumentPreset, prepareInstrument, createInstrumentEngine, fitAlternatives, connectMaker} from '@vaportown/texel'
const gesture = movement({mode:'body', sources:[p], points:[[0,.5,.3],[1,.8,.3]]})
const motionPlan = prepareMovement(gesture,48000)
const movementVoice = createMovementEngine(motionPlan)
movementVoice.move(.1,.2)
movementVoice.follow()
const gestureAudio: Stereo = renderMovement(gesture)
const program = readPerformanceProgram(performancePreset(gesture,{color:.2,motion:.9}))
const speed: number = program.controls.motion
const take = {key:65,velocity:92,channels:gestureAudio,sampleRate:48000}
const fittedPlan = prepareInstrument(fitInstrument([take]))
const fittedVoice = createInstrumentEngine(fittedPlan)
fittedVoice.on(65,.8,23,0)
fittedVoice.bend(1,23)
const noteAudio: Stereo = instrumentNote(fittedPlan,take)
const state: Uint8Array = instrumentPreset(fittedPlan,take)
const zoneBytes: Uint8Array = instrumentRack(fittedPlan).zones[0].state
const cost: number = fitAlternatives(take).choices[0].error
connectMaker({onApply: file=>{ console.log(file.name) }}).open({program:gesture})
