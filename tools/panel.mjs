// SPDX-License-Identifier: MIT
// WebKit injects the panel at document end without a file or network
// origin. Embed the browser editor and its curve reader in one script.
import {build} from 'esbuild'
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'

const root = new URL('../plugin/blood/', import.meta.url)
const read = name => readFileSync(new URL(name, root))
const wasm = read('dials.wasm')
const hashes = ['package.blood', 'dials.blood', 'build.sh', 'dials.wasm'].map(name =>
  createHash('sha256').update(read(name)).digest('hex') + '  ' + name + '\n').join('')
if (hashes !== read('SHA256SUMS').toString()) throw Error('Rebuild the dials with sh plugin/blood/build.sh.')
if (WebAssembly.Module.imports(new WebAssembly.Module(wasm)).length) throw Error('Expected a standalone dial module.')
const {outputFiles} = await build({
  entryPoints:[fileURLToPath(new URL('adapter.js',root))],
  define:{TEXEL_DIALS: JSON.stringify(wasm.toString('base64'))},
  bundle:true, format:'iife', minify:true, write:false, target:'safari16',
})
const script = outputFiles[0].text
if (script.includes(')texeljs"')) throw Error('Invalid editor delimiter.')
process.stdout.write(script)
