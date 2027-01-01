// SPDX-License-Identifier: MIT
// The signed submission stays private. Only publish a verified, stapled copy.
import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  constants, copyFileSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, realpathSync, rmSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { argv, env, execPath } from 'node:process'
import { fileURLToPath } from 'node:url'

const stat = path => lstatSync(path, { throwIfNoEntry: false })
const digest = path => createHash('sha256').update(bytes(path)).digest('hex')
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i

function check(value, message) {
  if (!value) throw new Error(message)
}
function bytes(path) {
  check(stat(path)?.isFile(), 'Expected a regular file at ' + path)
  return readFileSync(path)
}
function read(path) {
  return JSON.parse(bytes(path))
}
// An interrupted write can leave a scratch file, never a partial receipt.
function create(path, data) {
  const scratch = path + '.' + randomUUID()
  writeFileSync(scratch, data, { flag: 'wx', mode: 0o600, flush: true })
  try { linkSync(scratch, path) } finally { unlinkSync(scratch) }
}
const record = (path, value) => create(path, JSON.stringify(value, null, 2) + '\n')

function tool(command, ...args) {
  const bin = command.startsWith('/') ? command
    : (['pkgutil', 'spctl'].includes(command) ? '/usr/sbin/' : '/usr/bin/') + command
  const result = spawnSync(bin, args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
  const name = command === 'xcrun' ? args.slice(0, 2).join(' ') : basename(command)
  const hidden = command === 'security' || args[0] === 'notarytool'
  if (result.status !== 0) throw Error(name + ' failed.' + (hidden ? '' : ' ' + (result.stderr || result.stdout || '').trim()))
  return (['codesign', 'spctl'].includes(command) ? result.stdout + result.stderr : result.stdout).trim()
}

function identityTeam(identity, type) {
  const team = new RegExp('^Developer ID ' + type + ': [^\\r\\n]+ \\(([A-Z0-9]{10})\\)$').exec(identity)?.[1]
  check(team, 'Expected a Developer ID ' + type + ' identity including the team ID.')
  return team
}

export function resolveSigner(options, dmg, run) {
  const choice = options.APPLE_DEVELOPER_ID || ''
  const byHash = /^[0-9a-f]{40}$/i.test(choice)
  const team = byHash ? options.APPLE_TEAM_ID : identityTeam(choice, 'Application')
  check(/^[A-Z0-9]{10}$/.test(team) && (!options.APPLE_TEAM_ID || options.APPLE_TEAM_ID === team),
    'Set APPLE_TEAM_ID to the 10-character team of the Developer ID Application identity.')
  const matches = run('security', 'find-identity', '-v', '-p', 'codesigning').split('\n')
    .map(line => /^\s*\d+\)\s+([0-9a-f]{40})\s+"([^"]+)"\s*$/i.exec(line))
    .filter(row => row && (byHash ? row[1].toUpperCase() === choice.toUpperCase() : row[2] === choice))
  check(matches.length === 1, 'Select one valid Developer ID Application identity by full name or SHA-1.')
  const [, hash, name] = matches[0]
  check(identityTeam(name, 'Application') === team, 'Unexpected Developer ID Application team.')
  const installer = dmg ? null : options.APPLE_INSTALLER_ID
  if (!dmg) check(identityTeam(installer, 'Installer') === team, 'Choose an Installer identity from the same team.')
  return { hash: hash.toUpperCase(), name, team, installer }
}

function verifySignature(run, path, id, signer, image = false) {
  const args = image ? [] : ['--all-architectures']
  if (signer) {
    check(/^[A-F0-9]{40}$/.test(signer.hash) && identityTeam(signer.name, 'Application') === signer.team,
      'Invalid signing receipt.')
    args.push('-R', '=anchor apple generic and certificate leaf = H"' + signer.hash + '"')
  }
  run('codesign', '--verify', '--strict', ...args, path)
  for (const cpu of image ? [null] : ['arm64', 'x86_64']) {
    const detail = run('codesign', '--display', '--verbose=4', ...(cpu ? ['--arch', cpu] : []), path)
    const lines = detail.split('\n')
    check(lines.includes('Identifier=' + id), 'Unexpected code signature identifier.')
    if (!signer) {
      check(lines.includes('Signature=adhoc'), 'Expected a local ad hoc signature.')
      continue
    }
    check(lines.includes('Authority=' + signer.name) && lines.includes('TeamIdentifier=' + signer.team)
      && /^Timestamp=.+/m.test(detail), 'Wrong certificate, team, or missing timestamp.')
    if (!image) check(/^CodeDirectory .* flags=0x[\da-f]+\([^)]*\bruntime\b/m.test(detail),
      'Hardened runtime is required on both plug-in slices.')
  }
}

function fingerprint(root) {
  check(stat(root)?.isDirectory(), 'Expected a plug-in directory.')
  const files = readdirSync(root, { recursive: true, withFileTypes: true }).map(item => {
    const path = join(item.parentPath, item.name)
    check(item.isFile() || item.isDirectory(), 'The plug-in contains a link or special file.')
    return path.slice(root.length) + ':' + (item.isFile() ? digest(path) : '/')
  }).sort()
  return createHash('sha256').update(JSON.stringify(files)).digest('hex')
}

function inspect(source, config, run) {
  const { name, cid, licenses } = config
  const hash = fingerprint(source)
  const allowed = new Set(['Contents', 'Contents/Info.plist', 'Contents/MacOS', 'Contents/MacOS/' + name,
    'Contents/_CodeSignature', 'Contents/_CodeSignature/CodeResources', 'Contents/Resources',
    'Contents/Resources/moduleinfo.json', ...licenses.map(([filename]) => 'Contents/Resources/' + filename)])
  check(readdirSync(source, { recursive: true }).every(path => allowed.has(path)), 'Unexpected plug-in payload.')
  const plist = JSON.parse(run('plutil', '-convert', 'json', '-o', '-', join(source, 'Contents/Info.plist')))
  const version = plist.CFBundleShortVersionString
  const id = 'build.tune.' + name.toLowerCase()
  check(plist.CFBundleIdentifier === id && plist.CFBundleExecutable === name && plist.CFBundleName === name
    && plist.CFBundlePackageType === 'BNDL' && plist.LSMinimumSystemVersion === '13.0'
    && /^\d+\.\d+\.\d+$/.test(version), 'Unexpected VST3 name, identifier, version, or minimum macOS.')
  const bin = join(source, 'Contents/MacOS', name)
  check(run('lipo', '-archs', bin).split(/\s+/).sort().join(' ') === 'arm64 x86_64'
    && run('xcrun', 'vtool', '-show-build', bin).match(/minos 13\.0$/gm)?.length === 2,
    'Expected arm64 and x86_64 slices targeting macOS 13.')
  const resources = join(source, 'Contents/Resources')
  // Steinberg writes trailing commas in the generated module manifest.
  const info = JSON.parse(bytes(join(resources, 'moduleinfo.json')).toString().replace(/,\s*([}\]])/g, '$1'))
  check(info.Name === name && info.Version === version && info.Classes.some(item =>
    item.CID === cid && item.Name === name && item.Version === version), 'Unexpected VST3 class or version.')
  for (const [filename, license] of licenses) {
    check(bytes(join(resources, filename)).equals(bytes(license)), 'Unexpected ' + filename)
  }
  run('codesign', '--verify', '--strict', '--all-architectures', source)
  return { id, version, hash }
}

function instructions(name) {
  return 'Install ' + name + ' for this Mac account\n\n' +
    'Quit your audio host. In Finder choose Go > Go to Folder and enter\n' +
    '~/Library/Audio/Plug-Ins/VST3/\n\n' +
    'Create the VST3 folder if needed. Back up any earlier copy. Drag ' + name + '.vst3\n' +
    'from this disk image into that folder. Eject the disk image, open your host,\n' +
    'and rescan VST3 plug-ins. Keep only one copy in your plug-in search paths.\n'
}

function build(ctx, stage, file) {
  const { name, config, source, tools, dmg, signer, id, version, run } = ctx
  const root = join(stage, 'root')
  const bundle = join(root, name + '.vst3')
  mkdirSync(root)
  run('/bin/chmod', '755', root)
  run('ditto', '--norsrc', source, bundle)
  check(fingerprint(bundle) === ctx.hash, 'Staged plug-in differs from its source.')
  run('/bin/chmod', '-R', 'u+rwX,go+rX', bundle)
  const sign = signer ? ['--timestamp', '--sign', signer.hash] : ['--timestamp=none', '--sign', '-']
  run('codesign', '--force', '--options', 'runtime', ...sign, bundle)
  verifySignature(run, bundle, id, signer)
  run(join(tools, 'bin/Release/validator'), bundle)
  if (config.compare) {
    const checker = join(tools, name.toLowerCase() + '-check')
    run(checker, bundle)
    run(execPath, config.compare, checker, bundle)
  }
  const signed = fingerprint(bundle)
  if (dmg) {
    writeFileSync(join(root, 'Install.txt'), instructions(name), { mode: 0o644, flag: 'wx' })
    run('/bin/chmod', '644', join(root, 'Install.txt'))
    run('hdiutil', 'create', '-fs', 'HFS+', '-format', 'UDZO', '-volname', name + ' VST3', '-srcfolder', root, file)
    run('codesign', '--force', '--identifier', id + '.dmg', ...sign, file)
  } else {
    const manifest = join(stage, 'components.plist')
    run('pkgbuild', '--analyze', '--root', root, manifest)
    run('plutil', '-replace', '0.BundleIsRelocatable', '-bool', 'false', manifest)
    run('plutil', '-replace', '0.BundleOverwriteAction', '-string', 'upgrade', manifest)
    run('pkgbuild', '--root', root, '--component-plist', manifest, '--ownership', 'recommended',
      '--install-location', '/Library/Audio/Plug-Ins/VST3', '--identifier', id + '.pkg', '--version', version,
      ...(signer ? ['--sign', signer.installer, '--timestamp'] : []), file)
  }
  return signed
}

function inspectPackage(ctx, path, signed, stapled) {
  const { dmg, signer, id, name, out, run } = ctx
  const scratch = mkdtempSync(join(out, '.inspect-'))
  let mounted = false
  const checkBundle = root => {
    const files = readdirSync(root).filter(filename => !dmg || !filename.startsWith('.'))
    check(files.length === (dmg ? 2 : 1), 'Unexpected files in the package.')
    const bundle = join(root, name + '.vst3')
    check(fingerprint(bundle) === signed, 'Package payload differs from the verified plug-in.')
    verifySignature(run, bundle, id, signer)
  }
  try {
    if (dmg) {
      verifySignature(run, path, id + '.dmg', signer, true)
      run('hdiutil', 'verify', path)
      const mount = join(scratch, 'volume')
      mkdirSync(mount)
      run('hdiutil', 'attach', '-readonly', '-nobrowse', '-noautoopen', '-mountpoint', mount, path)
      mounted = true
      try {
        check(bytes(join(mount, 'Install.txt')).toString() === instructions(name), 'Unexpected installation instructions.')
        checkBundle(mount)
      } finally {
        run('hdiutil', 'detach', mount)
        mounted = false
      }
    } else {
      const expanded = join(scratch, 'expanded')
      run('pkgutil', '--expand-full', path, expanded)
      const info = bytes(join(expanded, 'PackageInfo')).toString()
      check(info.includes('install-location="/Library/Audio/Plug-Ins/VST3"') && info.includes('relocatable="false"')
        && !stat(join(expanded, 'Scripts')), 'Unexpected installer destination, scripts, or relocation policy.')
      checkBundle(join(expanded, 'Payload'))
      if (signer) {
        check(identityTeam(signer.installer, 'Installer') === signer.team, 'Wrong Installer team.')
        const signature = run('pkgutil', '--check-signature', path)
        check(signature.split('\n').some(line => line.trim() === '1. ' + signer.installer), 'Wrong Installer identity.')
      }
    }
    if (stapled) {
      run('xcrun', 'stapler', 'validate', path)
      const args = dmg ? ['open', '--context', 'context:primary-signature'] : ['install']
      const verdict = run('spctl', '--assess', '--type', ...args, '--verbose=4', path)
      check(/^source=Notarized Developer ID$/m.test(verdict), 'Gatekeeper did not confirm a notarized Developer ID.')
    }
  } finally {
    if (!mounted) rmSync(scratch, { recursive: true, force: true })
  }
}


// Reserve a submission before starting the upload. After a lost response,
// only accept a recovered job ID if Apple confirms this exact package digest.
export function notarize(dir, file, sha256, allowSubmit, options, run) {
  const marker = join(dir, 'requested.json')
  const saved = join(dir, 'submission.json')
  const log = join(dir, 'notarization.json')
  const profile = options.NOTARY_PROFILE
  const valid = () => check(profile && !profile.startsWith('-'), 'Set NOTARY_PROFILE to the saved notarytool profile.')
  const request = (action, value) => {
    valid()
    const flags = action === 'log' ? [] : ['--output-format', 'json']
    if (action === 'wait') flags.push('--timeout', '30m')
    const response = run('xcrun', 'notarytool', action, value, '--keychain-profile', profile, ...flags)
    try { return JSON.parse(response) } catch { throw Error('Unexpected notarytool response. Check the submission history.') }
  }
  const override = options.NOTARY_ID?.toLowerCase()
  let id = stat(saved) ? read(saved).id : override
  if (!stat(marker)) {
    check(allowSubmit && !id && !stat(saved) && !stat(log), 'No submission to resume. Use the release command to submit.')
    valid()
    record(marker, { sha256 })
    id = request('submit', file).id?.toLowerCase()
    check(uuid.test(id), 'No submission UUID. Check the history and resume with NOTARY_ID.')
    record(saved, { id })
  }
  check(uuid.test(id), 'An upload may have started. Check the history and resume with NOTARY_ID.')
  check(read(marker).sha256 === sha256 && (!override || override === id), 'Different submission ID or package.')
  if (!stat(log)) {
    let status = request('info', id)
    if (status.status === 'In Progress') status = request('wait', id)
    check(status.id?.toLowerCase() === id && ['Accepted', 'Invalid', 'Rejected'].includes(status.status),
      'No final decision for this submission. Resume later.')
    const result = request('log', id)
    check(result.jobId?.toLowerCase() === id && result.sha256?.toLowerCase() === sha256 && result.status === status.status,
      'Apple’s log does not match the submitted package.')
    if (!stat(saved)) record(saved, { id })
    record(log, result)
  }
  const result = read(log)
  check(result.jobId?.toLowerCase() === id && result.sha256?.toLowerCase() === sha256 && result.status === 'Accepted',
    'Apple did not accept the package. Review ' + log)
}

function publish(file, output, sha256, verify, report) {
  const checksum = output + '.sha256'
  const expected = sha256 + '  ' + basename(output) + '\n'
  if (stat(checksum)) check(bytes(checksum).toString() === expected, 'Unexpected checksum. Keep the earlier file intact.')
  if (!verify && !stat(output)) linkSync(file, output)
  check(digest(output) === sha256, 'Unexpected package at the destination.')
  if (!verify && !stat(checksum)) create(checksum, expected)
  check(bytes(checksum).toString() === expected, 'Invalid package checksum.')
  report(output)
}

export function pack(config, mode, destination, options, run, report = console.log) {
  const match = /^--(local|sign|release|resume|verify)(-dmg)?$/.exec(mode)
  check(match, 'Use --local, --sign, --release, --resume, or --verify. Add -dmg for a disk image.')
  const action = match[1], dmg = Boolean(match[2]), local = action === 'local'
  const { name } = config
  check(/^[A-Za-z0-9]+$/.test(name), 'Unexpected plug-in name.')
  const out = realpathSync(destination)
  const tools = resolve(options.VST3_TOOLS || out)
  const source = resolve(options.VST3_BUNDLE || join(out, 'VST3/Release', name + '.vst3'))
  check(!out.startsWith(realpathSync(source) + '/') && out !== realpathSync(source), 'Use a separate output directory.')
  const input = inspect(source, config, run)
  const ext = dmg ? '.dmg' : '.pkg'
  const product = name + '-' + input.version + '-macOS' + (local ? '-local' : '') + ext
  const output = join(out, product)
  const receipt = join(out, '.' + product + '.notary.json')
  const state = stat(receipt) ? read(receipt) : undefined
  const ctx = { name, config, source, tools, dmg, out, run, ...input }
  const unused = () => check(!stat(output) && !stat(output + '.sha256') && !stat(join(out, '.' + product + '.notary')),
    'Package or earlier receipt exists. Use a fresh output directory.')
  if (!state) {
    unused()
    check(local || action === 'release' || action === 'sign', 'No prepared release to resume or verify.')
    if (action === 'release') check(options.NOTARY_PROFILE && !options.NOTARY_ID,
      'Set NOTARY_PROFILE and leave NOTARY_ID unset for a new release.')
    ctx.signer = local ? null : resolveSigner(options, dmg, run)
    const dir = mkdtempSync(join(out, '.' + name + '-package-'))
    const candidate = join(dir, product)
    try {
      const signed = build(ctx, dir, candidate)
      inspectPackage(ctx, candidate, signed, false)
      const sha256 = digest(candidate)
      if (local) return publish(candidate, output, sha256, false, report)
      record(receipt, { product, workspace: basename(dir), input, signer: ctx.signer, signed, sha256 })
    } finally {
      if (local) rmSync(dir, { recursive: true, force: true })
    }
  }
  const release = state || read(receipt)
  check(!local && release.product === product && release.input.hash === input.hash
    && release.input.id === input.id && release.input.version === input.version
    && /^\.[a-zA-Z0-9]+-package-[a-zA-Z0-9]{6}$/.test(release.workspace), 'Release belongs to a different plug-in or build.')
  const { signer, signed, sha256 } = release
  const chosen = options.APPLE_DEVELOPER_ID
  check(signer && (!chosen || chosen === signer.name || chosen.toUpperCase() === signer.hash)
    && (!options.APPLE_TEAM_ID || options.APPLE_TEAM_ID === signer.team)
    && (dmg || !options.APPLE_INSTALLER_ID || options.APPLE_INSTALLER_ID === signer.installer),
    'The selected signing identity differs from the release.')
  ctx.signer = signer
  const dir = join(out, release.workspace)
  check(stat(dir)?.isDirectory(), 'Expected a private signing directory without links.')
  const candidate = join(dir, product)
  const shipment = join(dir, 'shipment.json')
  check(digest(candidate) === sha256, 'The submitted package changed.')
  report('Private submission and receipts in ' + dir)
  if (action === 'sign') return
  const verify = action === 'verify', finished = stat(shipment)
  if (verify) check(finished && stat(join(dir, 'notarization.json')), 'No verified package to inspect.')
  if (!finished) {
    unused()
    if (state && !stat(join(dir, 'requested.json'))) inspectPackage(ctx, candidate, signed, false)
  }
  notarize(dir, candidate, sha256, action === 'release', options, run)
  if (!finished) {
    const filename = randomUUID() + ext
    const staged = join(dir, filename)
    copyFileSync(candidate, staged, constants.COPYFILE_EXCL)
    run('xcrun', 'stapler', 'staple', staged)
    inspectPackage(ctx, staged, signed, true)
    record(shipment, { filename, sha256: digest(staged) })
  }
  const final = read(shipment)
  check(final.filename.endsWith(ext) && uuid.test(final.filename.slice(0, -4)), 'Unexpected shipment name.')
  const staged = join(dir, final.filename)
  check(digest(staged) === final.sha256, 'Stapled package changed.')
  if (finished) inspectPackage(ctx, staged, signed, true)
  publish(staged, output, final.sha256, verify, report)
}

if (argv[1] && stat(argv[1]) && realpathSync(argv[1]) === fileURLToPath(import.meta.url)) {
  const [mode, out, name, cid, compare, ...files] = argv.slice(2)
  const licenses = []
  for (let i = 0; i < files.length; i += 2) licenses.push([files[i], files[i + 1]])
  try {
    pack({ name, cid, compare, licenses }, mode, out, env, tool)
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
