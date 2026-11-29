import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { CapacitorConfig } from '@capacitor/cli'

const config: CapacitorConfig = {
  appId: 'sa.sb.warsha',
  appName: 'Warsha',
  webDir: 'dist-native',
  backgroundColor: '#09090B',
  server: { androidScheme: 'https', hostname: 'warsha.localhost' },
  android: { resolveServiceWorkerRequests: false },
  ios: { contentInset: 'never', allowsLinkPreview: false },
  plugins: {
    CapacitorUpdater: {
      autoUpdate: false, directUpdate: false, updateUrl: '', statsUrl: '', channelUrl: '',
      allowSetDefaultChannel: false, allowModifyUrl: false, persistModifyUrl: false,
      allowModifyAppId: false, allowPreview: false, shakeMenu: false, periodCheckDelay: 0,
      appReadyTimeout: 60000, resetWhenUpdate: true, autoDeleteFailed: true,
      autoDeletePrevious: true, autoSplashscreen: false,
      publicKey: readFileSync(resolve(__dirname, 'mobile/update-public.pem'), 'utf8'),
    },
    SystemBars: { style: 'DARK', initialViewportFitValueHint: 'cover' },
  },
}

export default config
