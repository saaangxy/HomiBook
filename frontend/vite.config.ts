import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'node:path'

// 用 import.meta.dirname 而非 __dirname：Vite 计划把 configLoader 默认切到 native，
// native loader 不注入 __dirname 这层 shim（Node 20.11+ 原生支持 import.meta.dirname）
const rootDir = import.meta.dirname

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(rootDir, 'src'),
      '@homibook/core': path.resolve(rootDir, '../packages/core/src/index.ts'),
    },
  },
  build: {
    rollupOptions: {
      input: {
        main: path.resolve(rootDir, 'index.html'),
        // 移动端 WebView 使用的独立 Live2D 渲染页（无应用外壳、透明背景）
        'live2d-pet': path.resolve(rootDir, 'live2d-pet.html'),
      },
    },
  },
  optimizeDeps: {
    // 这三个包只在选中模型时才被动态 import，Vite 届时才开始预构建并会让旧页面
    // 的模块 URL 失效（浏览器报 504 Outdated Optimize Dep）。提前声明可避免。
    include: ['pixi.js', 'pixi-live2d-display/cubism2', 'pixi-live2d-display/cubism4'],
  },
  server: {
    // 监听 0.0.0.0，局域网内其他设备可通过本机 IP 访问（默认只监听 localhost）
    host: true,
    proxy: {
      // 用 127.0.0.1 而不是 localhost：本机 localhost 会优先解析到 IPv6 ::1，
      // 而后端只监听 IPv4 0.0.0.0，手机经 Vite 代理访问时会出现连接失败/一直加载
      '/api': {
        target: 'http://127.0.0.1:3002',
        changeOrigin: true,
        // 语音流式识别走 /api/voice/stream WebSocket，必须开启 ws 代理
        ws: true,
      },
      '/docs': {
        target: 'http://127.0.0.1:3002',
        changeOrigin: true,
      },
    },
  },
})