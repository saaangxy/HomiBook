import path from 'path'

/**
 * 服务器/App 共用的离线语音识别模型清单（与 dsh-go 同款模型文件）。
 * 模型文件按 SHA-256 固定版本：服务端下载并校验后落盘，App 本地模型通过
 * `GET /api/voice/model-manifest` 取同一份清单，保证两端使用完全一致的文件。
 */
export interface VoiceModelFile {
  /** 最终文件名（同时作为下载中的 .part 前缀） */
  name: string
  bytes: number
  sha256: string
  /** 依次尝试的镜像地址（ModelScope 优先，国内可直连；HF 兜底） */
  urls: string[]
}

export interface VoiceModelManifest {
  id: string
  displayName: string
  engine: string
  license: string
  description: string
  files: VoiceModelFile[]
  /** 所有文件字节数之和 */
  totalBytes: number
}

const SENSE_VOICE_REPO = 'csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17'
const MODEL_SCOPE_SENSE_VOICE =
  'https://www.modelscope.cn/models/pengzhendong/sherpa-onnx-sense-voice-zh-en-ja-ko-yue/resolve/73eca47697f980daa3d16112404174b6b950b514'

export const SENSE_VOICE_MANIFEST: VoiceModelManifest = {
  id: 'sensevoice-small-int8',
  displayName: 'SenseVoiceSmall INT8',
  engine: 'sherpa-onnx',
  license: 'Apache-2.0 / MIT（模型与 Silero VAD）',
  description: '中英日韩粤多语种离线语音识别（含标点与逆文本标准化）+ Silero VAD 静音切分',
  files: [
    {
      name: 'model.int8.onnx',
      bytes: 239233841,
      sha256: 'c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51',
      urls: [
        `${MODEL_SCOPE_SENSE_VOICE}/model.int8.onnx`,
        `https://huggingface.co/${SENSE_VOICE_REPO}/resolve/main/model.int8.onnx`,
        `https://hf-mirror.com/${SENSE_VOICE_REPO}/resolve/main/model.int8.onnx`,
      ],
    },
    {
      name: 'tokens.txt',
      bytes: 315894,
      sha256: 'f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc',
      urls: [
        `${MODEL_SCOPE_SENSE_VOICE}/tokens.txt`,
        `https://huggingface.co/${SENSE_VOICE_REPO}/resolve/main/tokens.txt`,
        `https://hf-mirror.com/${SENSE_VOICE_REPO}/resolve/main/tokens.txt`,
      ],
    },
    {
      name: 'silero_vad.onnx',
      bytes: 1807522,
      sha256: 'a35ebf52fd3ce5f1469b2a36158dba761bc47b973ea3382b3186ca15b1f5af28',
      urls: [
        'https://www.modelscope.cn/models/pengzhendong/silero-vad/resolve/370539c71ec0ac703627938064cf31c1852186d7/v4/silero_vad.onnx',
      ],
    },
  ],
  totalBytes: 239233841 + 315894 + 1807522,
}

/** 服务端模型目录：默认 `backend/uploads/voice/sensevoice`（可被 VOICE_MODEL_DIR 覆盖，便于测试） */
export function getVoiceModelDir(): string {
  return process.env.VOICE_MODEL_DIR || path.join(process.cwd(), 'uploads', 'voice', 'sensevoice')
}

export function getVoiceModelFile(name: string): string {
  return path.join(getVoiceModelDir(), name)
}
