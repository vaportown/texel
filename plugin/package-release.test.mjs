// SPDX-License-Identifier: MIT
// All Apple tools, certificates, and submissions in this suite are synthetic.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync,
  realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { pack, resolveSigner } from './package-release.mjs'

const team = 'TEST123456'
const cert = 'A1'.repeat(20)
const name = 'Developer ID Application: Example (' + team + ')'
const installer = 'Developer ID Installer: Example (' + team + ')'
const id = '01234567-1234-1234-1234-123456789abc'
const wrong = 'abcdefab-1234-1234-1234-123456789abc'
const valid = () => '  1) ' + cert + ' "' + name + '"'
const digest = file => createHash('sha256').update(readFileSync(file)).digest('hex')

test('certificate hash and name select one valid Application identity with the expected team', () => {
  const byName = { APPLE_DEVELOPER_ID: name }
  const byHash = { APPLE_DEVELOPER_ID: cert.toLowerCase(), APPLE_TEAM_ID: team }
  assert.deepEqual(resolveSigner(byName, true, valid), resolveSigner(byHash, true, valid))
  assert.throws(() => resolveSigner({ APPLE_DEVELOPER_ID: cert }, true, valid), /APPLE_TEAM_ID/)
  assert.throws(() => resolveSigner({ ...byHash, APPLE_TEAM_ID: 'BAD1234567' }, true, valid), /team/)
  assert.throws(() => resolveSigner(byHash, true, () => valid().replace('Application', 'Installer')), /Application/)
  assert.throws(() => resolveSigner(byName, true, () => valid() + '\n' + valid()), /one valid/)
  assert.throws(() => resolveSigner(byHash, false, valid), /Installer/)
  assert.throws(() => resolveSigner({ ...byName, APPLE_INSTALLER_ID: installer.replace(team, 'BAD1234567') }, false, valid), /team/)
  assert.equal(resolveSigner({ ...byName, APPLE_INSTALLER_ID: installer }, false, valid).installer, installer)
})

function fixture(t) {
  const out = realpathSync(mkdtempSync(join(tmpdir(), 'plugin-test-')))
  t.after(() => rmSync(out, { recursive: true, force: true }))
  const source = join(out, 'Example.vst3')
  const binary = join(source, 'Contents/MacOS/Example')
  mkdirSync(join(source, 'Contents/Resources'), { recursive: true })
  mkdirSync(join(source, 'Contents/MacOS'))
  writeFileSync(binary, 'example')
  const config = { name: 'Example', cid: '1234', licenses: [] }
  writeFileSync(join(source, 'Contents/Resources/moduleinfo.json'),
    '{"Name":"Example","Version":"1.2.3","Classes":[{"CID":"1234","Name":"Example","Version":"1.2.3",},]}')
  const opts = { VST3_BUNDLE: source, APPLE_DEVELOPER_ID: cert, APPLE_TEAM_ID: team, NOTARY_PROFILE: 'fixture' }
  const output = join(out, 'Example-1.2.3-macOS.dmg')
  const f = { out, opts, output, binary, submitted: 0, attached: 0, stapled: 0, decision: 'Accepted' }
  const identifier = 'build.tune.example'
  function run(tool, ...args) {
    const [a, b, value] = args
    const target = args.at(-1)
    if (tool === 'security') return valid()
    if (tool === 'plutil') return JSON.stringify({
      CFBundleName: 'Example', CFBundleExecutable: 'Example', CFBundlePackageType: 'BNDL',
      CFBundleIdentifier: identifier, CFBundleShortVersionString: '1.2.3', LSMinimumSystemVersion: '13.0',
    })
    if (tool === 'lipo') return 'x86_64 arm64'
    if (a === 'vtool') return 'minos 13.0\nminos 13.0'
    if (tool === 'ditto') return cpSync(b, target, { recursive: true })
    if (tool === '/bin/chmod' || tool.endsWith('/validator')) return ''
    if (tool === 'codesign') {
      const dmg = target.endsWith('.dmg')
      if (a === '--force') {
        assert.equal(args[args.indexOf('--sign') + 1], cert)
        assert.ok(args.includes('--timestamp'))
        if (!dmg) assert.ok(args.includes('runtime'))
        appendFileSync(dmg ? target : join(target, 'Contents/MacOS/Example'), ' signed')
      } else if (a === '--verify' && target !== source) {
        assert.ok(args.includes('=anchor apple generic and certificate leaf = H"' + cert + '"'))
      } else if (a === '--display') {
        return 'Identifier=' + identifier + (dmg ? '.dmg' : '') + '\nTeamIdentifier=' + team
          + '\nAuthority=' + name + '\nTimestamp=test\nCodeDirectory v=20500 flags=0x10000(runtime)'
      }
      return ''
    }
    if (tool === 'hdiutil') {
      if (a === 'create') {
        f.root = args[args.indexOf('-srcfolder') + 1]
        writeFileSync(target, 'image')
      }
      if (a === 'attach') {
        assert.ok(args.includes('-readonly') && args.includes('-nobrowse'))
        const mount = args[args.indexOf('-mountpoint') + 1]
        cpSync(f.root, mount, { recursive: true })
        if (f.extra) writeFileSync(join(mount, 'other'), 'unexpected')
        f.attached++
      }
      if (a === 'detach') f.attached--
      return ''
    }
    if (a === 'notarytool') {
      assert.equal(args[args.indexOf('--keychain-profile') + 1], 'fixture')
      if (b === 'submit') {
        f.submitted++
        f.sha = digest(value)
        if (f.lost) throw Error('lost response')
        return JSON.stringify({ id })
      }
      if (b === 'info') return JSON.stringify({ id: value, status: 'In Progress' })
      if (b === 'wait' && f.timeout) throw Error('timeout')
      if (b === 'wait') return JSON.stringify({ id: value, status: f.decision })
      if (b === 'log') return JSON.stringify({ jobId: value, sha256: value === id ? f.sha : 'bad', status: f.decision })
    }
    if (a === 'stapler') {
      if (b === 'staple') {
        assert.equal(digest(value), f.sha)
        f.stapled++
        appendFileSync(value, ' ticket')
      }
      if (b === 'validate') assert.match(readFileSync(value, 'utf8'), / ticket$/)
      return ''
    }
    if (tool === 'spctl') {
      assert.deepEqual(args.slice(0, -1), ['--assess', '--type', 'open', '--context', 'context:primary-signature', '--verbose=4'])
      return f.override ? 'source=User Override' : 'source=Notarized Developer ID'
    }
    throw Error('Unexpected tool ' + tool)
  }
  f.go = mode => pack(config, '--' + mode + '-dmg', out, opts, run, () => {})
  return f
}

test('private signing, timeout recovery, ticket verification, and interrupted checksum publication', t => {
  const f = fixture(t)
  f.go('sign')
  assert.equal(f.submitted, 0)
  assert.throws(() => f.go('resume'), /No submission/)
  f.timeout = true
  assert.throws(() => f.go('release'), /timeout/)
  assert.equal(existsSync(f.output), false)
  f.timeout = false
  f.go('resume')
  delete f.opts.NOTARY_PROFILE
  unlinkSync(f.output + '.sha256')
  f.go('resume')
  f.go('verify')
  assert.equal(f.submitted, 1)
  assert.equal(f.stapled, 1)
  assert.equal(f.attached, 0)
  assert.equal(readFileSync(f.binary, 'utf8'), 'example')
  assert.notEqual(digest(f.output), f.sha)
  assert.ok(readFileSync(f.output + '.sha256', 'utf8').startsWith(digest(f.output)))
})

test('a lost upload response needs the matching job and never causes blind resubmission', t => {
  const f = fixture(t)
  f.lost = true
  assert.throws(() => f.go('release'), /lost response/)
  assert.throws(() => f.go('release'), /NOTARY_ID/)
  f.opts.NOTARY_ID = wrong
  assert.throws(() => f.go('resume'), /does not match/)
  f.opts.NOTARY_ID = id
  f.go('resume')
  assert.equal(f.submitted, 1)
})

test('bad payload is detached and neither rejection nor Gatekeeper override exposes a release', t => {
  const f = fixture(t)
  f.extra = true
  assert.throws(() => f.go('release'), /Unexpected files/)
  assert.equal(f.attached, 0)
  assert.equal(f.submitted, 0)
  f.extra = false
  f.decision = 'Invalid'
  assert.throws(() => f.go('release'), /did not accept/)
  assert.equal(f.stapled, 0)
  assert.equal(existsSync(f.output), false)
  const g = fixture(t)
  g.override = true
  assert.throws(() => g.go('release'), /Gatekeeper/)
  assert.equal(existsSync(g.output), false)
  g.override = false
  g.go('resume')
  assert.equal(g.submitted, 1)
})

test('dangling output links, different inputs, and tampered releases are refused', t => {
  const f = fixture(t)
  symlinkSync(join(f.out, 'absent'), f.output)
  assert.throws(() => f.go('release'), /exists/)
  unlinkSync(f.output)
  f.go('sign')
  writeFileSync(f.binary, 'changed')
  assert.throws(() => f.go('release'), /different plug-in/)
  assert.equal(f.submitted, 0)
  writeFileSync(f.binary, 'example')
  f.go('release')
  unlinkSync(f.output)
  writeFileSync(f.output, 'unrelated')
  assert.throws(() => f.go('resume'), /Unexpected package/)
  assert.equal(readFileSync(f.output, 'utf8'), 'unrelated')
})
