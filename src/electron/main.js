import { app, BrowserWindow, dialog, Menu, protocol, session, shell } from 'electron'
import { fileURLToPath, URL } from 'node:url'
import path from 'node:path'
import { readFile } from 'node:fs/promises'

// The one place URI schemes are defined, shared with the renderer and derived from
// `adamant-wallets`. Hardcoding a second copy here is what silently blocked the `ethereum:`,
// `dash:` and `doge:` links the app itself generates.
import { ALLOWED_URI_PROTOCOLS } from '@/lib/uriSchemes'
import { resolveProtocolFilePath } from './protocolPath.js'

const SCHEME = 'app'
const isDirectExternalProtocol = (value) => value === 'http:' || value === 'https:'
// Camera for QR codes, and new message notifications
const ALLOWED_PERMISSIONS = new Set(['media', 'notifications'])
const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
// Electron main process runs in Node.js context, so browser logger dependencies are not used here.
const logInfo = (...args) => console.info('[electron-main]', ...args)
const useLegacyChromeDevtoolsExtension =
  import.meta.env.DEV && process.env.ELECTRON_USE_CHROME_DEVTOOLS_EXTENSION === 'true'
const suppressChromiumLogs = process.env.ELECTRON_SUPPRESS_CHROMIUM_LOGS !== 'false'
const mimeTypes = {
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.cjs': 'text/javascript',
  '.html': 'text/html',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.svgz': 'image/svg+xml',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.txt': 'text/plain'
}
const electronRendererCsp = [
  `default-src 'self'`,
  `base-uri 'self'`,
  `object-src 'none'`,
  `frame-src 'none'`,
  `frame-ancestors 'none'`,
  `form-action 'self'`,
  `manifest-src 'self'`,
  `script-src 'self' 'wasm-unsafe-eval'`,
  `style-src 'self' 'unsafe-inline'`,
  `img-src 'self' data: blob: http: https:`,
  `font-src 'self' data:`,
  `connect-src 'self' ws: wss: http: https: blob:`,
  `worker-src 'self' blob:`,
  `media-src 'self' data: blob: http: https:`
].join('; ')
const svgAssetCsp = `default-src 'none'; style-src 'unsafe-inline'; sandbox`
const baseSecurityHeaders = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer'
}

function getDevServerOrigin() {
  if (!import.meta.env.DEV) return null
  const devUrl = process.env.VITE_DEV_SERVER_URL
  if (!devUrl) return null
  try {
    return new URL(devUrl).origin
  } catch {
    return null
  }
}

// Keep a global reference of the window object, if you don't, the window will
// be closed automatically when the JavaScript object is garbage collected
let appWindow

if (import.meta.env.DEV) {
  app.commandLine.appendSwitch(
    'disable-features',
    'AutofillServerCommunication,AutofillEnableAccountWalletStorage'
  )

  if (suppressChromiumLogs) {
    app.commandLine.appendSwitch('log-level', '3')
  }
}

// Standard scheme must be registered before the app is ready
protocol.registerSchemesAsPrivileged([
  {
    scheme: SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      allowServiceWorkers: true
    }
  }
])

// Adapted from https://github.com/nklayman/vue-cli-plugin-electron-builder/blob/master/lib/createProtocol.js
function createProtocol(scheme, customProtocol) {
  const targetProtocol = customProtocol || protocol
  if (targetProtocol.isProtocolHandled(scheme)) {
    return
  }

  targetProtocol.handle(scheme, async (request) => {
    const staticRoot = path.resolve(__dirname)
    let pathName

    try {
      const parsedRequestUrl = new URL(request.url)
      if (parsedRequestUrl.hostname !== '.') {
        return new Response('Forbidden', {
          status: 403,
          headers: { ...baseSecurityHeaders, 'content-type': 'text/plain' }
        })
      }
      pathName = decodeURI(parsedRequestUrl.pathname) // Needed in case URL contains spaces
    } catch {
      return new Response('Bad Request', {
        status: 400,
        headers: { ...baseSecurityHeaders, 'content-type': 'text/plain' }
      })
    }

    // `path.join(__dirname, pathName)` let a compromised renderer walk out of the bundle
    // directory: `new URL('app://./../../etc/passwd').pathname` normalizes to an absolute
    // path, and on Windows a percent-encoded backslash survives `decodeURI` and is treated
    // as a separator. `path.resolve` canonicalizes every form, and the prefix check rejects
    // anything that still lands outside the bundle.
    const filePath = resolveProtocolFilePath(staticRoot, pathName)

    if (!filePath) {
      return new Response('Forbidden', {
        status: 403,
        headers: { ...baseSecurityHeaders, 'content-type': 'text/plain' }
      })
    }

    try {
      // The canonical path was confined to staticRoot immediately above.
      // eslint-disable-next-line security/detect-non-literal-fs-filename
      const data = await readFile(filePath)
      const extension = path.extname(filePath).toLowerCase()
      const mimeType = mimeTypes[extension] || 'application/octet-stream'
      const headers = {
        ...baseSecurityHeaders,
        'content-type': mimeType
      }

      if (extension === '.html') {
        headers['content-security-policy'] = electronRendererCsp
      } else if (extension === '.svg' || extension === '.svgz') {
        headers['content-security-policy'] = svgAssetCsp
      }

      return new Response(data, {
        headers
      })
    } catch (error) {
      console.error(`Failed to read ${pathName} on ${scheme} protocol`, error)
      return new Response('Not Found', {
        status: 404,
        headers: {
          ...baseSecurityHeaders,
          'content-type': 'text/plain'
        }
      })
    }
  })
}

function isInternalUrl(url) {
  try {
    const parsed = new URL(url)
    if (parsed.protocol === `${SCHEME}:` && parsed.hostname === '.') {
      return true
    }

    const devOrigin = getDevServerOrigin()
    return Boolean(devOrigin && parsed.origin === devOrigin)
  } catch {
    return false
  }
}

async function openSafeExternalUrl(url) {
  let parsed
  try {
    parsed = new URL(url)
  } catch (error) {
    logInfo('Blocked external URL (unparsable):', url, error)
    return
  }

  if (!ALLOWED_URI_PROTOCOLS.has(parsed.protocol)) {
    logInfo('Blocked external URL for an unsupported protocol:', url)
    return
  }

  if (isDirectExternalProtocol(parsed.protocol)) {
    await shell.openExternal(parsed.href)
    return
  }

  // Prompt before handing non-HTTP(S) schemes (mailto:, bitcoin:, tg:, magnet:, etc.) to the OS.
  const { response } = await dialog.showMessageBox(appWindow ?? undefined, {
    type: 'question',
    buttons: ['Cancel', 'Open'],
    defaultId: 0,
    cancelId: 0,
    title: 'Open External Application',
    message: `Allow ADAMANT Messenger to open an external "${parsed.protocol}" link?`,
    detail: parsed.href
  })

  if (response === 1) {
    await shell.openExternal(parsed.href)
  }
}

/**
 * Keeps remote content out of the application window.
 *
 * Without this, a link in a chat message — or a script that reached the renderer — can
 * navigate the window itself to an arbitrary origin. The renderer CSP is attached to `.html`
 * responses served over the `app://` protocol, so after such a navigation the desktop app
 * would be showing remote content with no CSP at all. `window.open` would likewise spawn a
 * second Electron window for the target site instead of handing it to the system browser.
 */
function restrictNavigation(webContents) {
  webContents.setWindowOpenHandler(({ url }) => {
    void openSafeExternalUrl(url)
    return { action: 'deny' }
  })

  const handleNavigation = (event, url) => {
    if (isInternalUrl(url)) return

    event.preventDefault()
    void openSafeExternalUrl(url)
  }

  webContents.on('will-navigate', handleNavigation)
  webContents.on('will-redirect', handleNavigation)
  webContents.on('will-frame-navigate', (details) => {
    // Also fires for the main frame, and before `will-navigate`. Blocking it here would keep
    // external links from opening in the browser, which the handler above takes care of.
    if (details?.isMainFrame) return

    const targetUrl = typeof details === 'string' ? details : details?.url
    if (targetUrl && isInternalUrl(targetUrl)) return
    if (details && typeof details.preventDefault === 'function') {
      details.preventDefault()
    }
    if (targetUrl) {
      logInfo('Blocked subframe navigation to:', targetUrl)
    }
  })

  webContents.on('will-attach-webview', (event) => {
    // The application does not use <webview>; anything that tries to attach one is hostile
    event.preventDefault()
  })
}

/**
 * Lets only the app's own pages use the permissions they need. Origins are parsed rather than
 * compared as text: Electron reports the app as `app://./`, with a trailing slash.
 */
function isAllowedMediaPermissionCheck(details) {
  return details?.mediaType === 'video'
}

function isAllowedMediaPermissionRequest(details) {
  return (
    Array.isArray(details?.mediaTypes) &&
    details.mediaTypes.length > 0 &&
    details.mediaTypes.every((type) => type === 'video')
  )
}

function configureSessionPermissions() {
  session.defaultSession.setPermissionCheckHandler(
    (_webContents, permission, requestingOrigin, details) => {
      if (!ALLOWED_PERMISSIONS.has(permission) || !isInternalUrl(requestingOrigin)) {
        return false
      }
      if (permission === 'media') {
        return isAllowedMediaPermissionCheck(details)
      }
      return true
    }
  )

  session.defaultSession.setPermissionRequestHandler(
    (webContents, permission, callback, details) => {
      const requestingUrl = details?.requestingUrl || webContents.getURL()
      const allowed =
        ALLOWED_PERMISSIONS.has(permission) &&
        isInternalUrl(requestingUrl) &&
        (permission !== 'media' || isAllowedMediaPermissionRequest(details))

      callback(allowed)
    }
  )
}

app.on('web-contents-created', (_event, contents) => {
  restrictNavigation(contents)
})

function createWindow() {
  // Create the browser window
  appWindow = new BrowserWindow({
    name: 'ADAMANT Messenger',
    width: 800,
    height: 800,
    minWidth: 380,
    minHeight: 624,
    icon: path.join(__dirname, '/icon.png'),
    // These are the current Electron defaults. They are stated explicitly so that a future
    // Electron upgrade, or a copy of this config, cannot silently relax them.
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true
    }
  })

  if (import.meta.env.DEV && process.env.VITE_DEV_SERVER_URL) {
    // Load the url of the dev server only in development builds
    appWindow.loadURL(process.env.VITE_DEV_SERVER_URL)
    appWindow.webContents.openDevTools()
  } else {
    // Load the index.html when not in development
    createProtocol(SCHEME)
    appWindow.loadURL(`${SCHEME}://./index.html`)
  }

  appWindow.on('closed', () => {
    appWindow = null
  })

  const template = [
    {
      label: 'ADAMANT Messenger',
      submenu: [
        { label: 'About ADAMANT Messenger', selector: 'orderFrontStandardAboutPanel:' },
        {
          label: 'Hide',
          accelerator: 'Command+H',
          click: function () {
            app.hide()
          }
        },
        { type: 'separator' },
        {
          label: 'Quit',
          accelerator: 'Command+Q',
          click: function () {
            app.quit()
          }
        }
      ]
    },
    {
      label: 'Edit',
      submenu: [
        { label: 'Undo', accelerator: 'CmdOrCtrl+Z', selector: 'undo:' },
        { label: 'Redo', accelerator: 'Shift+CmdOrCtrl+Z', selector: 'redo:' },
        { type: 'separator' },
        { label: 'Cut', accelerator: 'CmdOrCtrl+X', selector: 'cut:' },
        { label: 'Copy', accelerator: 'CmdOrCtrl+C', selector: 'copy:' },
        { label: 'Paste', accelerator: 'CmdOrCtrl+V', selector: 'paste:' },
        { label: 'Select All', accelerator: 'CmdOrCtrl+A', selector: 'selectAll:' }
      ]
    }
  ]

  if (process.platform === 'darwin') {
    Menu.setApplicationMenu(Menu.buildFromTemplate(template))
  }
}

// Quit when all windows are closed
app.on('window-all-closed', () => {
  app.quit()
})

app.on('activate', () => {
  // On macOS it's common to re-create a window in the app when the dock icon is clicked and there are no other windows open
  if (appWindow === null) {
    createWindow()
  }
})

// This method will be called when Electron has finished initialization and is ready to create browser windows.
// Some APIs can only be used after this event occurs.
app.on('ready', async () => {
  configureSessionPermissions()

  if (import.meta.env.DEV && useLegacyChromeDevtoolsExtension) {
    // Install Vue Devtools
    const { installExtension, VUEJS_DEVTOOLS } = await import('electron-devtools-installer')

    installExtension(VUEJS_DEVTOOLS, { loadExtensionOptions: { allowFileAccess: true } })
      .then((name) => logInfo(`Electron extensions: added ${name}`))
      .catch((err) => logInfo('Electron extensions: an error occurred:', err))
  }
  createWindow()
})

// Exit cleanly on request from parent process in development mode
if (import.meta.env.DEV) {
  if (process.platform === 'win32') {
    process.on('message', (data) => {
      if (data === 'graceful-exit') {
        app.quit()
      }
    })
  } else {
    process.on('SIGTERM', () => {
      app.quit()
    })
  }
}
