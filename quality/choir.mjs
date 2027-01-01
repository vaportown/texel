// SPDX-License-Identifier: MIT
// A set of detuned, independent oscillators. Recreate the same patch
// at other keys without time-shifting a recording. Pitch and beat rate
// follow the keyboard, while the LFO rates follow the source clock.
export const ensembles = {
  close: {frequencies:[132.807,133.757], rates:[5.68,5.86], amount:.105, pan:0, duration:4.7, tones:9},
  shallow: {frequencies:[166.23,166.64], rates:[.89,.76], amount:.036, pan:.5, duration:4.8, tones:10},
  triple: {frequencies:[195.21,196.13,197.01], rates:[.78,.69,.95], amount:.085, pan:0, duration:4.3, tones:9},
  quartet: {frequencies:[173.87,174.24,174.63,175], rates:[4.5,5.7,5.3,4.2], amount:.01, pan:.68, duration:4.5, tones:11},
  deep: {frequencies:[219.46,220.46], rates:[.86,.99], amount:.23, pan:.81, duration:4.3, tones:8},
  drift: {frequencies:[156.39,157.04,157.63,158.25,158.81,159.43],
    rates:[.76,.91,.87,.78,1.03,.89], amount:.098, pan:.84, duration:5.72, tones:8},
  swarm: {frequencies:[195.17,195.76,196.31,196.88,197.46,198.01,198.61,199.12,199.7],
    rates:[.74,.89,.81,.85,.97,.78,.86,1.02,1.11], amount:.011, pan:.75, duration:4.6, tones:14},
}

export function choir(name,rate,semitones=0,stretch=1) {
  const {frequencies,rates,amount,pan,duration,tones} = ensembles[name]
  const turn = 2*Math.PI
  const scale = 2**(semitones/12)*stretch
  const left = new Float32Array(Math.round(rate*duration*stretch)), right = left.slice()
  let seed = 163971
  const random = () => (seed = Math.imul(1664525,seed)+1013904223|0)/2147483648
  for (const [i,hz] of frequencies.entries()) {
    for (let h = 1; h <= tones; ++h) {
      const azimuth = pan*(.65*(2*i/(frequencies.length-1)-1)+.35*random())
      const phase = random(), level = h**(-.89+.11*random()), lag = random()
      const slow = .08+.04*random(), depth = .37+.15*random()
      for (let j = 0; j < left.length; ++j) {
        const t = j/(rate*stretch)
        const wave = scale*h*(hz*t+amount*Math.sin(turn*rates[i]*t))
        const amplitude = level*(1+depth*Math.sin(turn*(slow*t+lag)))
        const v = Math.sin(turn*(wave+phase))*amplitude
        left[j] += v*(1-azimuth)
        right[j] += v*(1+azimuth)
      }
    }
  }
  for (let j = 0; j < left.length; ++j) {
    const t = j/(rate*stretch)
    const gain = (1-Math.exp(-4.1*t))*(1-Math.exp(-7*(duration-t)))*.045
    left[j] *= gain
    right[j] *= gain
  }
  return [left,right]
}
