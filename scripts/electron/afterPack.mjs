import { applyElectronFuses } from './electronFuses.mjs'
import applySandboxFix from './sandboxFix.mjs'

/**
 * electron-builder `afterPack` hook. The order matters: the sandbox fix renames the binary.
 * Code signing runs later, so the changed binary is the one that gets signed.
 * @param {import('app-builder-lib').AfterPackContext} context
 */
export default async function afterPack(context) {
  await applyElectronFuses(context)
  await applySandboxFix(context)
}
