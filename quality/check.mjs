// SPDX-License-Identifier: MIT
import {mkdirSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {parseArgs} from 'node:util'
import {encodePatch, encodeWav, fit, presets, readPreset, render, vstPreset} from '../index.mjs'
import {bend, bends} from './bends.mjs'
import {choir, ensembles} from './choir.mjs'
import {measure} from './measure.mjs'
import {examples, source} from './sources.mjs'
import {aviary, flyby, rain} from './weather.mjs'
import {matchLevels} from '../src/audition.mjs'

const {values:{extended, factory, json, audition}} = parseArgs({options:{
  extended:{type:'boolean'}, factory:{type:'boolean'}, json:{type:'boolean'}, audition:{type:'string'},
}})
if (audition !== undefined) mkdirSync(audition)

const sampleRate = 48000
const cases = []
function check(group, name, input, patch, quality, semitones = 0, stretch = 1) {
  // Listen once through the whole recording. This isolates resynthesis
  // from the sustain region and release selected for live performance.
  const preset = vstPreset({...patch,mode:'hit',time:.5+.25*Math.log2(stretch)})
  const p = readPreset(preset)
  const output = render(p,{sampleRate,seconds:input[0].length/sampleRate,key:Math.round(p.root)+semitones})
  const score = measure(input,output,sampleRate)
  const bytes = encodePatch(p).length
  cases.push({group,name,quality,semitones,stretch,bytes,...score})
  if (!json) console.log(name.padEnd(16),quality.padEnd(9),String(bytes).padStart(6),
    ...Object.values(score).map(v=>v.toFixed(4)))
  if (audition !== undefined) {
    const pair = matchLevels(input,output)
    const stem = join(audition,group+'-'+name+'-'+quality)
    for (const [i,suffix] of ['-source','-synth'].entries()) {
      writeFileSync(stem+suffix+'.wav',encodeWav(pair[i],sampleRate),{flag:'wx'})
    }
    writeFileSync(stem+'.vstpreset',preset,{flag:'wx'})
  }
}

if (!json) console.log('Example          Quality    Bytes Spectrum Average  5 ms   50 ms  Bands  Image')
for (const name of examples) {
  const input = source(name,sampleRate)
  for (const quality of ['compact','detailed']) {
    check('examples',name,input,fit(input,sampleRate,{name,quality}),quality)
  }
}
if (extended) {
  for (const [group,sounds,make] of [['keyboard',bends,bend],['unison',ensembles,choir]]) {
    for (const [name,{root=60}] of Object.entries(sounds)) {
      const patch = fit(make(name,sampleRate),sampleRate,{root,name,quality:'detailed'})
      for (const [key,stretch] of [[-12,1],[0,1],[7,1],[12,1],[0,2],[-5,.5]]) {
        const label = name+'-'+key+'-'+stretch
        check(group,label,make(name,sampleRate,key,stretch),patch,'detailed',key,stretch)
      }
    }
  }
  for (const [name,make] of Object.entries({aviary,flyby,rain})) {
    const input = make(sampleRate,30)
    check('scenes',name,input,fit(input,sampleRate,{name,quality:'detailed'}),'detailed')
  }
}
if (factory) {
  for (const [i,program] of presets.entries()) {
    const name = String(i+1).padStart(2,'0')
    const {root,mode,duration} = program
    // Keep the effects in the input. Replay the original instrument
    // at each target key without refitting the transposed sound.
    const play = delta => render({...program,mode:'hit'},{
      sampleRate,seconds:duration,key:Math.round(root)+delta,
    })
    const input = play(0)
    const patch = fit(input,sampleRate,{root,name:program.name,mode,quality:'detailed'})
    check('factory',name,input,patch,'detailed')
    if (mode === 'note') {
      for (const delta of [-12,7]) {
        check('transpose',name+'-'+delta,play(delta),patch,'detailed',delta)
      }
    }
  }
}
const groups = new Map()
for (const item of cases) {
  const id = item.group+' '+item.quality
  if (!groups.has(id)) groups.set(id,[])
  groups.get(id).push(item)
}
if (json) console.log(JSON.stringify({sampleRate,cases},null,2))
else for (const [id,items] of groups) {
  const mean = key => (items.reduce((sum,v)=>sum+v[key],0)/items.length).toFixed(4)
  console.log('Mean for',id,'('+items.length+')',...['spectrum','average','level5','level50','bands','image'].map(mean))
}
