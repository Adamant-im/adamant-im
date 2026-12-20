import { mergeConfig, defineConfig } from 'vite'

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
      // Assets are bundled inside the APK/AAB; omit the Service Worker so WebView always
      // serves the current packaged bundle rather than a stale cached worker.
      networkConfigPlugin('android'),
      excludeScreenshotsPlugin()
    ]
  })
)
