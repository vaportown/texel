// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {readFileSync, realpathSync} from 'node:fs'
import {chromium, webkit} from 'playwright-core'
import {pitchedTap,tap} from './tap.mjs'
import {catalog, editStrike, encodeWav, presets, readPreset, readWav} from '../index.mjs'
import {checkDials} from './dials.mjs'
import {checkMaker} from './maker.mjs'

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
const shots = process.env.VLINT_WALK_DIR ?? process.env.SHOTS
const wave = Float32Array.from({length: 48000}, (_, i) => .2 * Math.sin(i * 2 * Math.PI * 330 / 48000))
const file = {name: 'tone.wav', mimeType: 'audio/wav', buffer: Buffer.from(encodeWav([wave,wave]))}
for (const type of [chromium, webkit]) {
  const browser = await launch(type)
  let context
  try {
    context = await browser.newContext({offline: true, acceptDownloads: true})
    await checkDials(context, type.name(), shots)
    const page = await context.newPage()
    page.setDefaultTimeout(10000)
    const errors = []
    page.on('request', req => {
      if (req.url() !== pageURL && !req.url().startsWith('data:text/javascript;')) errors.push(req.url().slice(0,100))
    })
    page.on('pageerror', e => errors.push(e.message))
    page.on('console', m => { if (m.type() === 'error') console.error(m.text().slice(0,200)) })
    await page.addInitScript(() => {
      const start = AudioBufferSourceNode.prototype.start
      window.begin = []
      AudioBufferSourceNode.prototype.start = function (time,...rest) {
        window.begin.push([time,this.buffer.length])
        return start.call(this,time,...rest)
      }
      const original = AudioNode.prototype.connect
      AudioNode.prototype.connect = function (destination, ...args) {
        if (destination !== this.context.destination) return original.call(this, destination, ...args)
        const meter = this.context.createAnalyser(), mute = this.context.createGain()
        mute.gain.value = 0
        original.call(this, meter)
        original.call(meter, mute)
        original.call(mute, destination)
        const pcm = new Float32Array(meter.fftSize)
        window.meters ??= []
        window.meters.push(() => {
          meter.getFloatTimeDomainData(pcm)
          return pcm.some(x => Math.abs(x) > .001)
        })
        window.playing = () => window.meters.some(m=>m())
        return destination
      }
    })
    await page.goto(pageURL)
    await page.waitForSelector('texel-editor select')
    const panel = page.locator('texel-editor')
    const menu = panel.locator('select')
    assert.deepEqual(await menu.locator('option').allTextContents(),catalog.map(s=>s.name))
    assert.equal(await menu.locator('optgroup').count(),10)
    const times = await panel.evaluate(el => {
      const results = []
      for (const i of [6,8,17,24,25,26,27,30,33,46,48,52,55,59,0]) {
        const start = performance.now()
        el.choose(i)
        results.push(Math.round(performance.now()-start))
      }
      return results
    })
    console.log('First program load times (ms)', times.join(', '))
    const register = async () => page.waitForFunction(() => {
      const editor = document.querySelector('texel-editor')
      return editor.shadowRoot.querySelectorAll('[data-key]').length === (editor.clientWidth <= 680 ? 13 : 25)
    })
    for (const width of [320,390,820,1280]) {
      await page.setViewportSize({width, height: 900})
      await register()
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      if (shots) await page.screenshot({path: shots + '/' + type.name() + '-' + width + '.png',fullPage:true})
    }
    await menu.selectOption('4')
    if (shots) {
      await page.locator('texel-editor').screenshot({path: shots + '/' + type.name() + '-panel.png'})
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
    await menu.selectOption('18')
    assert.ok(await panel.locator('[data-key="33"]').isVisible())
    await menu.selectOption('6')
    assert.ok(await panel.locator('[data-key="57"]').isVisible())
    for (const width of [320,1280]) {
      await page.setViewportSize({width,height:900})
      await register()
      for (const [i,name] of ['Sound','Shape','Modulation','Space','Keys'].entries()) {
        const tab = panel.getByRole('tab',{name,exact:true})
        await tab.click()
        assert.equal(await tab.getAttribute('aria-selected'),'true')
        assert.equal(await panel.locator('input:visible').count(),7)
        const id = [0,8,15,22,29][i], knob = panel.locator('input[data-id="'+id+'"]')
        const initial = await knob.evaluate(k=>k.valueAsNumber)
        await knob.press('ArrowUp')
        assert.ok(Math.abs(await knob.evaluate(k=>k.valueAsNumber)-initial-.01)<.001,name)
        await knob.press('ArrowDown')
        assert.ok(await panel.evaluate(el => {
          const bounds = el.getBoundingClientRect()
          return [...el.shadowRoot.querySelectorAll('button,input,output,.control span')].every(k=>{
            const b = k.getBoundingClientRect()
            return !b.width || b.left>=bounds.left && b.right<=bounds.right && b.bottom<=bounds.bottom
          })
        }),name+' at '+width)
        if (shots) await panel.screenshot({path:shots+'/'+type.name()+'-'+name+'-'+width+'.png'})
      }
    }
    await panel.getByRole('tab',{name:'Sound'}).click()
    await panel.getByRole('tab',{name:'Sound'}).press('ArrowLeft')
    assert.equal(await panel.getByRole('tab',{name:'Keys'}).getAttribute('aria-selected'),'true')
    await panel.locator('[data-mode="0.5"]').click()
    await panel.evaluate(el => {
      window.strikes = []
      el.addEventListener('texel-change', e => {
        if (e.detail[0] === 9) window.strikes.push(e.detail[2])
      })
    })
    const key = panel.locator('[data-key="48"]')
    for (const y of [.15,.95]) {
      const b = await key.boundingBox()
      await page.mouse.click(b.x+4,b.y+y*b.height)
    }
    await page.keyboard.press('Shift+A')
    const strikes = await page.evaluate(()=>window.strikes)
    assert.ok(strikes.length === 3 && strikes[0] < .5 && strikes[1] > .9 && strikes[2] === .4, String(strikes))
    const loop = panel.locator('[data-id="33"]')
    await loop.click()
    assert.equal(await loop.getAttribute('aria-valuetext'),'Off')
    await loop.press('ArrowRight')
    assert.equal(await loop.getAttribute('aria-valuetext'),'On')
    await panel.getByRole('tab',{name:'Keys'}).press('Home')
    const downloadSound = async format => {
      await page.selectOption('#format',format)
      const ready = page.waitForEvent('download')
      await page.click('#save')
      const download = await ready
      const result = {bytes:readFileSync(await download.path()),name:download.suggestedFilename()}
      await download.delete()
      return result
    }
    await menu.selectOption('26')
    const scene = await downloadSound('vstpreset')
    assert.equal(scene.name,'Frozen lake.vstpreset')
    const stored = readPreset(scene.bytes)
    assert.equal(stored.detail===presets[26].detail,true,'Scene curves match the native bank')
    assert.deepEqual(stored.model,presets[26].model)
    await menu.selectOption('6')
    await page.locator('#file').setInputFiles(file)
    await page.waitForFunction(() => /Fitted/.test(document.querySelector('#status').textContent) ||
      document.querySelector('#status').hasAttribute('data-error'))
    assert.match(await page.innerText('#status'), /Fitted.*note/)
    assert.equal(await page.inputValue('#quality'),'detailed')
    assert.equal(await panel.evaluate(el=>el.map?.tones > 0),true)
    await page.click('#original')
    await page.waitForFunction(() => window.playing?.())
    await page.click('#fitted')
    assert.equal(await page.getAttribute('#fitted','aria-pressed'),'true')
    await page.click('#original')
    assert.equal(await page.getAttribute('#fitted','aria-pressed'),'false')
    const clocks = await page.evaluate(()=>window.begin)
    assert.equal(clocks.length,2)
    assert.deepEqual(clocks[0],clocks[1])
    assert.equal(clocks[0][1],48000)
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => !window.playing())
    await page.click('#play')
    await page.waitForFunction(() => window.playing?.() || document.querySelector('#status').hasAttribute('data-error'))
    assert.equal(await page.evaluate(() => window.playing?.()), true, await page.innerText('#status'))
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => !window.playing())
    await page.locator('input[data-id="2"]').press('ArrowUp')
    const preset = readPreset((await downloadSound('vstpreset')).bytes)
    assert.equal(preset.color, Math.fround(.51))
    assert.equal(preset.mode, 'note')
    assert.equal(preset.version, 2)
    const wav = (await downloadSound('wav')).bytes
    assert.equal(wav.readUInt16LE(34),24)
    assert.equal(readWav(wav).sampleRate,48000)
    assert.ok(readWav(wav).duration>1.2,'keep the release')
    const recipe = await downloadSound('design')
    const design = JSON.parse(recipe.bytes)
    assert.ok(design.tones.length && !design.model)
    design.name = 'An edited sound'
    await page.locator('#file').setInputFiles({name:recipe.name,mimeType:'application/json',buffer:Buffer.from(JSON.stringify(design))})
    await page.waitForFunction(()=>/Loaded An edited sound/.test(document.querySelector('#status').textContent))
    assert.equal((await menu.locator('option:checked').textContent()),'An edited sound')
    assert.equal((await page.locator('#excerpt').isHidden()),true)
    await page.locator('#file').setInputFiles({...file, buffer: file.buffer.subarray(0,33)})
    await page.waitForSelector('#status[data-error]')
    assert.equal(await page.locator('input[data-id="2"]').inputValue(), '0.51')
    const take = new Float32Array(48000*11)
    take.set(wave,48000*9)
    await page.locator('#file').setInputFiles({...file,name:'late.wav',buffer:Buffer.from(encodeWav([take,take]))})
    await page.waitForSelector('#excerpt:visible')
    await page.waitForFunction(()=>/Fitted/.test(document.querySelector('#status').textContent))
    assert.equal(await panel.evaluate(el=>el.duration),11)
    const bounds = await page.locator('texel-waveform').boundingBox()
    const drag = t=>page.mouse.move(bounds.x+bounds.width*t/11,bounds.y+.5*bounds.height)
    await drag(8.9)
    await page.mouse.down()
    await drag(10.1)
    await page.mouse.up()
    assert.ok(await page.isDisabled('#fitted'))
    assert.ok(Math.abs(Number(await page.inputValue('#start'))-8.9)<.06)
    assert.ok(Math.abs(Number(await page.inputValue('#length'))-1.2)<.06)
    await page.selectOption('#quality','compact')
    await page.locator('#start').fill('9')
    await page.locator('#length').fill('1')
    await page.click('#fit')
    await page.waitForFunction(()=>/Fitted/.test(document.querySelector('#status').textContent))
    const compact = readPreset((await downloadSound('vstpreset')).bytes)
    assert.equal(compact.version,1)
    assert.equal(compact.duration,1)
    assert.equal(compact.mode,'note')
    assert.ok(await page.isEnabled('#fitted'))
    await page.selectOption('#quality','detailed')
    for (const width of [320,1280]) {
      await page.setViewportSize({width,height:900})
      await register()
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      if (shots) await page.screenshot({path:shots+'/'+type.name()+'-trim-'+width+'.png',fullPage:true})
    }
    await page.evaluate(() => {
      document.querySelector('#fit').click()
      document.querySelector('#cancel').click()
    })
    assert.match(await page.innerText('#status'),/canceled/i)
    assert.equal(await panel.evaluate(el=>el.duration),1)
    assert.equal(await panel.evaluate(el=>Boolean(el.map)),false)
    await page.click('#remove')
    assert.ok(await page.locator('#excerpt').isHidden())
    await panel.getByRole('tab',{name:'Space'}).click()
    await panel.locator('[data-id="28"]').press('ArrowUp')
    assert.equal(readPreset((await downloadSound('vstpreset')).bytes).space,Math.fround(.01))
    await page.click('#reset')
    assert.equal(readPreset((await downloadSound('vstpreset')).bytes).version,1)

    const strike = panel.getByRole('tab',{name:'Strike'})
    assert.ok(await strike.isHidden())
    await page.locator('#file').setInputFiles({...file,name:'cup.wav',buffer:Buffer.from(encodeWav(tap()))})
    await page.waitForFunction(()=>/Fitted.*hit/.test(document.querySelector('#status').textContent))
    const unedited = readPreset((await downloadSound('vstpreset')).bytes)
    await strike.click()
    assert.ok(await page.locator('#edited').isHidden())
    await panel.getByRole('button',{name:'Soft mallet'}).click()
    assert.ok(await page.locator('#edited').isVisible())
    assert.ok(await page.isEnabled('#reset'))
    const softer = readPreset((await downloadSound('vstpreset')).bytes)
    assert.equal(softer.detail === editStrike(unedited,{hardness:0}).detail,true)
    await page.evaluate(()=>window.begin.length=0)
    await page.click('#edited')
    await page.waitForFunction(()=>window.playing?.())
    await page.click('#original')
    await page.click('#fitted')
    const starts = await page.evaluate(()=>window.begin)
    assert.equal(starts.length,3)
    assert.deepEqual(starts[0],starts[1])
    assert.deepEqual(starts[1],starts[2])
    assert.equal(starts[2][1],43200)
    await panel.getByRole('button',{name:'Hard stick'}).click()
    assert.equal(await page.getAttribute('#fitted','aria-pressed'),'false')
    await panel.getByRole('slider',{name:'Body damping'}).press('ArrowRight')
    const hard = readPreset((await downloadSound('vstpreset')).bytes)
    assert.equal(hard.detail === editStrike(unedited,{hardness:1,damping:.01}).detail,true)
    for (const width of [320,375,700,1280]) {
      await page.setViewportSize({width,height:960})
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth))
      assert.ok(await panel.evaluate(el=>[...el.shadowRoot.querySelectorAll('.pages button,.strike button,.strike input')]
        .every(node=>node.offsetWidth && node.getBoundingClientRect().right <= el.getBoundingClientRect().right)))
      if (shots) await page.screenshot({path:shots+'/'+type.name()+'-strike-'+width+'.png',fullPage:true})
    }
    await panel.getByRole('button',{name:'Reset strike'}).click()
    assert.ok(await page.locator('#edited').isHidden())
    assert.ok(await page.isDisabled('#reset'))
    assert.deepEqual(readPreset((await downloadSound('vstpreset')).bytes),unedited)
    await panel.getByRole('button',{name:'Soft mallet'}).click()
    await panel.locator('[data-mode="0.5"]').click()
    assert.ok(await strike.isHidden())
    assert.ok(await page.locator('#edited').isHidden())
    await panel.locator('[data-mode="0"]').click()
    await page.click('#reset')
    await strike.click()
    assert.equal(await panel.locator('#hardness').inputValue(),'50')

    const mono = pitchedTap()
    const pitched = encodeWav([mono,mono],16000,{format:'float32'})
    await page.locator('#file').setInputFiles({...file,name:'pitched.wav',buffer:Buffer.from(pitched)})
    await page.waitForFunction(()=>/Fitted.*note/.test(document.querySelector('#status').textContent))
    assert.ok(await strike.isHidden())
    await panel.locator('[data-mode="0"]').click()
    await strike.click()
    await panel.getByRole('button',{name:'Hard stick'}).click()
    assert.ok(await page.locator('#edited').isVisible())
    await page.evaluate(()=>window.begin.length=0)
    await page.click('#edited')
    await page.waitForFunction(()=>window.begin.length === 3)
    assert.deepEqual(await page.evaluate(()=>window.begin.map(x=>x[1])),[4800,4800,4800])
    await panel.locator('[data-mode="0.5"]').click()
    assert.ok(await page.locator('#edited').isHidden())
    assert.equal(await page.getAttribute('#edited','aria-pressed'),'false')
    assert.deepEqual(errors, [])
    console.log('Offline fit, matched comparison, trim, playback, edit, export, and recovery passed.')
    await checkMaker(page,type.name(),shots)
    assert.deepEqual(errors, [])
  } finally {
    try { await context?.close() } finally { await browser.close() }
  }
}
