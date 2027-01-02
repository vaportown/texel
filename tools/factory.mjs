// SPDX-License-Identifier: MIT
// Generate a variable-length factory bank with the public serializer.
// Keep the byte arrays in one translation unit, shared by the host test
// and plug-in. The menu only needs the names in the table.
import {writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {encodePatch} from '../src/patch.mjs'
import {catalog, presets} from '../src/presets.mjs'
import {movementCatalog, movementExample} from '../src/movement-bank.mjs'
import {performanceState} from '../src/performance.mjs'

const out = process.argv[2]
writeFileSync(join(out,'Factory.h'), `#pragma once
namespace texel {
struct Program {
    const char* name;
    const char* group;
    const char* mode;
    const char* state;
    unsigned size;
    const unsigned char* bytes() const { return reinterpret_cast<const unsigned char*>(state); }
};
constexpr int PatchCount = ${presets.length};
constexpr int FactoryCount = PatchCount + ${movementCatalog.length};
extern const Program programs[FactoryCount];
}
`)

const group = {body:'Coupled bodies',phase:'Phase and feedback',grains:'Grain clouds'}
const rows = [...catalog,...movementCatalog].map((entry,i) => {
  const patch = i < presets.length
  const bytes = Buffer.from(patch ? encodePatch(presets[i]) : performanceState(movementExample(i-presets.length)))
  const name = patch ? entry : {...entry,group:group[entry.mode]}
  const labels = [name.name,name.group,name.mode].map(label=>JSON.stringify(label)).join(', ')
  const hex = bytes.toString('hex').match(/.{1,128}/g)
  const data = hex.map(line => '        "' + line.replace(/../g, x => '\\x' + x) + '"').join('\n')
  return `    {${labels},\n${data}, ${bytes.length}}`
})
writeFileSync(join(out,'Factory.cpp'), `#include "Factory.h"
namespace texel {
const Program programs[FactoryCount] = {
${rows.join(',\n')}
};
}
`)
