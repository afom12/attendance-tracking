import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig({
  plugins: [react()],
  // changeOrigin must stay false: the server's same-origin check compares Origin with Host,
  // and Vite's string shorthand would rewrite Host to the API's address.
  server: { proxy: { '/api': { target: process.env.API_URL || 'http://localhost:4000', changeOrigin: false } } },
});
