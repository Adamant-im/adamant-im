import { mergeConfig, defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'
import basicSsl from '@vitejs/plugin-basic-ssl'

import viteBaseConfig from './vite-base.config.ts'
import { createManifest } from './vite-config/manifest.ts'
import { networkConfigPlugin } from './vite-config/plugins/networkConfigPlugin.ts'

const useHttps = process.env.HTTPS === 'true'

export default defineConfig(({ mode }) =>
  mergeConfig(
    viteBaseConfig,
    defineConfig({
      plugins: [
        networkConfigPlugin('pwa'),
        VitePWA({
          registerType: 'autoUpdate',
          srcDir: 'src',
          filename: 'service-worker.js',
          devOptions: {
            enabled: false
          },
          manifest: createManifest(mode),
          manifestFilename: 'manifest.json',
          workbox: {
            globPatterns: ['**/*.{js,css,html,ico,png,svg,wasm}'],
            maximumFileSizeToCacheInBytes: 5000000, // 5 MiB
            navigateFallbackDenylist: [/^\/api\//]
          }
        }),
        ...(useHttps ? [basicSsl()] : [])
      ]
    })
  )
)
