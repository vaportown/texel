// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { readWav, readMovement, readInstrument, encodeWav, readPreset, readPerformancePreset,
  performancePreset, readPerformanceProgram } from '../index.mjs'

export async function checkMaker(page, label, shots) {
  const root = page.locator('texel-maker'),
    get = (id) => root.locator('#' + id)
  const click = (id) => get(id).click()
  const done = async () => {
    await get('cancel').waitFor({ state: 'hidden', timeout: 90000 })
    const msg = await get('notice').textContent()
    assert.equal(await get('notice').getAttribute('data-error'), null, msg)
  }
  const save = async (kind) => {
    await get('output').selectOption(kind)
    const event = page.waitForEvent('download', { timeout: 60000 })
    await click('save')
    const file = await event
    const bytes = readFileSync(await file.path())
    await done()
    return bytes
  }
  const listen = async () => {
    await click('play')
    await page.waitForFunction(() => window.playing?.())
    await click('stop')
    await page.waitForFunction(() => !window.playing())
  }
  const screen = async (width, name) => {
    await page.setViewportSize({ width, height: 915 })
    await root.locator('dialog').evaluate((d) => {
      d.scrollTop = 0
    })
    if (shots) await page.screenshot({ path: shots + '/' + label + '-maker-' + name + '-' + width + '.png' })
    const [w, c] = await root.locator('dialog').evaluate((d) => [d.scrollWidth, d.clientWidth])
    assert(w <= c + 1, 'Overflow ' + name + ' ' + w + ' / ' + c)
  }
  await page.setViewportSize({ width: 1280, height: 915 })
  await page.click('#maker')
  await done()
  for (const width of [320, 390, 820, 1280]) await screen(width, 'motion')
  await listen()
  // Exercise the same button with two independent contacts. Synthetic
  // PointerEvents have no OS capture, so stub only that platform call.
  const contacts = await root.evaluate((host) => {
    const events = []
    const send = MessagePort.prototype.postMessage
    MessagePort.prototype.postMessage = function (data, ...args) {
      if (data?.args) events.push([data.type, data.args.at(-1)])
      return send.call(this, data, ...args)
    }
    const key = host.shadowRoot.querySelector('#keys button')
    const pad = host.shadowRoot.querySelector('#face')
    const fire = (el, type, pointerId) =>
      el.dispatchEvent(new PointerEvent(type, { pointerId, button: 0, clientX: 160, clientY: 220 }))
    key.setPointerCapture = pad.setPointerCapture = () => {}
    try {
      fire(key, 'pointerdown', 1)
      fire(key, 'pointerdown', 2)
      fire(key, 'pointercancel', 1)
      fire(key, 'lostpointercapture', 2)
      const released = !key.hasAttribute('data-playing')
      fire(pad, 'pointerdown', 3)
      fire(pad, 'pointercancel', 3)
      return { released, events }
    } finally {
      delete key.setPointerCapture
      delete pad.setPointerCapture
      MessagePort.prototype.postMessage = send
    }
  })
  assert(contacts.released, JSON.stringify(contacts.events))
  assert.deepEqual(
    contacts.events.slice(0, 4).map((e) => e[0]),
    ['on', 'on', 'off', 'off']
  )
  assert.equal(contacts.events.at(-1)[0], 'follow')
  await click('stop')
  const seed = await get('seed').inputValue()
  await get('seed').fill('0')
  await get('seed').blur()
  await get('cancel').waitFor({ state: 'hidden' })
  assert.equal(await get('notice').getAttribute('data-error'), '')
  assert.equal(await get('seed').inputValue(), seed)
  await listen()
  const box = await get('face').boundingBox()
  const move = (x, y) => page.mouse.move(box.x + x * box.width, box.y + y * box.height, { steps: 6 })
  await move(0.1, 0.8)
  await page.mouse.down()
  await move(0.45, 0.3)
  await move(0.85, 0.5)
  await page.mouse.up()
  const saved = await save('json')
  const path = readMovement(saved)
  assert(path.points.length >= 2 && path.points.at(-1)[0] < 3.5)
  assert.deepEqual(readPerformancePreset(await save('performance')), path)
  await click('undo')
  await get('mode').selectOption('phase')
  await done()
  await listen()
  const v = readPreset(await save('preset'))
  assert.equal(v.mode, 'hit')
  await get('mode').selectOption('grains')
  await done()
  await listen()
  await click('test')
  await done()
  assert.equal(await get('players').locator('button').count(), 2)
  assert.equal(await get('trialTable').textContent(), '')
  await get('votes').getByText('Tie').click()
  assert.match(await get('trialTable').textContent(), /Fixed position/)
  await click('keysTab')
  await done()
  for (const width of [320, 1280]) await screen(width, 'keys')
  await click('build')
  await click('cancel')
  assert(await get('play').isDisabled())
  await click('build')
  await done()
  await listen()
  const keys = readInstrument(await save('json'))
  const full = await save('performance')
  assert.deepEqual(readPerformancePreset(full), keys)
  const controls = { color: Math.fround(0.1217), motion: Math.fround(0.93) }
  const preset = (file) => ({ name: 'track.vstpreset', mimeType: 'application/octet-stream',
    buffer: Buffer.from(performancePreset(file, controls)) })
  const checkControls = async () => {
    assert(await get('mixer').isVisible())
    assert.match(await get('mixer').textContent(), /Color 12.17%.*Motion 93%/)
    assert.deepEqual(readPerformanceProgram(await save('performance')).controls, controls)
  }
  assert.equal(keys.takes.length, 4)
  assert.deepEqual(keys.clips, [])
  const wav = readWav(await save('wav'))
  assert.equal(wav.duration, 1.25)
  assert(wav.channels[0].some((v) => Math.abs(v) > 0.002))
  await click('close')
  await page.locator('#file').setInputFiles(preset(keys))
  await root.locator('dialog').waitFor()
  await done()
  assert.equal(await get('keysTab').getAttribute('aria-pressed'), 'true')
  await checkControls()
  await click('build')
  await done()
  await checkControls()
  await get('json').setInputFiles(preset(path))
  await done()
  await checkControls()
  await click('flat')
  await checkControls()
  await click('keysTab')
  await done()
  await checkControls()
  await get('against').selectOption('nearest')
  await click('test')
  await done()
  assert.equal(await get('players').locator('button').count(), 2)
  await listen()
  await click('close')
  await page
    .locator('#file')
    .setInputFiles({ name: 'movement.texel.json', mimeType: 'application/json', buffer: saved })
  await root.locator('dialog').waitFor()
  await done()
  assert.equal(await get('mode').inputValue(), 'body')
  assert(await get('mixer').isHidden())
  assert.deepEqual(readPerformanceProgram(await save('performance')).controls, {color: .5, motion: .5})
  await click('kitTab')
  await done()
  await get('method').selectOption('hybrid')
  await get('attack').selectOption('0')
  await get('budget').fill('6')
  await get('budget').blur()
  await click('build')
  await done()
  await screen(390, 'kit')
  const kit = readInstrument(await save('json'))
  assert(kit.clips.length > 0 && kit.clips.reduce((s, c) => s + (c.length * 3) / 4, 0) <= 6144)
  assert.equal(await get('output').locator('[value="preset"]').count(), 0)
  await get('wavs').setInputFiles({ name: 'bad.wav', mimeType: 'audio/wav', buffer: Buffer.alloc(7) })
  await get('cancel').waitFor({ state: 'hidden' })
  assert.equal(await get('notice').getAttribute('data-error'), '')
  assert(await get('play').isEnabled())
  const tone = Float32Array.from({ length: 16000 }, (_, i) => 0.25 * Math.sin(i * Math.PI * 0.055))
  await get('wavs').setInputFiles({
    name: 'isolated.wav',
    mimeType: 'audio/wav',
    buffer: Buffer.from(encodeWav([tone, tone], 16000)),
  })
  await done()
  await click('search')
  await done()
  assert.equal(await get('players').locator('button').count(), 4)
  await get('votes').getByText('Tie').click()
  assert.equal(await get('trialTable').locator('button').count(), 3)
  await get('trialTable').locator('button').first().click()
  assert(await root.locator('dialog').isHidden())
  assert.match(await page.locator('#status').textContent(), /Editing/)
  console.log('Movement, performance, mapping, attack budget, blind comparison, and recovery passed.')
}
