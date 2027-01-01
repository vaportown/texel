// SPDX-License-Identifier: MIT
// Synthetic reference signals. None call the model, its analyzer, or the synth.
// Render each at its original key in Hit mode to measure the full first pass.
const turn = 2 * Math.PI
const sin = cycles => Math.sin(turn * cycles)
const cos = cycles => Math.cos(turn * cycles)

export function source(name, rate = 48000, seed = 61) {
  function noise() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 2147483648 - 1
  }
  function stereo(seconds, sample) {
    const left = new Float32Array(Math.round(seconds * rate)), right = left.slice()
    let peak = 0
    for (let i = 0; i < left.length; ++i) {
      const v = sample(i / rate, i)
      left[i] = typeof v === 'number' ? v : v[0]
      right[i] = typeof v === 'number' ? v : v[1]
      peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]))
    }
    return [left, right].map(channel => channel.map(v => v * .75 / peak))
  }
  function lowpass(hz) {
    let value = 0
    const gain = 1 - Math.exp(-turn * hz / rate)
    return x => (value += gain * (x - value))
  }

  switch (name) {
    case 'pad': {
      // Three held pitches, two detunings, different filter sweeps and pan.
      const pipes = []
      for (const [j, hz] of [146.83, 220, 349.23].entries()) {
        for (const side of [-1, 1]) for (let h = 1; h <= 9; ++h) {
          pipes.push({hz: (hz + side * (1.43 + j * .57)) * h, h, phase: noise(), pan: .65 * side,
            rate: .12 + .075 * j + .042 * side, gain: h ** -.83})
        }
      }
      return stereo(6, t => {
        let l = 0, r = 0
        for (const p of pipes) {
          const a = .6 + .4 * sin(p.rate * t + p.h * .09)
          const v = p.gain * a * sin(p.hz * t + p.phase + .14 * sin(p.rate * 3 * t))
          l += (1 - p.pan) * v
          r += (1 + p.pan) * v
        }
        const env = (1 - Math.exp(-3 * t)) * (1 - Math.exp(-3 * (6 - t)))
        return [l * env, r * env]
      })
    }
    case 'stack': {
      // Equal energy in 32 distinct stationary modes. No underlying triad.
      return stereo(1.5, t => {
        let x = 0
        for (let h = 1; h <= 32; ++h) x += sin((97.31 * h + 2.3 * h * h) * t + .075 * h * h)
        return x
      })
    }
    case 'pulse': {
      // Vary the duty cycle and cutoff of a band-limited pulse wave.
      return stereo(2, t => {
        let x = 0
        const width = .3 + .2 * sin(.62 * t), cutoff = 21 + 16 * sin(.49 * t)
        for (let h = 1; h <= 42; ++h) {
          x += cos(130.81 * t * h) * sin(.5 * h * width) / (h * (1 + (h / cutoff) ** 4))
        }
        return x
      })
    }
    case 'saw': return stereo(1.8, t => {
      // The discontinuity repeats every 26 ms. The source is sustained.
      let x = 0
      for (let k = 1; k <= 100; ++k) x += sin((38*t + .021*sin(2*t))*k)/k
      return x
    })
    case 'sub': return stereo(2, t => {
      const p = 32.7 * t + .09 * sin(1.1 * t)
      return sin(p) + .36 * sin(2 * p) - .28 * sin(3 * p)
    })
    case 'ring': return stereo(1.9, t =>
      sin(391.53 * t + .47 * Math.exp(-3.9 * t) * sin(574.1 * t)) * Math.exp(-2.81 * t))
    case 'jet': return stereo(1.4, t =>
      sin(83 * t + 3800 * t ** 2 + .08 * sin(13 * t)) * Math.min(1, 8 * t, 6 * (1.4 - t)))
    case 'orbit': return stereo(2.8, t =>
      [sin(t * 440), sin(t * 440 + .5 * cos(.36 * t))])
    case 'polarity': return stereo(1, t => {
      const v = sin(t * 275) + .5 * sin(t * 987)
      return [v, -v]
    })
    case 'trills': {
      // Overlapping calls with no common fundamental or pulse period.
      const voices = Array.from({length: 20}, () => ({
        hz: 2800 + noise()*190, speed: 19 + 6*noise(), phase: .55*noise(),
        gain: .6 + .5*noise(), rate: 1 + .3*noise(),
      }))
      return stereo(6, t => {
        let x = 0
        for (const {hz, speed, phase, gain, rate} of voices) {
          const vibrato = sin(speed*t+phase)
          x += gain*sin(hz*t+vibrato)*(.52+.48*vibrato)**3*(.53+.47*sin(rate*t+phase))**3
        }
        return x
      })
    }
    case 'rattle': return stereo(4, t => {
      const part = (41*t + t*t + .3*sin(7*t)) % 1
      return Math.exp(-14*part)*(noise()+.32*sin(5436*t))
    })
    case 'gusts': {
      const wind = lowpass(330), leaf = lowpass(3200), reed = lowpass(2000)
      return stereo(5, t => {
        const swell = .45 + .38 * sin(.38 * t) + .12 * sin(1.14 * t)
        const w = 2 * wind(noise()) * swell
        const l = noise(), r = noise()
        return [w + .18 * (l - leaf(l)) * swell ** 2, w + .17 * (r - reed(r)) * swell ** 3]
      })
    }
    case 'room': {
      // Same low-frequency air in both channels, opposite high frequencies.
      const a = lowpass(600), b = lowpass(600), c = lowpass(4100), d = lowpass(4100)
      return stereo(2, () => {
        const low = 5 * b(a(noise())), v = noise(), h = v - c(v), high = h - d(h)
        return [low + high, low - high]
      })
    }
    case 'sleet': {
      const drops = Array.from({length: 52}, () => ({
        start: 2 + 1.96 * noise(), level: .6 + .4 * noise(), pan: .95 * noise(), hz: 3900 + 2400 * noise(),
      }))
      return stereo(4, t => {
        let l = .015 * noise(), r = .015 * noise()
        for (const drop of drops) {
          const u = t - drop.start
          if (u < 0 || u > .09) continue
          const a = drop.level * Math.exp(-62 * u) * (sin(drop.hz * u + 3600 * u * u) + .4 * noise())
          l += (1 - drop.pan) * a
          r += (1 + drop.pan) * a
        }
        return [l, r]
      })
    }
    case 'latch': return stereo(8, t => {
      let l = 0, r = 0
      for (const [start, pitch, pan, decay] of contacts) {
        const u = t - start
        if (u < 0 || u >= .075) continue
        const value = Math.exp(-u * decay) * (.37 * sin(pitch * u) + .25 * sin(pitch * 1.673 * u) +
          .8 * noise() * Math.exp(-400 * u))
        l += (1 - pan) * value
        r += (1 + pan) * value
      }
      return [l, r]
    })
    case 'cloth': {
      const rub = lowpass(1150), dust = lowpass(5400)
      return stereo(3, t => {
        const v = noise()
        const grain = (.55 + .4 * cos(31 * t + 2 * sin(t))) * (v - dust(v))
        const w = rub(v)
        if (t > 1.22 && t < 1.63) return 0
        return (.1 + .8 * sin(.92 * t) ** 6) * (w + (.85 + .68 * sin(.7 * t)) * grain)
      })
    }
    case 'spark': return stereo(.65, t => Math.exp(-5 * t) *
      (sin(15800 * t) + .55 * sin(17200 * t) + .035 * noise()))
    case 'kick': return stereo(.8, t => Math.exp(-7 * t) *
      (sin(47 * t + 6.8 * (1 - Math.exp(-t * 29))) + Math.exp(-580 * t) * noise()))
    case 'reed': return stereo(1.5, t => {
      const phase = 294 * t + .13 * sin(5.6 * t)
      return (sin(phase) + .33 * sin(3 * phase) + .18 * sin(5 * phase) + .08 * sin(7 * phase) +
        .065 * noise()) * (1 - Math.exp(-58 * t))
    })
    default: throw new Error('Unknown example ' + name)
  }
}

export const contacts = [
  [.047, 1020, -.62, 102], [.241, 670, .33, 160], [.275, 3150, .5, 230],
  [2.091, 2790, .23, 210], [2.201, 430, -.51, 140], [4.372, 511, -.39, 234],
  [6.119, 1241, .54, 230], [6.153, 3480, -.75, 203], [7.846, 2210, .68, 130],
]
export const examples = ['pad', 'stack', 'pulse', 'saw', 'sub', 'ring', 'jet', 'orbit', 'polarity',
  'trills', 'rattle', 'gusts', 'room', 'sleet', 'latch', 'cloth', 'spark', 'kick', 'reed']
