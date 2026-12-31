// Generate the native factory bank using the same serializer as an imported patch.
import {writeFileSync} from 'node:fs'
import {encodePatch} from '../src/patch.mjs'
import {presets} from '../src/presets.mjs'

const bytes = presets.map(preset => {
  const hex = Buffer.from(encodePatch(preset)).toString('hex')
  return hex.match(/.{1,64}/g).map(line => '    "' + line.replace(/../g, x => '\\x' + x) + '"').join('\n')
})
writeFileSync(process.argv[2], `#pragma once
#include "Model.h"
namespace texel {
constexpr int FactoryCount = ${presets.length};
namespace bank {
static const char data[FactoryCount][PatchBytes + 1] = {
${bytes.join(',\n')}
};
struct Factory {
    Patch patches[FactoryCount]{};
    Factory() {
        for (int i = 0; i < FactoryCount; i++)
            decode(patches[i], reinterpret_cast<const unsigned char*>(data[i]), PatchBytes);
    }
};
}
inline const Patch& factory(int index) {
    static const bank::Factory sounds;
    return sounds.patches[index >= 0 && index < FactoryCount ? index : 0];
}
}
`)
