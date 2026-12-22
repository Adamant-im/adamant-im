// `electron-builder` notarize hook is loaded as CommonJS.
const { notarize } = require('@electron/notarize')
const fs = require('node:fs')
const path = require('node:path')
const dotenv = require('dotenv')

/**
 * @typedef {Object} AfterSignContext
 * @property {string} electronPlatformName
 * @property {string} appOutDir
 * @property {{ appInfo: { productFilename: string } }} packager
 */

/** @param {...unknown} args */
const logInfo = (...args) => console.info('[notarizing]', ...args)

/**
 * @param {unknown} value
 * @returns {value is string}
 */
const hasValue = (value) => typeof value === 'string' && value.trim().length > 0

/** @param {string} relativeFilePath */
const loadEnvIfExists = (relativeFilePath) => {
  const absolutePath = path.resolve(process.cwd(), relativeFilePath)

  if (fs.existsSync(absolutePath)) {
    const parsedEnv = dotenv.parse(fs.readFileSync(absolutePath))

    for (const [key, value] of Object.entries(parsedEnv)) {
      if (key === 'APPLE_NOTARIZE') {
        continue
      }

      if (process.env[key] === undefined) {
        process.env[key] = value
      }
    }
  }
}

const bootstrapNotarizationEnv = () => {
  // Local convenience: load only Electron-specific env files so unrelated app/test
  // dotenv files (`.env`, `.env.local`) are never pulled into signing hooks.
  loadEnvIfExists('electron-builder.env.local')
  loadEnvIfExists('electron-builder.env')
}

/**
 * @param {AfterSignContext} context
 */
exports.default = async function notarizing(context) {
  const shouldNotarize = process.env.APPLE_NOTARIZE === 'true'
  bootstrapNotarizationEnv()

  const { electronPlatformName, appOutDir } = context

  if (electronPlatformName !== 'darwin') {
    return
  }

  // Read notarization toggle only from process env at startup.
  // This prevents local dotenv files from forcing notarization
  // for plain `electron:build` scripts.
  if (!shouldNotarize) {
    logInfo('APPLE_NOTARIZE=false | Skipping the notarization')
    return
  }

  const appName = context.packager.appInfo.productFilename

  logInfo(`Preparing the app ${appName} for notarization`)

  const appPath = `${appOutDir}/${appName}.app`

  const keychainProfile = process.env.APPLE_KEYCHAIN_PROFILE
  const keychain = process.env.APPLE_KEYCHAIN
  const appleApiKey = process.env.APPLE_API_KEY
  const appleApiKeyId = process.env.APPLE_API_KEY_ID
  const appleApiIssuer = process.env.APPLE_API_ISSUER
  const appleId = process.env.APPLE_ID
  const appleIdPassword =
    process.env.APPLE_APP_SPECIFIC_PASSWORD ??
    process.env.APPLE_APP_PASSWORD ??
    process.env.APPLE_PASSWORD
  const teamId = process.env.APPLE_TEAM_ID

  if (hasValue(keychainProfile)) {
    logInfo('Using notarytool keychain profile')
    return notarize({
      appPath,
      keychainProfile,
      ...(hasValue(keychain) ? { keychain } : {})
    })
  }

  if (hasValue(appleApiKey) && hasValue(appleApiKeyId)) {
    logInfo('Using App Store Connect API key credentials')
    return notarize({
      appPath,
      appleApiKey: path.resolve(appleApiKey),
      appleApiKeyId,
      ...(hasValue(appleApiIssuer) ? { appleApiIssuer } : {})
    })
  }

  if (hasValue(appleId) && hasValue(appleIdPassword) && hasValue(teamId)) {
    logInfo(
      'Warning: using Apple ID password credentials. Prefer APPLE_KEYCHAIN_PROFILE or APPLE_API_KEY to avoid passing passwords via CLI arguments.'
    )
    return notarize({
      appPath,
      appleId,
      appleIdPassword,
      teamId
    })
  }

  throw new Error(
    'Notarization credentials are missing. Provide one strategy: ' +
      'APPLE_KEYCHAIN_PROFILE[+APPLE_KEYCHAIN], or APPLE_API_KEY+APPLE_API_KEY_ID[+APPLE_API_ISSUER], or APPLE_ID+APPLE_APP_SPECIFIC_PASSWORD+APPLE_TEAM_ID.'
  )
}
