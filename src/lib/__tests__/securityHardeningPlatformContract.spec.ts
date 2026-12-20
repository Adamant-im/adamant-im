// @vitest-environment node

import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { resolveProtocolFilePath } from '@/electron/protocolPath'
import {
  TOR_CONTENT_SECURITY_POLICY,
  findUnsafeRuntimeSources
} from '../../../vite-config/plugins/cspHardeningPlugin'
import { createManifest } from '../../../vite-config/manifest'
import cspReportHandler from '../../../api/csp-report'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const readRepoFile = (rel: string) => readFileSync(path.join(projectRoot, rel), 'utf8')

describe('Security hardening: Electron, Android, CSP, Tor, API & CI/CD contracts', () => {
  it('enables restrictive Electron Fuses and minimal macOS entitlements in builder configs', () => {
    for (const builderFile of ['electron-builder.yml', 'electron-builder.arm64.yml']) {
      const content = readRepoFile(builderFile)
      expect(content, builderFile).toContain('electronFuses:')
      expect(content, builderFile).toContain('runAsNode: false')
      expect(content, builderFile).toContain('enableCookieEncryption: true')
      expect(content, builderFile).toContain('enableNodeOptionsEnvironmentVariable: false')
      expect(content, builderFile).toContain('enableNodeCliInspectArguments: false')
      expect(content, builderFile).toContain('enableEmbeddedAsarIntegrityValidation: true')
      expect(content, builderFile).toContain('onlyLoadAppFromAsar: true')
      expect(content, builderFile).toContain('grantFileProtocolExtraPrivileges: false')
      expect(content, builderFile).toContain(
        "entitlementsInherit: './build/osx/entitlements.mac.inherit.plist'"
      )
    }

    const mainEntitlements = readRepoFile('build/osx/entitlements.mac.plist')
    expect(mainEntitlements).not.toContain('allow-unsigned-executable-memory')
    expect(mainEntitlements).toContain('com.apple.security.device.camera')

    const inheritEntitlements = readRepoFile('build/osx/entitlements.mac.inherit.plist')
    expect(inheritEntitlements).not.toContain('allow-unsigned-executable-memory')
    expect(inheritEntitlements).not.toContain('com.apple.security.device.camera')
  })

  it('hardens Electron main.js, verifyMainBundle.mjs, and blocks main/preload over app://', () => {
    const mainSource = readRepoFile('src/electron/main.js')
    expect(mainSource).toContain('if (import.meta.env.DEV && process.env.VITE_DEV_SERVER_URL)')
    expect(mainSource).toContain('setPermissionCheckHandler')
    expect(mainSource).toContain('setPermissionRequestHandler')
    expect(mainSource).toContain("app.on('web-contents-created'")
    expect(mainSource).toContain("webContents.on('will-redirect'")
    expect(mainSource).toContain("webContents.on('will-frame-navigate'")
    expect(mainSource).toContain('x-content-type-options')
    expect(mainSource).toContain('referrer-policy')
    expect(mainSource).toContain("frame-src 'none'")
    expect(mainSource).toContain('dialog.showMessageBox')

    const verifyScript = readRepoFile('scripts/electron/verifyMainBundle.mjs')
    expect(verifyScript).toContain('VITE_DEV_SERVER_URL')
    expect(verifyScript).toContain('openDevTools')

    const root = path.resolve('/app/dist-electron')
    expect(resolveProtocolFilePath(root, '/main.js')).toBeNull()
    expect(resolveProtocolFilePath(root, '/preload.cjs')).toBeNull()
    expect(resolveProtocolFilePath(root, '/assets/index.js.map')).toBeNull()
    expect(resolveProtocolFilePath(root, '/.env')).toBeNull()
    expect(resolveProtocolFilePath(root, '/index.html')).toBe(path.join(root, 'index.html'))
  })

  it('hardens Android build script, R8 minification, Gradle SHA-256, and networkSecurityConfig', () => {
    const buildAndroid = readRepoFile('scripts/capacitor/build-android.mjs')
    expect(buildAndroid).not.toContain('shell: true')
    expect(buildAndroid).toContain('SHA256withRSA')
    expect(buildAndroid).toContain('env:ANDROID_KEYSTORE_PASSWORD')

    const gradle = readRepoFile('android/app/build.gradle')
    expect(gradle).toContain('minifyEnabled true')
    expect(gradle).toContain('shrinkResources true')

    const wrapper = readRepoFile('android/gradle/wrapper/gradle-wrapper.properties')
    expect(wrapper).toMatch(/distributionSha256Sum=[0-9a-f]{64}/)

    const manifest = readRepoFile('android/app/src/main/AndroidManifest.xml')
    expect(manifest).toContain('android:networkSecurityConfig="@xml/network_security_config"')

    const netSec = readRepoFile('android/app/src/main/res/xml/network_security_config.xml')
    expect(netSec).toContain('cleartextTrafficPermitted="false"')
    expect(netSec).toContain('<certificates src="system" />')

    const androidVite = readRepoFile('vite-android.config.ts')
    expect(androidVite).not.toContain('VitePWA')
  })

  it('detects global-qualified eval/Function, enforces Tor CSP/manifest isolation, and redacts chat paths in csp-report', async () => {
    expect(findUnsafeRuntimeSources('a.js', 'window.eval("1")')).toContain('a.js: direct eval')
    expect(findUnsafeRuntimeSources('a.js', 'globalThis["eval"]("1")')).toContain(
      'a.js: direct eval'
    )
    expect(findUnsafeRuntimeSources('a.js', '(0, eval)("1")')).toContain('a.js: direct eval')
    expect(findUnsafeRuntimeSources('a.js', 'globalThis.Function("return 1")')).toContain(
      'a.js: Function constructor'
    )
    expect(findUnsafeRuntimeSources('a.js', 'self["Function"]("return 1")')).toContain(
      'a.js: Function constructor'
    )

    expect(TOR_CONTENT_SECURITY_POLICY).toContain("connect-src 'self' http://*.onion ws://*.onion")
    expect(TOR_CONTENT_SECURITY_POLICY).not.toContain('https:')
    expect(TOR_CONTENT_SECURITY_POLICY).not.toContain('wss:')

    const torManifest = createManifest('tor')
    expect(torManifest.scope).toBe('/')
    expect(torManifest.related_applications).toBeUndefined()
    expect(torManifest.prefer_related_applications).toBe(false)

    // Verify api/csp-report.js strips chat partner path from document-uri and omits userAgent
    const stdoutWrite = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    const response = {
      statusCode: 200,
      setHeader() {
        return this
      },
      status(code: number) {
        this.statusCode = code
        return this
      },
      json() {
        return this
      },
      end() {
        return this
      }
    }

    await cspReportHandler(
      {
        method: 'POST',
        headers: {
          host: 'dev.adamant.im',
          'user-agent': 'Fingerprint-Browser/99.0'
        },
        body: {
          'csp-report': {
            'document-uri': 'https://dev.adamant.im/chats/U1234567890123456789?foo=secret',
            'violated-directive': 'script-src',
            'blocked-uri': 'https://evil.example/a.js?token=123'
          }
        }
      },
      response
    )

    expect(response.statusCode).toBe(204)
    const logged = JSON.parse(String(stdoutWrite.mock.calls[0][0]))
    expect(logged.userAgent).toBeUndefined()
    expect(logged.violations[0].documentUri).toBe('https://dev.adamant.im')
    expect(JSON.stringify(logged)).not.toContain('U1234567890123456789')
    expect(JSON.stringify(logged)).not.toContain('token=123')
    stdoutWrite.mockRestore()
  })

  it('pins all external GitHub Actions to 40-char commit SHAs and declares workflow permissions', () => {
    const workflowDir = path.join(projectRoot, '.github/workflows')
    const workflowFiles = readdirSync(workflowDir).filter((f) => f.endsWith('.yml'))
    const actionFiles = [
      ...workflowFiles.map((f) => `.github/workflows/${f}`),
      '.github/actions/setup-node/action.yml'
    ]

    for (const relPath of actionFiles) {
      const content = readRepoFile(relPath)
      const usesMatches = [...content.matchAll(/uses:\s*([^\s#]+)/g)].map((m) => m[1])
      for (const target of usesMatches) {
        if (target.startsWith('./')) continue
        expect(target, `${relPath} must SHA-pin ${target}`).toMatch(/@[0-9a-f]{40}$/)
      }
    }

    for (const wf of workflowFiles) {
      const content = readRepoFile(`.github/workflows/${wf}`)
      expect(content, `${wf} must declare permissions:`).toMatch(/^permissions:/m)
      expect(content, `${wf} must not pass --token on surge CLI`).not.toContain('--token')
      expect(content, `${wf} must not pass --keystorepass on CLI`).not.toContain('--keystorepass')
    }
  })
})
