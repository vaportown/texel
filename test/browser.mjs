// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {readFileSync, realpathSync} from 'node:fs'
import {chromium, webkit} from 'playwright-core'
import {encodeWav, readPreset} from '../index.mjs'

const {registry, server} = createRequire(import.meta.url)('playwright-core/lib/coreBundle')
async function launch(type) {
  const shell = type === webkit ? 'webkit' : 'chromium-headless-shell'
  const path = registry.registry.findExecutable(shell).executablePathOrDie()
  assert.equal(path, realpathSync(path))
  assert.doesNotMatch(path, /Google Chrome\.app/)
  const options = {headless: true}
  if (type === chromium) {
    const runtime = server.createPlaywright({sdkLanguage:'javascript', isInternalPlaywright:true})
    const args = await runtime.chromium.defaultArgs(options, false, '')
    const flags = args.filter(a => a.startsWith('--disable-features='))
    assert.equal(flags.length, 1)
    assert.ok(args.includes('--mute-audio'))
    const features = new Set(flags[0].split('=')[1].split(','))
    features.add('PaintHolding')
    features.add('MacAppCodeSignClone')
    options.chromiumSandbox = true
    options.ignoreDefaultArgs = flags
    options.args = ['--disable-features=' + [...features].join(',')]
  }
  const browser = await type.launch(options)
  console.log(path, browser.version())
  return browser
}

const pageURL = new URL('../dist/Texel.html', import.meta.url).href
const wave = Float32Array.from({length: 48000}, (_, i) => .2 * Math.sin(i * 2 * Math.PI * 330 / 48000))
const file = {name: 'tone.wav', mimeType: 'audio/wav', buffer: Buffer.from(encodeWav([wave,wave]))}
for (const type of [chromium, webkit]) {
  const browser = await launch(type)
  let context
  try {
    context = await browser.newContext({offline: true, acceptDownloads: true})
    const page = await context.newPage()
    page.setDefaultTimeout(10000)
    const errors = []
    page.on('request', req => {
      if (req.url() !== pageURL && !req.url().startsWith('data:text/javascript;')) errors.push(req.url().slice(0,100))
    })
    page.on('pageerror', e => errors.push(e.message))
    page.on('console', m => { if (m.type() === 'error') console.error(m.text().slice(0,200)) })
    await page.addInitScript(() => {
      const original = AudioNode.prototype.connect
      AudioNode.prototype.connect = function (destination, ...args) {
        if (destination !== this.context.destination) return original.call(this, destination, ...args)
        const meter = this.context.createAnalyser(), mute = this.context.createGain()
        mute.gain.value = 0
        original.call(this, meter)
        original.call(meter, mute)
        original.call(mute, destination)
        const pcm = new Float32Array(meter.fftSize)
        window.playing = () => {
          meter.getFloatTimeDomainData(pcm)
          return pcm.some(x => Math.abs(x) > .001)
        }
        return destination
      }
    })
    await page.goto(pageURL)
    await page.waitForSelector('texel-editor select')
    for (const width of [320,390,820,1280]) {
      await page.setViewportSize({width, height: 900})
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      if (process.env.SHOTS) await page.screenshot({path: process.env.SHOTS + '/' + type.name() + '-' + width + '.png'})
    }
    await page.locator('texel-editor select').selectOption('4')
    if (process.env.SHOTS) {
      await page.locator('texel-editor').screenshot({path: process.env.SHOTS + '/' + type.name() + '-panel.png'})
    }
    // A modifier can change the glyph between key-down and key-up.
    const held = await page.evaluate(() => {
      const editor = document.querySelector('texel-editor')
      const events = []
      const record = e => {
        events.push(e.detail.slice(0,2))
        e.stopImmediatePropagation()
      }
      editor.addEventListener('texel-change', record, true)
      for (const [code, key, shifted] of [['Semicolon',';',':'], ['KeyA','a','å']]) {
        window.dispatchEvent(new KeyboardEvent('keydown', {code, key}))
        window.dispatchEvent(new KeyboardEvent('keyup', {code, key:shifted, shiftKey:true}))
      }
      editor.removeEventListener('texel-change', record, true)
      return {events, count:editor.held.size}
    })
    assert.deepEqual(held, {events:[[9,76],[10,76],[9,60],[10,60]], count:0})
    await page.locator('#file').setInputFiles(file)
    await page.waitForFunction(() => /Fitted/.test(document.querySelector('#status').textContent) ||
      document.querySelector('#status').hasAttribute('data-error'))
    assert.match(await page.innerText('#status'), /Fitted.*note/)
    await page.click('#play')
    await page.waitForFunction(() => window.playing?.() || document.querySelector('#status').hasAttribute('data-error'))
    assert.equal(await page.evaluate(() => window.playing?.()), true, await page.innerText('#status'))
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => !window.playing())
    await page.locator('input[data-id="2"]').press('ArrowUp')
    await page.selectOption('#format','vstpreset')
    const ready = page.waitForEvent('download')
    await page.click('#save')
    const download = await ready
    const preset = readPreset(readFileSync(await download.path()))
    await download.delete()
    assert.equal(preset.color, Math.fround(.51))
    assert.equal(preset.mode, 'note')
    await page.locator('#file').setInputFiles({...file, buffer: file.buffer.subarray(0,33)})
    await page.waitForSelector('#status[data-error]')
    assert.equal(await page.locator('input[data-id="2"]').inputValue(), '0.51')
    assert.deepEqual(errors, [])
    console.log('Offline fit, playback, edit, preset export, and recovery passed.')
  } finally {
    try { await context?.close() } finally { await browser.close() }
  }
}
