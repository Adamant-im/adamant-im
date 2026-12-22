import path from 'node:path'

const FORBIDDEN_PROTOCOL_FILES = new Set(['main.js', 'preload.cjs', 'preload.js'])

/**
 * Resolves a custom-protocol request without allowing access outside the renderer bundle.
 * Blocks Electron main/preload scripts and source maps from being served to the renderer.
 * Extensionless paths are Vue Router history routes and must serve the SPA entry point.
 *
 * @param {string} staticRoot
 * @param {unknown} pathName
 * @returns {string | null}
 */
export function resolveProtocolFilePath(staticRoot, pathName) {
  if (typeof pathName !== 'string' || pathName.includes('\0')) {
    return null
  }

  const resolvedRoot = path.resolve(staticRoot)
  const requestedFilePath = path.resolve(resolvedRoot, '.' + pathName)

  if (
    requestedFilePath !== resolvedRoot &&
    !requestedFilePath.startsWith(resolvedRoot + path.sep)
  ) {
    return null
  }

  const relativePath = path.relative(resolvedRoot, requestedFilePath)
  const segments = relativePath ? relativePath.split(path.sep) : []
  const fileName = segments.at(-1)?.toLowerCase() ?? ''

  // Never serve Electron main/preload bundles, hidden dotfiles, or source maps over app://
  if (
    FORBIDDEN_PROTOCOL_FILES.has(fileName) ||
    fileName.endsWith('.map') ||
    segments.some((segment) => segment.startsWith('.'))
  ) {
    return null
  }

  return path.extname(requestedFilePath) ? requestedFilePath : path.join(resolvedRoot, 'index.html')
}
