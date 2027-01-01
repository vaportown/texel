// SPDX-License-Identifier: MIT
// WebKit injects the panel at document end without a file or network
// origin. Embed the browser editor and its curve reader in one script.
import {build} from 'esbuild'
import {fileURLToPath} from 'node:url'

const {outputFiles} = await build({
  entryPoints:[fileURLToPath(new URL('../web/editor.js',import.meta.url))],
  bundle:true, format:'iife', minify:true, write:false, target:'safari16',
})
const script = outputFiles[0].text
if (script.includes(')texeljs"')) throw Error('Invalid editor delimiter.')
process.stdout.write(script)
