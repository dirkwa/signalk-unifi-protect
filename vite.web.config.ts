import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import checker from 'vite-plugin-checker'

const here = fileURLToPath(new URL('.', import.meta.url))

export default defineConfig({
  root: 'web',
  // Relative asset URLs: the plugin serves the page under its own prefix.
  base: './',
  publicDir: false,
  build: {
    outDir: '../public',
    emptyOutDir: true,
    rolldownOptions: {
      input: { cameras: `${here}web/cameras.html` }
    }
  },
  // Vite only transpiles; the checker fails the build on any type error.
  plugins: [checker({ typescript: { root: `${here}web`, tsconfigPath: 'tsconfig.json' } })]
})
