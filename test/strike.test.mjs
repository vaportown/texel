// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict'
import test from 'node:test'
import {canEditStrike,compactPatch,decodePatch,editStrike,encodePatch,fit,readPreset,render,
  strikePreview,validatePatch,vstPreset} from '../index.mjs'
import {audition} from '../src/audition.mjs'
import {packDetail,unpackDetail} from '../src/detail.mjs'
import {pitchedTap,tap} from './tap.mjs'

const metrics = (signal,reference,rate,from,to) => {
  let energy = 0, error = 0, slope = 0
  for (let i = Math.round(from*rate); i < Math.round(to*rate); ++i) {
    const y = signal[i]
    energy += y*y
    error += (y-reference[i])**2
    slope += (y-signal[i-1])**2
  }
  return {energy,error:Math.sqrt(error/energy),brightness:Math.sqrt(slope/energy)}
}

for (const [name,rate] of [['cup',48000],['metal',44100]]) {
  test(name+' contact changes the attack without retuning the body', () => {
    const input = tap(name,rate)
    const patch = fit(input,rate,{quality:'detailed'})
    assert.equal(canEditStrike(patch),true)
    const original = encodePatch(patch), body = unpackDetail(patch.detail)
    const play = p => render({...p,root:60},{sampleRate:rate})[0]
    const baseline = play(patch)
    assert.deepEqual(encodePatch(editStrike(patch)),original)
    assert.deepEqual(play(editStrike(patch,{hardness:.5,damping:0})),baseline)
    const attacks = []
    for (const hardness of [0,.25,.5,.75,1]) {
      const edit = editStrike(patch,{hardness})
      const points = unpackDetail(edit.detail)
      for (const key of ['orders','carriers','transients','ranges']) assert.deepEqual(points[key],body[key])
      for (const [j,tone] of points.partials.entries()) {
        assert.equal(tone.length,body.partials[j].length)
        tone.forEach((point,k) => {
          for (const index of [0,1,4,5]) assert.equal(point[index],body.partials[j][k][index])
        })
      }
      assert.deepEqual({...edit,detail:patch.detail},patch)
      const signal = play(edit)
      const attack = metrics(signal,baseline,rate,.05,.068)
      attacks.push(attack.brightness)
      assert.ok(metrics(signal,baseline,rate,.175,.35).error < .01)
    }
    assert.ok(attacks.every((x,i)=>!i || x>attacks[i-1]),attacks.join(' '))
    assert.ok(attacks[0] < .65*attacks[2] && attacks[4] > 1.24*attacks[2])
    const tails = [0,.5,1].map(damping => {
      const note = play(editStrike(patch,{damping}))
      assert.ok(metrics(note,baseline,rate,.05,.056).error < .01)
      return metrics(note,baseline,rate,.25,.5).energy
    })
    assert.ok(tails[1] < tails[0]*.2 && tails[2] < tails[1]*.02)
    const changed = editStrike(patch,{hardness:.13,damping:.46})
    for (const reopened of [validatePatch(JSON.parse(JSON.stringify(changed))),
      decodePatch(encodePatch(changed)),readPreset(vstPreset(changed))]) {
      assert.deepEqual(reopened,changed)
      assert.deepEqual(play(reopened),play(changed))
    }
    assert.deepEqual(encodePatch(patch),original)

    const preview = audition(patch,input,rate)
    const before = preview.fitted[0].slice()
    const {original:ref,fitted,edited} = strikePreview(preview,changed)
    assert.notDeepEqual(fitted,edited)
    const levels = [ref,fitted,edited].map(channels => {
      let total = 0
      for (const side of channels) {
        assert.equal(side.length,input[0].length)
        for (const n of side) { assert.ok(Math.abs(n)<.850001); total += n*n }
      }
      return total
    })
    assert.ok(Math.max(...levels) < Math.min(...levels)*1.000001)
    assert.deepEqual(strikePreview(preview,{...changed,tune:.2,level:.1,time:.94,echo:.5}).edited,edited)
    assert.deepEqual(preview.fitted[0],before)
    assert.throws(()=>strikePreview({...preview,fitted:[before]},changed))
    assert.throws(()=>strikePreview(preview,{...changed,seed:changed.seed+1}))
  })
}

test('only one short, ringing impact qualifies',() => {
  const base = fit(tap('cup',16000),16000,{quality:'detailed',mode:'hit'})
  const curve = (shape,tones = [[[0,640,.2,.2,0,0],[1,640,.2,.2,0,0]]]) =>
    ({...base,detail:packDetail(shape,tones,[])})
  const valid = curve([[0,0],[.01,.5],[.1,.2],[1,0]])
  assert.ok(canEditStrike(valid))
  for (const sound of [compactPatch(base),{...base,mode:'texture'},{...base,mode:'note'},
      {...valid,duration:6},curve([[0,0],[.02,.6],[.2,.01],[.3,.6],[.4,.4],[1,0]]),
      curve([[0,0],[.1,.1],[.4,.5],[1,0]]),curve([[0,0],[1,0]]),
      curve([[0,.6],[.4,.5],[1,.5]]),curve([[0,.6],[.72,.5],[1,0]]),
      curve([[0,.6],[.1,.3],[1,0]],[])]) {
    assert.equal(canEditStrike(sound),false)
    assert.throws(()=>editStrike(sound,{hardness:.6}),/single tap/)
  }
  for (const options of [null,[],{velocity:.2},{hardness:NaN},{hardness:-.01},{damping:1.01},{damping:'0'}])
    assert.throws(()=>editStrike(valid,options))
})

test('a Note switched to Hit compares one pass of its strike with the original fit',() => {
  const input = [pitchedTap()]
  const note = fit(input,16000,{quality:'detailed'})
  assert.equal(note.mode,'note')
  assert.equal(canEditStrike(note),false)
  const hit = {...note,mode:'hit'}
  assert.equal(canEditStrike(hit),true)
  const edited = editStrike(hit,{hardness:0})
  assert.notEqual(edited.detail,hit.detail)
  const preview = audition(note,input,16000)
  const result = strikePreview(preview,edited)
  assert.equal(result.patch.mode,'note')
  assert.deepEqual(result.edited,strikePreview(audition(hit,input,16000),edited).edited)
  assert.throws(()=>strikePreview(preview,{...edited,mode:'note'}))
})
