/**
 * Electron fuses: features that are switched off in the packaged binary itself, so that they
 * cannot be turned on with an environment variable or a command line argument.
 *
 * They are set here and not with the `electronFuses` option of electron-builder, because it
 * applies them after the `afterPack` hook. On Linux the hook replaces the binary with a loader
 * script by then, and the build fails.
 */
export const ELECTRON_FUSES = Object.freeze({
  runAsNode: false,
  enableCookieEncryption: true,
  enableNodeOptionsEnvironmentVariable: false,
  enableNodeCliInspectArguments: false,
  enableEmbeddedAsarIntegrityValidation: true,
  onlyLoadAppFromAsar: true,
  grantFileProtocolExtraPrivileges: false
})

/**
 * @param {import('app-builder-lib').AfterPackContext} context
 */
export async function applyElectronFuses(context) {
  const { packager } = context

  await packager.addElectronFuses(context, await packager.generateFuseConfig(ELECTRON_FUSES))
}
