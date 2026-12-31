import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

/**
 * TinyASR 原生扩展（Rust libtinyasr + Node N-API addon）的加载与类型声明。
 * 原生扩展由 backend/native/tinyasr-node 编译产出；未编译/未部署时懒加载抛 500 明确提示，
 * 不影响其余语音链路（SenseVoice / 云供应商）。
 */

/** 原生层返回的事件 JSON：commit / replace / partial / eou */
export interface NativeAsrModels {
  langCount(): number
  lang(index: number): string
  /** 创建流式会话（单语言；返回的 session 由调用方 free） */
  sessionNew(lang: string): NativeAsrSession
  /** 整段文件识别（full-context 二遍解码），返回完整文本 */
  transcribeFile(lang: string, samples: Float32Array, beam: number): string
  free(): void
}

export interface NativeAsrSession {
  /** 喂入 16kHz 单声道 float 音频，返回 JSON 事件数组字符串 */
  push(samples: Float32Array): string
  /** 结束会话，返回剩余事件 JSON 字符串 */
  finish(): string
  free(): void
}

export interface NativeTinylid {
  setVad(vadPath: string): boolean
  /** candidates 为逗号分隔语言代码；返回 { lang, p }，无语音时 lang 为空 */
  detect(samples: Float32Array, candidates: string): { lang: string; p: number }
  free(): void
}

export interface TinyAsrNativeBinding {
  loadModels(asrPath: string, vadPath: string, threads: number): NativeAsrModels
  loadTinylid(modelPath: string): NativeTinylid
}

function candidatePaths(): string[] {
  const roots = [process.cwd(), path.join(process.cwd(), 'backend')]
  const out: string[] = []
  for (const root of roots) {
    out.push(path.join(root, 'native', 'tinyasr-node', 'index.cjs'))
    out.push(path.join(root, 'dist', '..', 'native', 'tinyasr-node', 'index.cjs'))
  }
  return [...new Set(out)]
}

let cached: TinyAsrNativeBinding | null | undefined
let lastError: string | null = null

function tryLoad(): TinyAsrNativeBinding | null {
  if (cached !== undefined) return cached
  cached = null
  const require = createRequire(import.meta.url)
  for (const file of candidatePaths()) {
    if (!fs.existsSync(file)) continue
    try {
      const mod = require(file)
      const binding = (mod?.default ?? mod) as TinyAsrNativeBinding
      if (typeof binding?.loadModels === 'function' && typeof binding?.loadTinylid === 'function') {
        cached = binding
        lastError = null
        return cached
      }
      lastError = '原生扩展导出接口不完整'
    } catch (err: any) {
      lastError = err?.message || String(err)
    }
  }
  if (!lastError) lastError = '未找到 native/tinyasr-node 原生扩展'
  return null
}

/** 原生扩展是否可用（不抛错，供状态接口展示） */
export function isTinyAsrNativeAvailable(): boolean {
  return tryLoad() != null
}

export function getTinyAsrNativeError(): string | null {
  tryLoad()
  return lastError
}

/** 取原生扩展；不可用时抛出带 500 状态码的错误 */
export function requireTinyAsrNative(): TinyAsrNativeBinding {
  const binding = tryLoad()
  if (!binding) {
    const detail = lastError ? `：${lastError}` : ''
    throw Object.assign(
      new Error(`服务器 TinyASR 原生组件不可用${detail}（需使用包含 Rust 原生扩展的部署版本）`),
      { statusCode: 500 },
    )
  }
  return binding
}
