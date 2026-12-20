// copied and modified from https://github.com/gergof/electron-builder-sandbox-fix/blob/master/lib/index.js

import fs from 'fs/promises'
import path from 'path'

/** @param {string} message */
const log = (message) => {
  // This hook runs in Node build-time context where app logger dependencies
  // (Pinia/localStorage/browser runtime) are unavailable.
  console.info(`[sandboxFix]   • ${message}`)
}

/**
 * @param {{ electronPlatformName: string, appOutDir: string, packager: { executableName: string } }} params
 */
const afterPackHook = async (params) => {
  if (params.electronPlatformName !== 'linux') {
    // this fix is only required on linux
    return
  }

  const executable = path.join(params.appOutDir, params.packager.executableName)

  const loaderScript = `#!/usr/bin/env bash
set -u
SCRIPT_DIR="$( cd "$( dirname "\${BASH_SOURCE[0]}" )" && pwd )"

# Keep Chromium sandboxing enabled by default. Only fall back to --no-sandbox when the host
# kernel explicitly blocks unprivileged user namespaces and no SUID chrome-sandbox is usable.
USE_NO_SANDBOX=0
if [ "\${ADAMANT_ALLOW_NO_SANDBOX:-0}" = "1" ]; then
  USE_NO_SANDBOX=1
elif [ ! -u "$SCRIPT_DIR/chrome-sandbox" ]; then
  if [ -r /proc/sys/kernel/unprivileged_userns_clone ] && [ "$(cat /proc/sys/kernel/unprivileged_userns_clone 2>/dev/null)" = "0" ]; then
    USE_NO_SANDBOX=1
  elif [ -r /proc/sys/user/max_user_namespaces ] && [ "$(cat /proc/sys/user/max_user_namespaces 2>/dev/null)" = "0" ]; then
    USE_NO_SANDBOX=1
  elif [ -r /proc/sys/kernel/apparmor_restrict_unprivileged_userns ] && [ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null)" = "1" ]; then
    USE_NO_SANDBOX=1
  fi
fi

if [ "$USE_NO_SANDBOX" = "1" ]; then
  exec "$SCRIPT_DIR/${params.packager.executableName}.bin" "--no-sandbox" "$@"
fi

exec "$SCRIPT_DIR/${params.packager.executableName}.bin" "$@"
`
  try {
    await fs.rename(executable, executable + '.bin')
    await fs.writeFile(executable, loaderScript)
    await fs.chmod(executable, 0o755)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    log('failed to create loader for sandbox fix: ' + message)
    throw new Error('Failed to create loader for sandbox fix', { cause: error })
  }

  log('sandbox fix successfully applied')
}

export default afterPackHook
