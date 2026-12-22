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
      // Fuses set by electron-builder itself would be applied after the Linux binary is renamed
      expect(content, builderFile).not.toContain('electronFuses')
      expect(content, builderFile).toContain("afterPack: 'scripts/electron/afterPack.mjs'")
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
    // The camera reads QR codes, and the app has a setting for desktop notifications
    expect(mainSource).toContain("ALLOWED_PERMISSIONS = new Set(['media', 'notifications'])")
    expect(mainSource).toContain("app.on('web-contents-created'")
    expect(mainSource).toContain("webContents.on('will-redirect'")
    expect(mainSource).toContain("webContents.on('will-frame-navigate'")
    // Links of the main frame are left to `will-navigate`, which opens them in the browser
    expect(mainSource).toContain('if (details?.isMainFrame) return')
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
    // The path is documented as relative to `./android`, while the tools run in the project root
    expect(buildAndroid).toContain('path.resolve(androidDir, keystoreEnvPath)')
    // Capacitor 9 reports agent-driven runs without consent unless this variable is set
    expect(buildAndroid).toContain("env.CAP_TELEMETRY_DISABLED = '1'")
    const { scripts } = JSON.parse(readRepoFile('package.json'))
    for (const command of `${scripts['android:run']} && ${scripts['android:open']}`.split(' && ')) {
      expect(command).toMatch(/^cross-env CAP_TELEMETRY_DISABLED=1 cap /)
    }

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
    expect(androidVite).toContain('VitePWA(')
    expect(androidVite).toContain('selfDestroying: true')
    expect(androidVite).toContain("filename: 'service-worker.js'")
    expect(androidVite).toContain('manifest: false')
  })

  it('serializes preview deploy and teardown per repository and PR with pre-publish recheck', () => {
    const previewDeploy = readRepoFile('.github/workflows/preview-deploy.yml')
    const previewTeardown = readRepoFile('.github/workflows/preview-teardown.yml')

    expect(previewDeploy).toContain(
      'group: preview-${{ github.event.workflow_run.head_repository.full_name }}-${{ needs.find-pull-request.outputs.number }}'
    )
    expect(previewDeploy).toContain('cancel-in-progress: false')
    expect(previewDeploy).toContain('Verify pull request is still open at this commit')
    expect(previewDeploy).toContain("if: steps.verify.outputs.should_deploy == 'true'")

    expect(previewTeardown).toContain(
      'group: preview-${{ github.event.pull_request.head.repo.full_name }}-${{ github.event.number }}'
    )
    expect(previewTeardown).toContain('cancel-in-progress: false')
    expect(previewTeardown).toContain(
      'if: github.event.pull_request.head.repo.full_name == github.repository'
    )

    const pwaTestnet = readRepoFile('.github/workflows/pwa-testnet.yml')
    expect(pwaTestnet).toContain("'https://msg-adamant-testnet.surge.sh'")
    expect(pwaTestnet).toContain("'http://msg-testnet.adamant.im'")
    expect(pwaTestnet).toContain("'http://dev-testnet.adamant.im'")
  })

  it('gates dev screens and dev-mode unlock behind import.meta.env.DEV', () => {
    const router = readRepoFile('src/router/index.js')
    const options = readRepoFile('src/views/Options.vue')
    const buildInfoDialog = readRepoFile('src/components/BuildInfoDialog.vue')

    expect(router).toContain('import.meta.env.DEV')
    expect(options).toContain('const isDevScreensAvailable = import.meta.env.DEV')
    expect(options).toContain('v-if="isDevScreensAvailable && isDevModeEnabled"')
    expect(options).toContain(':allow-dev-mode-unlock="isDevScreensAvailable"')
    expect(buildInfoDialog).toContain(
      'const canUnlockDevMode = computed(() => import.meta.env.DEV && props.allowDevModeUnlock)'
    )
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

  it('never lets electron-builder publish from CI, as these workflows have no token for it', () => {
    const workflowDir = path.join(projectRoot, '.github/workflows')
    const commands = readdirSync(workflowDir)
      .filter((file) => file.endsWith('.yml'))
      .flatMap((file) =>
        readRepoFile(`.github/workflows/${file}`)
          .split('\n')
          .filter((line) => !/^\s*#/.test(line))
          .filter((line) => /\belectron-builder\b|electron:build(?!:prepare)/.test(line))
          .map((line) => [file, line.trim()])
      )

    expect(commands.map(([file]) => file).sort()).toEqual([
      'electron-linux.yml',
      'electron-mac.yml',
      'electron-windows.yml'
    ])
    for (const [file, command] of commands) {
      expect(command, file).toMatch(/ --publish never$/)
      // npm passes only the arguments after `--` to the script
      if (command.includes('npm run')) expect(command, file).toContain(' -- --publish never')
    }
  })

  describe('workflows started by a pull request', () => {
    const workflowDir = path.join(projectRoot, '.github/workflows')
    const workflows = readdirSync(workflowDir)
      .filter((file) => file.endsWith('.yml'))
      .map((file) => [file, readRepoFile(`.github/workflows/${file}`)] as const)
    const withTrigger = (trigger: string) =>
      workflows.filter(([, content]) => new RegExp(`^  ${trigger}:`, 'm').test(content))

    it('never give secrets to the code of the pull request', () => {
      const untrusted = withTrigger('pull_request')
      expect(untrusted.map(([file]) => file)).toContain('preview.yml')

      for (const [file, content] of untrusted) {
        expect(content, file).not.toMatch(/\$\{\{[^}]*\bsecrets\b|^\s+environment:/m)
      }
      expect(readRepoFile('.github/workflows/preview.yml')).not.toMatch(/: write\b/)
    })

    it('never run the code of the pull request next to secrets', () => {
      const privileged = [...withTrigger('workflow_run'), ...withTrigger('pull_request_target')]
      expect(privileged.map(([file]) => file).sort()).toEqual([
        'preview-deploy.yml',
        'preview-teardown.yml'
      ])

      for (const [file, content] of privileged) {
        // Only pull requests from this repository
        expect(content, file).toMatch(/head(_repository|\.repo)\.full_name == github\.repository/)
        // Only the trusted code, which does not install or build anything from the checkout
        const refs = [...content.matchAll(/^\s+ref: (.+)$/gm)].map(([, ref]) => ref)
        expect(refs, file).toEqual(['${{ github.event.repository.default_branch }}'])
        expect(content.match(/uses: actions\/checkout@/g), file).toHaveLength(1)
        expect(content, file).not.toMatch(/npm (ci|run|test|exec)|npx /)
        // Values set by the author of the pull request must not become a part of a script
        for (const [, script] of content.matchAll(/^\s+run: ((?:.|\n {10,})+)/gm)) {
          expect(script, file).not.toContain('${{')
        }
      }
    })
  })
})
