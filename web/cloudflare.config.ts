import process from 'node:process'
import { defineConfig, triggers } from 'cf/config'

// The web host (web.example.com) is the deployment's, so the deploy passes
// it in rather than the repository keeping it: the Worker answers every
// path on it. Without it the Worker gets no route.
const hostname = process.env.MIDDEN_WEB_HOSTNAME

// Assets only, no Worker code. cf takes the assets from the directory given
// to `cf deploy` (web/.worker-assets, scripts/prepare-web-assets.ts), not
// from this file.
export default defineConfig({
  worker: {
    name: 'midden-web',
    compatibilityDate: '2026-09-26',
    workersDev: false,
    previewUrls: false,
    assets: {
      htmlHandling: 'auto-trailing-slash',
      // The app's addresses are plain paths: any that is no file gets
      // index.html.
      notFoundHandling: 'single-page-application',
      runWorkerFirst: false,
    },
    triggers: hostname ? [triggers.fetch({ pattern: `${hostname}/*` })] : [],
  },
})
