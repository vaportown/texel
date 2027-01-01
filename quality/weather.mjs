// SPDX-License-Identifier: MIT
// Two independently timed streams of drops over a faint shared wash.
// A faster decay on the right tests the stereo envelope between events.
export function rain(rate,seconds = 25,seed = 2371) {
  function random() {
    seed = (Math.imul(seed,1664525) + 1013904223) >>> 0
    return seed/4294967296
  }
  const l = new Float32Array(Math.round(rate*seconds)), r = l.slice()
  const left = Math.exp(-1/(.0055*rate)), right = Math.exp(-1/(.0038*rate))
  let a = 0, b = 0, wash = 0
  for (let i = 0; i < l.length; ++i) {
    const t = i/rate
    const cloud = .6+.35*Math.sin(2*Math.PI*.094*t)
    a = random() < (6+cloud*11)/rate ? .67+.33*random() : a*left
    b = random() < (8+cloud*15)/rate ? .73+.27*random() : b*right
    const x = random()-.5
    wash += .21*(random()-.5-wash)
    l[i] = .035*wash + (.018+a)*x + .12*a*Math.sin(2*Math.PI*962*t)
    r[i] = .035*wash + (.018+b)*x + .16*b*Math.sin(2*Math.PI*1484*t)
  }
  return [l,r]
}

// A passing motor combines changing pitch, short turbulent bursts, and
// a mechanical whine that stays audible underneath the low oscillation.
export function flyby(rate,seconds = 28,seed = 71) {
  const left = new Float32Array(Math.round(rate*seconds)), right = left.slice()
  const sin = cycles => Math.sin(2*Math.PI*cycles)
  let phase = 0, blades = 0, air = 0, tone = 0
  for (let i = 0; i < left.length; ++i) {
    const t = i/rate, u = t/seconds
    const speed = 1+.26/(1+Math.exp((u-.5)*32))
    phase += 32*speed/rate
    blades += 9.3*speed/rate
    tone += 783*speed/rate
    seed = (Math.imul(seed,1664525)+1013904223) >>> 0
    air += Math.min(1,13500/rate)*(seed/2147483648-1-air)
    const engine = .42*sin(phase)+sin(2*phase)+.65*sin(3*phase)+.3*sin(5*phase)+.08*sin(9*phase)
    const wind = .12+.88*(.5+.5*sin(blades))**4
    const amplitude = .04+.96/(1+((u-.5)*7)**2)
    const v = amplitude*(wind*(air*2.2+engine)+.35*engine+.14*sin(tone+.08*sin(3.7*t)))
    left[i] = v*(.4+.6*u)
    right[i] = v*(1-.6*u)
  }
  return [left,right]
}

// Three independent whistles with crossing glides and fast excursions
// in pitch. Their pan and level change much more slowly than their pitch.
export function aviary(rate,seconds = 7,voices = 3,seed = 323) {
  const left = new Float32Array(Math.round(seconds*rate)), right = left.slice()
  const sin = cycles => Math.sin(2*Math.PI*cycles)
  const phase = new Float64Array(voices)
  function random() {
    seed = (Math.imul(seed,1664525)+1013904223) >>> 0
    return seed/2147483648-1
  }
  for (let i = 0; i < left.length; ++i) {
    const t = i/rate
    let l = .028*random(), r = l+.022*random()
    for (let k = 0; k < voices; ++k) {
      const u = (t*(4.36+1.94*k)+.278*k)%1
      const level = Math.sin(Math.PI*Math.min(1,u*1.31))**1.12*(.56+.44*sin(.72*t+k*.41))/(1+k*.21)
      const hz = 2690+k*620+550*sin(u*1.1+.144*k+.11*sin(.55*t))+215*sin(t*(31.14+3.6*k)+.28*sin(7.6*t))
      phase[k] += hz/rate
      const call = level*sin(phase[k])
      const pan = voices === 1 ? 0 : (k%2 ? 1 : -1)*(.42+.25*sin(.73*t+k*.38))
      l += call*(1-pan)
      r += call*(1+pan)
    }
    left[i] = l*.45
    right[i] = r*.45
  }
  return [left,right]
}
