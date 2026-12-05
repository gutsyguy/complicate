import react, { reactCompilerPreset } from '@vitejs/plugin-react'
import babel from '@rolldown/plugin-babel'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    react(),
    babel({ presets: [reactCompilerPreset()] }),
    tailwindcss(),
  ],
  // A fixed origin: it must match the Worker's ALLOWED_ORIGIN and Firebase's authorized domains,
  // so fail instead of silently moving to another port.
  server: { host: 'localhost', port: 5173, strictPort: true },
})
