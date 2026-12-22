import dotenv from 'dotenv'
import { execa } from 'execa'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'

const ALLOWED_RELEASE_TYPES = new Set(['APK', 'AAB'])
const SIGNING_ENV_KEYS = [
  'ANDROID_KEYSTORE_BASE64',
  'ANDROID_KEYSTORE_PATH',
  'ANDROID_KEYSTORE_ALIAS',
  'ANDROID_KEYSTORE_PASSWORD',
  'ANDROID_KEYSTORE_ALIAS_PASSWORD'
]
const projectRoot = process.cwd()
const androidDir = path.resolve(projectRoot, 'android')
const gradlewBin = process.platform === 'win32' ? 'gradlew.bat' : './gradlew'

/**
 * Loads `capacitor.env` without mutating global `process.env`, so signing passwords
 * are never exposed to `npm`, `npx cap sync`, or `./gradlew` build steps.
 *
 * @returns {Record<string, string>}
 */
function loadCapacitorEnv() {
  if (!fs.existsSync('capacitor.env')) {
    return {}
  }

  return dotenv.parse(fs.readFileSync('capacitor.env', 'utf8'))
}

/**
 * Returns a copy of `process.env` with Android signing secrets stripped and Capacitor CLI
 * telemetry turned off. Capacitor 9 reports runs started by a coding agent without asking.
 *
 * @returns {NodeJS.ProcessEnv}
 */
function createSecretFreeBuildEnv() {
  /** @type {NodeJS.ProcessEnv} */
  const env = { ...process.env }
  for (const key of SIGNING_ENV_KEYS) {
    delete env[key]
  }
  env.CAP_TELEMETRY_DISABLED = '1'
  return env
}

void run().catch((error) => {
  const message = error instanceof Error ? error.message : String(error)
  console.error('[build-android] Build failed:', message)
  process.exit(1)
})

async function run() {
  const capacitorEnv = loadCapacitorEnv()
  const buildEnv = createSecretFreeBuildEnv()
  const buildExecOpts = /** @type {const} */ ({
    stdio: 'inherit',
    env: buildEnv,
    extendEnv: false
  })
  const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm'
  const npxBin = process.platform === 'win32' ? 'npx.cmd' : 'npx'

  await execa(npmBin, ['run', 'android:prebuild'], buildExecOpts) // build PWA
  await execa(npxBin, ['cap', 'sync', 'android'], buildExecOpts) // copy web assets to ./android

  const releaseType = (
    process.env.ANDROID_RELEASE_TYPE ||
    capacitorEnv.ANDROID_RELEASE_TYPE ||
    'AAB'
  )
    .trim()
    .toUpperCase()
  if (!ALLOWED_RELEASE_TYPES.has(releaseType)) {
    throw new Error(`Unsupported ANDROID_RELEASE_TYPE "${releaseType}". Expected APK or AAB.`)
  }

  // Relative to `./android`, like Gradle resolves it. The signing tools run in the project root.
  const keystoreEnvPath = (
    process.env.ANDROID_KEYSTORE_PATH ||
    capacitorEnv.ANDROID_KEYSTORE_PATH ||
    ''
  ).trim()
  const keystorePath = keystoreEnvPath && path.resolve(androidDir, keystoreEnvPath)
  const keystoreAlias = (
    process.env.ANDROID_KEYSTORE_ALIAS ||
    capacitorEnv.ANDROID_KEYSTORE_ALIAS ||
    ''
  ).trim()
  const keystorePassword =
    process.env.ANDROID_KEYSTORE_PASSWORD || capacitorEnv.ANDROID_KEYSTORE_PASSWORD || ''
  const keystoreAliasPassword =
    process.env.ANDROID_KEYSTORE_ALIAS_PASSWORD || capacitorEnv.ANDROID_KEYSTORE_ALIAS_PASSWORD || ''
  const hasSigningPasswords = Boolean(keystorePassword && keystoreAliasPassword)

  /** @type {NodeJS.ProcessEnv} */
  const signingEnv = {
    ...buildEnv,
    ANDROID_KEYSTORE_PASSWORD: keystorePassword,
    ANDROID_KEYSTORE_ALIAS_PASSWORD: keystoreAliasPassword
  }
  const signingExecOpts = /** @type {const} */ ({
    stdio: 'inherit',
    env: signingEnv,
    extendEnv: false
  })

  if (releaseType === 'AAB') {
    await execa(gradlewBin, [':app:bundleRelease'], { ...buildExecOpts, cwd: androidDir })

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
        signingExecOpts
      )
    }
    return
  }

  // APK build
  await execa(gradlewBin, [':app:assembleRelease'], { ...buildExecOpts, cwd: androidDir })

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
      signingExecOpts
    )
  }
}
