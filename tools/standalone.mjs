// SPDX-License-Identifier: MIT
import {createHash} from 'node:crypto'
import {build} from 'esbuild'
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {catalog,presets} from '../src/presets.mjs'
import {encodePatch} from '../src/patch.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const read = name => readFileSync(root + name, 'utf8')
async function bundle(entry, define, plugins = []) {
  const {outputFiles} = await build({absWorkingDir: root, entryPoints: [entry], bundle: true,
    write: false, define, plugins, format: 'esm', minify: true, target: ['es2022','safari16.4']})
  return outputFiles[0].text
}

// The offline file can carry the complete bank. Fit the neural models
// here so browsing factory sounds never runs the trainer on the UI thread.
const bank = {name:'texel-bank',setup(builder) {
  builder.onResolve({filter:/\/presets\.mjs$/},()=>({path:root+'tools/offline-bank.mjs'}))
}}
const app = await bundle('web/app.mjs', {
  __TEXEL_CATALOG__: JSON.stringify(catalog),
  __TEXEL_STATES__: JSON.stringify(presets.map(p=>Buffer.from(encodePatch(p)).toString('base64'))),
  __TEXEL_WORKLET__: JSON.stringify(await bundle('src/texel-worklet.js')),
  __TEXEL_WORKER__: JSON.stringify(await bundle('src/texel-worker.js')),
},[bank])
if (/<\/script/i.test(app)) throw Error('Unexpected end of the inline script.')
const body = '\n/*\n' + read('LICENSE') + '*/\n' + app + '\n'
const hash = createHash('sha256').update(body).digest('base64')
const script = '<script type="module">' + body + '</script>'
const page = read('web/index.html')
  .replace("script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'",
    "script-src 'sha256-" + hash + "' data: 'wasm-unsafe-eval'; worker-src data:")
  .replace('<script type="module" src="./app.mjs"></script>', () => script)
if (!page.includes(script)) throw Error('Missing script slot.')
mkdirSync(root + 'dist', {recursive: true})
writeFileSync(root + 'dist/Texel.html', page)
console.log('dist/Texel.html', Buffer.byteLength(page), 'bytes')
