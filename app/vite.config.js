import { defineConfig } from 'vite';

// Relative paths, so the page also works from a sub-folder of a site.
export default defineConfig(({ mode }) => ({
  base: './',
  define: mode === 'demo' ? { 'import.meta.env.VITE_DEMO': '"1"' } : {},
}));
