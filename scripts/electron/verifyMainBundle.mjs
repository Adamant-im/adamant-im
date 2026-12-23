import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const mainBundlePath = path.join(projectRoot, 'dist-electron', 'main.js')
const mainBundle = await readFile(mainBundlePath, 'utf8')
const forbiddenProductionTokens = [
  'electron-devtools-installer',
  'VITE_DEV_SERVER_URL',
  'openDevTools'
]

for (const token of forbiddenProductionTokens) {
  if (mainBundle.includes(token)) {
    throw new Error(`Production Electron main bundle references dev-only token: ${token}`)
  }
}
