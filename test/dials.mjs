// SPDX-License-Identifier: MIT
// The native offscreen host has no physical pointer. Exercise real capture
// with the bundled plug-in script in each isolated Playwright browser.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'

const source = execFileSync(process.execPath,
  [fileURLToPath(new URL('../tools/panel.mjs', import.meta.url))], {encoding:'utf8'})

export async function checkDials(context, browser, shots) {
  for (const wasm of [true, false]) {
    const page = await context.newPage()
    const errors = []
    page.on('request', req => errors.push(req.url()))
    page.on('pageerror', error => errors.push(error.message))
    await page.setViewportSize({width:820, height:490})
    await page.setContent('<!doctype html><style>body{margin:0}</style><texel-editor></texel-editor>')
    if (!wasm) await page.evaluate(() => { window.WebAssembly = undefined })
    await page.evaluate(source)
    const editor = page.locator('texel-editor')
    await editor.evaluate(el => {
      const values = el.values.slice()
      values[7] = .5
      values[33] = 1
      el.update({name:'Probe', catalog:[{name:'Probe',group:'Test'}], factory:0, values,
        duration:.7, root:60, envelope:Array.from({length:257}, (_,i) => Math.exp(-i/80))})
      window.edits = []
      el.addEventListener('texel-change', event => edits.push(event.detail))
    })
    const events = () => page.evaluate(() => edits.splice(0))
    const visible = editor.locator('.rack:not([hidden])')
    assert.equal(await visible.locator('.knob canvas').count(), wasm ? 7 : 0)
    assert.equal(await visible.locator('.knob svg').count(), wasm ? 0 : 7)
    if (wasm && shots) await page.screenshot({path:shots + '/' + browser + '-dials.png'})
    const tune = editor.locator('[data-id="1"]')
    const drag = async (pixels, fine) => {
      const bounds = await tune.boundingBox()
      const x = Math.floor(bounds.x + 32), y = Math.floor(bounds.y + 32)
      await page.mouse.move(x, y)
      if (fine) await page.keyboard.down('Shift')
      await page.mouse.down()
      await page.mouse.move(x, y - pixels)
      await page.mouse.up()
      if (fine) await page.keyboard.up('Shift')
      const changes = await events()
      assert.deepEqual(changes.map(([code,,phase]) => [code,phase]), [[1,0],[1,1],[1,2]])
      return changes[1][1]
    }
    const value = await drag(60, false)
    assert.ok(Math.abs(value - 43/48) < 1e-6)
    assert.ok(Math.abs(await drag(-100, true) - value + .1) < 1e-6)
    await tune.dblclick()
    assert.equal(await tune.inputValue(), '0.5')
    await events()
    await editor.getByRole('tab', {name:'Keys'}).click()
    const loop = editor.locator('[data-id="33"]')
    await loop.click()
    assert.deepEqual(await events(), [[41,1,0],[41,0,1],[41,0,2]])
    await editor.locator('[data-mode="0"]').click()
    assert.ok(await loop.isDisabled())
    assert.deepEqual(errors, [])
    await page.close()
  }
  console.log('Plug-in pointer capture, fine tuning, reset, loop, and WebAssembly fallback passed.')
}
