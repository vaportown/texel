// SPDX-License-Identifier: MIT
// A separate, unpadded Fourier transform for the listening fixtures.
// Use symmetric Hann windows and both stereo channels. Keep only the
// current frame, so the comparison also fits long soundscapes.
function spectrum(size) {
  const real = new Float64Array(size), imag = new Float64Array(size)
  const index = new Uint16Array(size)
  const window = new Float64Array(size)
  const cos = new Float64Array(size / 2), sin = new Float64Array(size / 2)
  for (let i = 0; i < size; ++i) {
    window[i] = .5 - .5 * Math.cos(2 * Math.PI * i / (size - 1))
    index[i] = (index[i >> 1] >> 1) | ((i & 1) * size / 2)
  }
  for (let i = 0; i < size / 2; ++i) {
    cos[i] = Math.cos(2 * Math.PI * i / size)
    sin[i] = -Math.sin(2 * Math.PI * i / size)
  }
  return (input, center, output) => {
    const start = center - size / 2
    real.fill(0)
    imag.fill(0)
    for (let j = Math.max(0, -start); j < Math.min(size, input.length - start); ++j) {
      real[index[j]] = input[start+j] * window[j]
    }
    for (let step = 2; step <= size; step *= 2) {
      const half = step / 2
      for (let i = 0; i < size; i += step) {
        for (let j = 0, k = 0; j < half; ++j, k += size/step) {
          const l = i+j, r = l+half
          const re = cos[k] * real[r] - sin[k] * imag[r]
          const im = sin[k] * real[r] + cos[k] * imag[r]
          real[r] = real[l] - re
          imag[r] = imag[l] - im
          real[l] += re
          imag[l] += im
        }
      }
    }
    for (let j = 0; j < output.length; ++j) output[j] = Math.sqrt(real[j]**2 + imag[j]**2)
  }
}

// Two draws of the same noise can disagree in every Fourier bin.
// Group power into third octaves as a second test of noise color.
function bandEnds(size,rate) {
  const ends = []
  for (let j = 0; j <= size/2; ++j) {
    const hz = j*rate/size
    const band = Math.round(3*Math.log2(Math.max(1,hz/31.5)))
    ends[band] = j+1
  }
  return ends.filter(Boolean)
}
function spectralError(source, output, size, gain, overlap, ends) {
  const magnitude = spectrum(size)
  const a = new Float64Array(size/2 + 1), b = new Float64Array(a.length)
  let error = 0, power = 0, average = 0, bands = 0
  for (let side = 0; side < 2; ++side) {
    const p = new Float64Array(a.length), q = new Float64Array(a.length)
    for (let i = 0; i <= source[side].length; i += size / overlap) {
      magnitude(source[side], i, a)
      magnitude(output[side], i, b)
      for (let j = 0; j < a.length; ++j) {
        const v = b[j] * gain
        error += (a[j] - v) ** 2
        p[j] += a[j] * a[j]
        q[j] += v * v
      }
      if (ends) {
        let j = 0
        for (const end of ends) {
          let x = 0, y = 0
          for (; j < end; ++j) {
            x += a[j]**2
            y += b[j]**2
          }
          bands += (Math.sqrt(x) - gain*Math.sqrt(y))**2
        }
      }
    }
    for (let i = 0; i < a.length; ++i) {
      power += p[i]
      average += (Math.sqrt(p[i]) - Math.sqrt(q[i])) ** 2
    }
  }
  return {error: Math.sqrt(error/power), average: Math.sqrt(average/power), bands: Math.sqrt(bands/power)}
}

function energy(audio) {
  let sum = 0
  for (const channel of audio) for (let i = 0; i < channel.length; ++i) sum += channel[i] * channel[i]
  return sum
}

function levelError(source, output, size, gain, stereo = false) {
  let power = 0, error = 0
  for (let side = 0; side < 2; ++side) {
    const x = source[side], y = output[side]
    const sign = side ? -1 : 1
    for (let i = 0; i < x.length; i += size) {
      let a = 0, b = 0
      const end = Math.min(i+size,x.length)
      for (let j = i; j < end; ++j) {
        const u = stereo ? x[j] + sign*source[1-side][j] : x[j]
        const v = stereo ? y[j] + sign*output[1-side][j] : y[j]
        a += u * u
        b += v * v
      }
      power += a
      error += (Math.sqrt(a) - gain * Math.sqrt(b)) ** 2
    }
  }
  return Math.sqrt(error/Math.max(power, 1e-30))
}

// Match the overall level once, never per channel, frame, or frequency.
export function measure(source, output, rate, overlap = 4) {
  const n = source[0].length
  if (!n || !(rate >= 8000 && rate <= 384000) || source.length !== 2 || output.length !== 2 ||
      [...source, ...output].some(x => x.length !== n) || ![2,4].includes(overlap)) {
    throw new Error('Use matching stereo signals and two or four windows per frame.')
  }
  const gain = Math.sqrt(energy(source) / energy(output))
  if (!(gain > 0 && Number.isFinite(gain))) throw new Error('A comparison signal is silent or non-finite.')
  const sizes = [256, 1024, 4096, 8192]
  const errors = sizes.map(size => spectralError(source, output, size, gain, overlap,
    size === 4096 ? bandEnds(size,rate) : undefined))
  const level = ms => levelError(source, output, Math.round(rate * ms / 1000), gain)
  return {
    spectrum: errors.reduce((s, m) => s + m.error, 0) / sizes.length,
    average: errors.at(-1).average,
    level5: level(5),
    level50: level(50),
    bands: errors[sizes.indexOf(4096)].bands,
    image: levelError(source,output,Math.round(rate*.02),gain,true),
  }
}
