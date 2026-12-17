import { resolve } from 'node:path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/main/index.ts') },
        // dsh 相关包一律不打包：运行时按绝对路径动态 import 官方协议包，
        // 揉进 bundle 会破坏它的模块解析。
        external: [/^@deepseek-ai\//]
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: { input: { index: resolve(__dirname, 'src/preload/index.ts') } }
    }
  },
  renderer: {
    root: 'src/renderer',
    resolve: {
      alias: { '@': resolve(__dirname, 'src/renderer/src') }
    },
    plugins: [react()],
    build: {
      chunkSizeWarningLimit: 4000,
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/renderer/index.html'),
          header: resolve(__dirname, 'src/renderer/header.html'),
          pet: resolve(__dirname, 'src/renderer/pet.html'),
          input: resolve(__dirname, 'src/renderer/input.html'),
          shot: resolve(__dirname, 'src/renderer/shot.html'),
          sticker: resolve(__dirname, 'src/renderer/sticker.html')
        }
      }
    }
  }
})
