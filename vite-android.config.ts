import { mergeConfig, defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

import viteBaseConfig from './vite-base.config.ts'
import { excludeScreenshotsPlugin } from './vite-config/plugins/excludeScreenshotsPlugin.ts'
import { networkConfigPlugin } from './vite-config/plugins/networkConfigPlugin.ts'

export default mergeConfig(
  viteBaseConfig,
  defineConfig({
    build: {
      outDir: './dist-android'
    },
    plugins: [
      // Ship a self-destroying worker under the legacy filename so existing Android upgrades
      // unregister the previously installed precaching Service Worker instead of staying stuck
      // on an older cached bundle.
      VitePWA({
        selfDestroying: true,
        filename: 'service-worker.js',
        manifest: false
      }),
      networkConfigPlugin('android'),
      excludeScreenshotsPlugin()
    ]
  })
)
