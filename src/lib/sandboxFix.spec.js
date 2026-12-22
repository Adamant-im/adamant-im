// @vitest-environment node

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import sandboxFix from '../../scripts/electron/sandboxFix.mjs'

const executableName = 'adamant-im'
const HELP = 'could not start, because this system does not allow it to use the Chromium sandbox'

let appOutDir
let executable
/** The only directory in PATH, so that the help cannot open a window on the developer's machine */
let bin

beforeEach(async () => {
  appOutDir = await mkdtemp(path.join(os.tmpdir(), 'adamant-sandbox-fix-'))
  executable = path.join(appOutDir, executableName)
  bin = path.join(appOutDir, 'bin')
  await mkdir(bin)
  for (const program of ['bash', 'cat', 'dirname', 'sleep']) {
    const source = [`/bin/${program}`, `/usr/bin/${program}`].find(existsSync)
    await symlink(source, path.join(bin, program))
  }
  vi.spyOn(console, 'info').mockImplementation(() => {})
})

afterEach(async () => {
  vi.restoreAllMocks()
  await rm(appOutDir, { recursive: true, force: true })
})

/**
 * Builds the loader around a stand-in for the app.
 * @param {string} script what the app does
 * @param {Record<string, string>} kernel values of the files in `/proc/sys`
 */
async function pack(script, kernel = {}) {
  await writeFile(executable, `#!/usr/bin/env bash\nprintf '<%s>' "$@"\n${script}\n`)
  await chmod(executable, 0o755)
  await sandboxFix({ appOutDir, electronPlatformName: 'linux', packager: { executableName } })

  const proc = path.join(appOutDir, 'proc')
  for (const [name, value] of Object.entries(kernel)) {
    await mkdir(path.dirname(path.join(proc, name)), { recursive: true })
    await writeFile(path.join(proc, name), `${value}\n`)
  }
  const loader = await readFile(executable, 'utf8')
  await writeFile(executable, loader.replaceAll('/proc/sys', proc))
}

function start(args = [], env = {}) {
  const child = spawn(executable, args, { env: { PATH: bin, ...env } })
  const output = { stdout: '', stderr: '' }
  child.stdout.on('data', (data) => (output.stdout += data))
  child.stderr.on('data', (data) => (output.stderr += data))
  const result = new Promise((resolve) =>
    child.on('close', (code, signal) => resolve({ ...output, code, signal }))
  )

  return { child, output, result }
}

const restrictions = [
  { 'kernel/unprivileged_userns_clone': '0' },
  { 'user/max_user_namespaces': '0' },
  { 'kernel/apparmor_restrict_unprivileged_userns': '1' }
]

describe('Electron Linux sandbox fix', () => {
  it('renames the packaged executable and installs an executable loader', async () => {
    await writeFile(executable, 'binary')
    await sandboxFix({ appOutDir, electronPlatformName: 'linux', packager: { executableName } })

    expect(await readFile(`${executable}.bin`, 'utf8')).toBe('binary')
    expect(await readFile(executable, 'utf8')).toMatch(/^#!\/usr\/bin\/env bash\n/)
    expect((await stat(executable)).mode & 0o777).toBe(0o755)
  })

  it.each([{}, ...restrictions])(
    'starts the app with the sandbox when /proc is %j',
    async (kernel) => {
      await pack('exit 0', kernel)

      // The first argument is what the launcher of the AppImage adds
      const { stdout, stderr, code } = await start(['--no-sandbox', 'adm:U1?a=b c', '--flag'])
        .result

      expect(stdout).toBe('<adm:U1?a=b c><--flag>')
      expect(stderr).toBe('')
      expect(code).toBe(0)
    }
  )

  it.each(restrictions)('explains what to do if the app cannot start with %j', async (kernel) => {
    await pack('exit 133', kernel)
    const { stdout, stderr, code } = await start().result

    expect(stdout).not.toContain('sandbox')
    expect(stderr).toContain(HELP)
    expect(stderr).toContain('#linux-sandbox')
    expect(code).toBe(133)
  })

  it('shows the explanation in a window when there is no terminal', async () => {
    const shown = path.join(appOutDir, 'shown')
    await writeFile(
      path.join(bin, 'zenity'),
      `#!/usr/bin/env bash\nprintf '%s' "$*" > '${shown}'\n`
    )
    await chmod(path.join(bin, 'zenity'), 0o755)
    await pack('exit 133', restrictions[2])
    await start().result

    expect(await readFile(shown, 'utf8')).toContain(HELP)
  })

  it('does not blame the sandbox for other failures', async () => {
    await pack('exit 1')
    const { stderr, code } = await start().result

    expect(stderr).toBe('')
    expect(code).toBe(1)
  })

  it.each([{}, restrictions[2]])('turns the sandbox off only on request, %j', async (kernel) => {
    await pack('exit 0', kernel)

    const allowed = await start(['--no-sandbox', 'link'], { ADAMANT_ALLOW_NO_SANDBOX: '1' }).result
    expect(allowed.stdout).toBe('<--no-sandbox><link>')
    expect(allowed.stderr).toContain('without the Chromium sandbox')

    const refused = await start(['link'], { ADAMANT_ALLOW_NO_SANDBOX: 'yes' }).result
    expect(refused.stdout).toBe('<link>')
  })

  it.each([{}, restrictions[2]])('stops the app together with the loader, %j', async (kernel) => {
    await pack(
      `trap 'echo stopped; exit 7' TERM\necho ready\nfor _ in {1..100}; do sleep 0.05; done`,
      kernel
    )
    const { child, output, result } = start()
    await vi.waitFor(() => expect(output.stdout).toContain('ready'), { timeout: 4000 })
    child.kill('SIGTERM')

    const { stdout, stderr, code } = await result
    expect(stdout).toContain('stopped')
    expect(stderr).not.toContain(HELP)
    expect(code).toBe(7)
  })
})
