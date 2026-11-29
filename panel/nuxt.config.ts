// craftdeck panel – Nuxt 4 app (Vue UI + Nitro server API)
export default defineNuxtConfig({
  compatibilityDate: '2026-11-01',
  modules: ['@nuxt/ui'],
  css: ['~/assets/css/main.css'],
  ssr: false, // single-page admin app; the Nitro server only serves the API + static files
  devtools: { enabled: false },
  telemetry: false,
  app: {
    head: {
      title: 'craftdeck',
      meta: [
        { name: 'viewport', content: 'width=device-width, initial-scale=1, viewport-fit=cover' },
        { name: 'theme-color', content: '#0b0f14' },
        { name: 'robots', content: 'noindex, nofollow' }
      ],
      link: [{ rel: 'icon', type: 'image/svg+xml', href: '/favicon.svg' }]
    }
  },
  icon: {
    serverBundle: { collections: ['lucide'] },
    clientBundle: { scan: true },
    provider: 'none'
  },
  colorMode: { preference: 'dark' },
  nitro: {
    // bin/server.mjs mounts the handler on several bind addresses (LAN, Tailscale, loopback)
    preset: 'node-listener',
    serveStatic: true,
    esbuild: { options: { target: 'es2022' } }
  },
  typescript: { strict: true }
})
