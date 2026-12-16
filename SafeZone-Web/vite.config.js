import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { readFileSync } from 'node:fs'

// Single source of truth for the version shown in the UI
const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf-8'))


// https://vitejs.dev/config/
export default defineConfig({
  plugins: [
    react()
  ],
  base: './', // CRITICAL: Enables file:// protocol usage in Electron
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  server: {
    host: true
  }
})
