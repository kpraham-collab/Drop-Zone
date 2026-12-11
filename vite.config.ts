import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      workbox: {
        globPatterns: ['**/*.{js,css,html,ico,png,svg}'],
      },
      manifest: {
        name: 'DROPZONE',
        short_name: 'DROPZONE',
        description: 'Move anything. Anywhere. Direct peer-to-peer file sharing.',
        theme_color: '#09090b',
        background_color: '#09090b',
        display: 'standalone',
      },
    }),
  ],
})
