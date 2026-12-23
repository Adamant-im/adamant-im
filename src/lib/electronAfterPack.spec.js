// @vitest-environment node

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import afterPack from '../../scripts/electron/afterPack.mjs'

let appOutDir

afterEach(async () => {
  vi.restoreAllMocks()
  await rm(appOutDir, { recursive: true, force: true })
})

async function pack(electronPlatformName) {
  appOutDir = await mkdtemp(path.join(os.tmpdir(), 'adamant-after-pack-'))
  const executable = path.join(appOutDir, 'adamant-im')
  await writeFile(executable, 'binary')
  vi.spyOn(console, 'info').mockImplementation(() => {})

  let fusedFile
  const packager = {
    executableName: 'adamant-im',
    generateFuseConfig: vi.fn(async (fuses) => fuses),
    addElectronFuses: vi.fn(async () => {
      fusedFile = await readFile(executable, 'utf8')
    })
  }
  await afterPack({ appOutDir, electronPlatformName, packager })

  return { executable, packager, fusedFile }
}

describe('Electron afterPack hook', () => {
  it('sets the fuses in the Linux binary before it is replaced with the loader', async () => {
    const { executable, fusedFile } = await pack('linux')

    expect(fusedFile).toBe('binary')
    expect(await readFile(executable, 'utf8')).toContain('#!/usr/bin/env bash')
    expect(await readFile(`${executable}.bin`, 'utf8')).toBe('binary')
  })

  it.each(['linux', 'darwin', 'win32'])('sets restrictive fuses on %s', async (platform) => {
    const { packager } = await pack(platform)

    expect(packager.addElectronFuses).toHaveBeenCalledTimes(1)
    expect(packager.addElectronFuses.mock.calls[0][1]).toEqual({
      runAsNode: false,
      enableCookieEncryption: true,
      enableNodeOptionsEnvironmentVariable: false,
      enableNodeCliInspectArguments: false,
      enableEmbeddedAsarIntegrityValidation: true,
      onlyLoadAppFromAsar: true,
      grantFileProtocolExtraPrivileges: false
    })
  })
})
