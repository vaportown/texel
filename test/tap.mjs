// SPDX-License-Identifier: MIT
// Synthetic single impacts. Inharmonic modes and contact noise have
// independent decays. No recording, sample bank or synth presets.
export function tap(material = 'cup', rate = 48000) {
  const metal = material === 'metal'
  const modes = metal ? [
    [569,.17,.18], [1141,.19,.12], [2057,.26,.182], [2131,.167,.115],
    [3394,.079,.24], [4473,.07,.142], [6740,.033,.092], [8036,.016,.073],
  ] : [
    [408,.042,.15], [871,.132,.31], [894,.109,.145], [1962,.077,.175],
    [3229,.043,.176], [4467,.029,.103], [6269,.019,.062], [9150,.0018,.055],
  ]
  const n = Math.round(rate*(metal ? 1.5 : .9))
  const stereo = [new Float32Array(n), new Float32Array(n)]
  let seed = 20831, old = 0
  for (let i = Math.round(.05*rate); i < n; ++i) {
    const t = i/rate-.05
    const rand = ((seed = (Math.imul(seed,1664525)+1013904223)>>>0)/2147483648-1)
    const click = .31*(rand-.63*old)*Math.exp(-t/.0029)
    old = rand
    let left = click, right = .87*click
    for (const [j,[f,life,gain]] of modes.entries()) {
      const level = gain*Math.exp(-t/life)*(1-Math.exp(-t/.00028))
      left += level*Math.sin(2*Math.PI*f*t)
      right += level*(j%2 ? .87 : 1.1)*Math.sin(2*Math.PI*f*t+.00011*f)
    }
    stereo[0][i] = left*.72
    stereo[1][i] = right*.72
  }
  return stereo
}

// One short pitched contact. The held center favors Note in the classifier,
// while its quick attack and decaying tail also support a one-shot edit.
export function pitchedTap() {
  return Float32Array.from({length:4800},(_,i)=>{
    const t = i/16000
    return .12*Math.min(1,t/.002,(.3-t)/.2)*(Math.sin(2*Math.PI*842*t)+.3*Math.sin(2*Math.PI*2191*t))
  })
}
