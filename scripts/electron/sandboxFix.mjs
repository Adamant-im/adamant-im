// Based on https://github.com/gergof/electron-builder-sandbox-fix/blob/master/lib/index.js

import fs from 'fs/promises'
import path from 'path'

const SANDBOX_HELP_URL = 'https://github.com/Adamant-im/adamant-im#linux-sandbox'

/** @param {string} message */
const log = (message) => {
  // This hook runs in Node build-time context where app logger dependencies
  // (Pinia/localStorage/browser runtime) are unavailable.
  console.info(`[sandboxFix]   • ${message}`)
}

/**
 * The script never turns the Chromium sandbox off by itself. Without it, a single vulnerability in
 * the page or in the engine gives access to the whole user account, so that is up to the user.
 *
 * @param {string} executableName
 * @returns {string}
 */
const createLoader = (executableName) => `#!/usr/bin/env bash
set -u
SCRIPT_DIR="$( cd "$( dirname "\${BASH_SOURCE[0]}" )" && pwd )"
APP="$SCRIPT_DIR/${executableName}.bin"

# The AppImage launcher made by electron-builder adds --no-sandbox without asking the user
for arg do
  shift
  [ "$arg" = "--no-sandbox" ] || set -- "$@" "$arg"
done

if [ "\${ADAMANT_ALLOW_NO_SANDBOX:-0}" = "1" ]; then
  echo "WARNING: ADAMANT Messenger runs without the Chromium sandbox." >&2
  exec "$APP" --no-sandbox "$@"
fi

has_value() {
  [ "$(cat "$1" 2>/dev/null)" = "$2" ]
}

is_sandbox_restricted() {
  [ ! -u "$SCRIPT_DIR/chrome-sandbox" ] && {
    has_value /proc/sys/kernel/unprivileged_userns_clone 0 ||
      has_value /proc/sys/user/max_user_namespaces 0 ||
      has_value /proc/sys/kernel/apparmor_restrict_unprivileged_userns 1
  }
}

if ! is_sandbox_restricted; then
  exec "$APP" "$@"
fi

show_help() {
  local text="ADAMANT Messenger could not start, because this system does not allow it to use the Chromium sandbox.

How to allow it: ${SANDBOX_HELP_URL}"

  echo "$text" >&2

  # There is no terminal to read it in when the app is started from a menu
  if [ ! -t 2 ]; then
    if command -v zenity >/dev/null; then
      LD_LIBRARY_PATH="" zenity --error --no-markup --text "$text" 2>/dev/null
    elif command -v kdialog >/dev/null; then
      LD_LIBRARY_PATH="" kdialog --error "$text" 2>/dev/null
    fi
  fi
}

# The restriction may have an exception for this app, so the only way to know is to start it
"$APP" "$@" &
APP_PID=$!
IS_STOPPED=0
trap 'IS_STOPPED=1; kill -TERM "$APP_PID" 2>/dev/null' HUP INT TERM

# A signal interrupts \`wait\` before the app exits
while :; do
  wait "$APP_PID"
  STATUS=$?
  kill -0 "$APP_PID" 2>/dev/null || break
done

# Chromium crashes right away if it cannot set up the sandbox
if [ "$STATUS" -ne 0 ] && [ "$IS_STOPPED" = "0" ] && [ "$SECONDS" -lt 10 ]; then
  show_help
fi

exit "$STATUS"
`

/**
 * @param {{ electronPlatformName: string, appOutDir: string, packager: { executableName: string } }} params
 */
const afterPackHook = async (params) => {
  if (params.electronPlatformName !== 'linux') {
    // this fix is only required on linux
    return
  }

  const executable = path.join(params.appOutDir, params.packager.executableName)

  try {
    await fs.rename(executable, executable + '.bin')
    await fs.writeFile(executable, createLoader(params.packager.executableName))
    await fs.chmod(executable, 0o755)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    log('failed to create loader for sandbox fix: ' + message)
    throw new Error('Failed to create loader for sandbox fix', { cause: error })
  }

  log('sandbox fix successfully applied')
}

export default afterPackHook
