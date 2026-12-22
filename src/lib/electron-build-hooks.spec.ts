import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

describe('electron build hooks', () => {
  it('ignores APPLE_NOTARIZE from dotenv files for notarize and staple hooks', async () => {
    const hooksDir = process.cwd()
    const tempDir = mkdtempSync(join(tmpdir(), 'adamant-electron-hook-'))

    try {
      writeFileSync(
        join(tempDir, 'electron-builder.env.local'),
        'APPLE_NOTARIZE=true\nAPPLE_KEYCHAIN_PROFILE=AC_PASSWORD\n',
        'utf8'
      )
      const notarizeHookPath = join(hooksDir, 'scripts/electron/notarize.cjs')
      const stapleHookPath = join(hooksDir, 'scripts/electron/staple.cjs')

      const script = `
        const path = require('node:path')
        process.chdir(${JSON.stringify(tempDir)})
        Object.defineProperty(process, 'platform', { value: 'darwin' })
        delete process.env.APPLE_NOTARIZE
        const notarizeHook = require(${JSON.stringify(notarizeHookPath)}).default
        const stapleHook = require(${JSON.stringify(stapleHookPath)}).default
        ;(async () => {
          await notarizeHook({
            electronPlatformName: 'darwin',
            appOutDir: process.cwd(),
            packager: { appInfo: { productFilename: 'ADAMANT Messenger' } }
          })
          const result = await stapleHook({
            outDir: process.cwd(),
            artifactPaths: [],
            configuration: { productName: 'ADAMANT Messenger' }
          })
          console.log('STAPLE_RESULT=' + JSON.stringify(result))
        })().catch((error) => {
          console.error(error)
          process.exit(1)
        })
      `

      const runResult = spawnSync(process.execPath, ['-e', script], {
        encoding: 'utf8',
        env: {
          ...process.env
        }
      })

      expect(runResult.status).toBe(0)
      expect(runResult.stdout).toContain(
        '[notarizing] APPLE_NOTARIZE=false | Skipping the notarization'
      )
      expect(runResult.stdout).toContain('[stapling] APPLE_NOTARIZE=false | Skipping stapling')
      expect(runResult.stdout).toContain('STAPLE_RESULT=[]')
    } finally {
      rmSync(tempDir, { recursive: true, force: true })
    }
  })

  describe('with notarization turned on', () => {
    const appleId = {
      APPLE_ID: 'user@example.com',
      APPLE_APP_SPECIFIC_PASSWORD: 'test-password',
      APPLE_TEAM_ID: 'TEAM'
    }
    const apiKey = {
      APPLE_API_KEY: '/keys/AuthKey.p8',
      APPLE_API_KEY_ID: 'KEYID',
      APPLE_API_ISSUER: 'issuer'
    }

    /**
     * Runs the stapling hook with a stand-in for `xcrun`, which records its arguments. If told to
     * fail, the stand-in prints them as an error, as a real tool may do.
     */
    function runStaple(credentials: Record<string, string>, isFailing = false) {
      const tempDir = mkdtempSync(join(tmpdir(), 'adamant-electron-hook-'))

      try {
        const log = join(tempDir, 'xcrun.log')
        const dmg = join(tempDir, 'app-arm64.dmg')
        writeFileSync(log, '')
        writeFileSync(dmg, '')
        writeFileSync(
          join(tempDir, 'xcrun'),
          `#!/bin/sh\necho "$@" >> '${log}'\n` +
            (isFailing ? 'echo "$@" >&2; exit 1\n' : `echo '{"id":"1","status":"Accepted"}'\n`),
          { mode: 0o755 }
        )
        const context = { outDir: tempDir, artifactPaths: [dmg] }
        const result = spawnSync(
          process.execPath,
          [
            '-e',
            `Object.defineProperty(process, 'platform', { value: 'darwin' })
            require(${JSON.stringify(join(process.cwd(), `scripts/electron/staple.cjs`))})
              .default(${JSON.stringify(context)})
              .catch((error) => { console.error(error.message); process.exit(1) })`
          ],
          {
            encoding: 'utf8',
            cwd: tempDir,
            env: { PATH: `${tempDir}:/usr/bin:/bin`, APPLE_NOTARIZE: 'true', ...credentials }
          }
        )

        return { ...result, xcrun: readFileSync(log, 'utf8') }
      } finally {
        rmSync(tempDir, { recursive: true, force: true })
      }
    }

    it('accepts an Apple ID password with a warning', () => {
      const { status, stdout, stderr, xcrun } = runStaple(appleId)

      expect(status).toBe(0)
      expect(stdout).toContain('Warning: using Apple ID password credentials')
      expect(stdout + stderr).not.toContain('test-password')
      expect(xcrun).toMatch(
        /^notarytool submit .*\.dmg .*--apple-id user@example\.com --password test-password --team-id TEAM$/m
      )
    })

    it('does not print the password when the tool fails', () => {
      const { status, stdout, stderr } = runStaple(appleId, true)

      expect(status).toBe(1)
      expect(stderr).toContain('--password [REDACTED]')
      expect(stdout + stderr).not.toContain('test-password')
    })

    it('prefers an API key and passes it as a path', () => {
      const { status, xcrun } = runStaple({ ...appleId, ...apiKey })

      expect(status).toBe(0)
      expect(xcrun).toMatch(
        /^notarytool submit .*\.dmg --wait --output-format json --key \/keys\/AuthKey\.p8 --key-id KEYID --issuer issuer$/m
      )
      expect(xcrun).not.toContain('test-password')
    })
  })
})
