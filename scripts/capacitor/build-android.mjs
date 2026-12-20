import dotenv from 'dotenv'
import { execa } from 'execa'
import path from 'node:path'
import process from 'node:process'

dotenv.config({
  path: 'capacitor.env'
})

const ALLOWED_RELEASE_TYPES = new Set(['APK', 'AAB'])
const projectRoot = process.cwd()
const androidDir = path.resolve(projectRoot, 'android')
const gradlewBin = process.platform === 'win32' ? 'gradlew.bat' : './gradlew'

void run().catch((error) => {
  const message = error instanceof Error ? error.message : String(error)
  console.error('[build-android] Build failed:', message)
  process.exit(1)
})

async function run() {
  const execOpts = /** @type {const} */ ({ stdio: 'inherit' })
  const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm'
  const npxBin = process.platform === 'win32' ? 'npx.cmd' : 'npx'

  await execa(npmBin, ['run', 'android:prebuild'], execOpts) // build PWA
  await execa(npxBin, ['cap', 'sync', 'android'], execOpts) // copy web assets to ./android

  const releaseType = (process.env.ANDROID_RELEASE_TYPE || 'AAB').trim().toUpperCase()
  if (!ALLOWED_RELEASE_TYPES.has(releaseType)) {
    throw new Error(`Unsupported ANDROID_RELEASE_TYPE "${releaseType}". Expected APK or AAB.`)
  }

  // Relative to `./android`, like Gradle resolves it. The signing tools run in the project root.
  const keystoreEnvPath = process.env.ANDROID_KEYSTORE_PATH?.trim()
  const keystorePath = keystoreEnvPath && path.resolve(androidDir, keystoreEnvPath)
  const keystoreAlias = process.env.ANDROID_KEYSTORE_ALIAS?.trim()
  const hasSigningPasswords = Boolean(
    process.env.ANDROID_KEYSTORE_PASSWORD && process.env.ANDROID_KEYSTORE_ALIAS_PASSWORD
  )

  if (releaseType === 'AAB') {
    await execa(gradlewBin, [':app:bundleRelease'], { ...execOpts, cwd: androidDir })

    if (keystorePath && keystoreAlias && hasSigningPasswords) {
      const aabPath = path.join(androidDir, 'app/build/outputs/bundle/release/app-release.aab')
      // Sign AAB using SHA-256 algorithms and read passwords from environment variables (not CLI argv).
      await execa(
        'jarsigner',
        [
          '-sigalg',
          'SHA256withRSA',
          '-digestalg',
          'SHA-256',
          '-keystore',
          keystorePath,
          '-storepass:env',
          'ANDROID_KEYSTORE_PASSWORD',
          '-keypass:env',
          'ANDROID_KEYSTORE_ALIAS_PASSWORD',
          aabPath,
          keystoreAlias
        ],
        execOpts
      )
    }
    return
  }

  // APK build
  await execa(gradlewBin, [':app:assembleRelease'], { ...execOpts, cwd: androidDir })

  if (keystorePath && keystoreAlias && hasSigningPasswords) {
    const unsignedApk = path.join(
      androidDir,
      'app/build/outputs/apk/release/app-release-unsigned.apk'
    )
    const signedApk = path.join(androidDir, 'app/build/outputs/apk/release/app-release-signed.apk')
    // Pass keystore and key passwords via environment variables so they never appear in process argv.
    await execa(
      'apksigner',
      [
        'sign',
        '--ks',
        keystorePath,
        '--ks-key-alias',
        keystoreAlias,
        '--ks-pass',
        'env:ANDROID_KEYSTORE_PASSWORD',
        '--key-pass',
        'env:ANDROID_KEYSTORE_ALIAS_PASSWORD',
        '--out',
        signedApk,
        unsignedApk
      ],
      execOpts
    )
  }
}
