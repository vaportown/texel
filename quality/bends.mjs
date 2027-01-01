// SPDX-License-Identifier: MIT
// Regenerate the oscillators at the new key. The pitch bends and the
// timbre automation share a clock but only the former change pitch.
const turn = 2*Math.PI
const sin = cycles => Math.sin(turn * cycles)
export const bends = {
  growl:{root:33,hz:55,duration:3.4,depth:.55,speed:.38,partials:39},
  wind:{root:64,hz:329.63,duration:3.7,depth:.1,speed:5.2,partials:13},
  pulse:{root:48,hz:130.81,duration:2,depth:0,speed:0,partials:36},
  slide:{root:49,hz:138.59,duration:2.2,depth:.13,speed:4,partials:11},
  hollow:{root:41,hz:87.31,duration:2.8,depth:.19,speed:.71,partials:26},
  suppressed:{root:45,hz:110,duration:2.7,depth:.27,speed:1.45,partials:16},
}

export function bend(name,rate,semitones = 0,stretch = 1) {
  const {hz,depth,speed,duration,partials} = bends[name]
  const left = new Float32Array(Math.round(rate*duration*stretch)), right = left.slice()
  let peak = 0
  for (let i = 0; i < left.length; ++i) {
    const t = i/(rate*stretch)
    const glide = name === 'slide' ? 37.1*t*t : 0
    const angle = (hz*t+glide+depth*sin(t*speed))*stretch*2**(semitones/12)
    let l = 0, r = 0
    for (let h = 1; h <= partials; ++h) {
      if (name === 'suppressed' && h < 3) continue
      const pan = name === 'pulse' ? 0 : .32*sin(.173*h)
      let level = h**-.82
      if (name === 'growl') level *= 1+.84*sin(t*2.4+.048*h)
      if (name === 'wind') level *= 1+.25*sin(t*2.6+.08*h)
      if (name === 'hollow' && h === 1) level *= 1+.94*sin(t*1.51)
      if (name === 'pulse') level *= sin(.5*h*(.31+.22*sin(.62*t)))/(1+(h/(19+13*sin(.49*t)))**4)
      const sample = level*sin(h*angle + .031*h*h)
      l += (1-pan)*sample
      r += (1+pan)*sample
    }
    left[i] = l
    right[i] = r
    peak = Math.max(peak,Math.abs(l),Math.abs(r))
  }
  return [left.map(x=>x*.82/peak),right.map(x=>x*.82/peak)]
}
