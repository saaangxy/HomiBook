/**
 * 云供应商 ASR：OpenAI 兼容 `/audio/transcriptions`（OpenAI Whisper、SiliconFlow
 * SenseVoice、Groq、自建 whisper/faster-whisper 服务等）。
 * 由后端代理转发，用户的 API Key 只存在服务端数据库，不回传客户端。
 */

export interface CloudAsrEndpoint {
  baseURL: string
  apiKey: string
  model: string
}

function fail(message: string, statusCode = 502): Error {
  return Object.assign(new Error(message), { statusCode })
}

function normalizeBase(base: string): string {
  const trimmed = base.trim().replace(/\/+$/, '')
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    throw fail('云语音识别地址不是有效的 URL', 400)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw fail('云语音识别地址仅支持 http/https', 400)
  }
  return trimmed
}

/** 上传 16kHz 单声道 WAV 到 OpenAI 兼容转写接口，返回识别文本 */
export async function transcribeWithCloud(config: CloudAsrEndpoint, wav: Buffer): Promise<string> {
  if (!config.baseURL?.trim() || !config.model?.trim()) {
    throw fail('云语音识别配置不完整（需要填写地址与模型名）', 400)
  }
  const base = normalizeBase(config.baseURL)
  // 兼容用户填根地址（如 https://api.openai.com）或已含 /v1 的地址
  const endpoint = `${base}/audio/transcriptions`

  const form = new FormData()
  form.append('model', config.model.trim())
  form.append('response_format', 'json')
  form.append(
    'file',
    new Blob([new Uint8Array(wav)], { type: 'audio/wav' }),
    'speech.wav',
  )

  const headers: Record<string, string> = {}
  if (config.apiKey?.trim()) headers.Authorization = `Bearer ${config.apiKey.trim()}`

  let response: Response
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: form,
      signal: AbortSignal.timeout(90_000),
    })
  } catch (err: any) {
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
      throw fail('云语音识别超时，请稍后重试', 504)
    }
    throw fail(`无法连接云语音识别服务：${String(err?.message || err).split('\n')[0]}`, 502)
  }

  const rawText = await response.text().catch(() => '')
  const note = rawText.slice(0, 200).replace(/\s+/g, ' ').trim()
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      throw fail('云语音识别鉴权失败（API Key 无效或无权限）', 502)
    }
    if (response.status === 402) throw fail('云语音识别账户余额不足', 502)
    if (response.status === 413) throw fail('录音文件过大，云语音识别拒绝处理', 413)
    if (response.status === 429) throw fail('云语音识别请求过于频繁，请稍后重试', 429)
    if (response.status >= 500) throw fail('云语音识别服务暂时不可用，请稍后重试', 502)
    throw fail(`云语音识别失败（HTTP ${response.status}）${note ? `：${note}` : ''}`, 502)
  }

  try {
    const json = JSON.parse(rawText)
    if (json && typeof json.text === 'string') return json.text.trim()
  } catch {
    // 有些服务返回 text/plain
    return rawText.trim()
  }
  throw fail('云语音识别返回格式异常（缺少 text 字段）', 502)
}
