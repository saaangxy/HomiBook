import path from 'path'

/**
 * 服务器/App 共用的离线语音识别模型清单（与 dsh-go 同款模型文件）。
 * 模型文件按 SHA-256 固定版本：服务端下载并校验后落盘，App 本地模型通过
 * `GET /api/voice/model-manifest` 取同一份清单，保证两端使用完全一致的文件。
 *
 * 两套引擎：
 * - SenseVoiceSmall（sherpa-onnx，Apache-2.0 / MIT）：整段识别，体积约 230MB
 * - TinyASR（libtinyasr，GPL-3.0-or-later）：按语言分包（38 个包，单包 30~38MB），支持流式与整段识别；
 *   另需 tinylid.bin（自动语种识别，约 4MB）与 silero_vad.onnx（VAD）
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

// ─────────────────────────────── TinyASR ───────────────────────────────

const TINYASR_REPO = 'TelegramMessenger/TinyASR'
const TINYASR_URLS = (file: string): string[] => [
  // ModelScope 镜像国内可直连，优先；HF 与 hf-mirror 兜底
  `https://www.modelscope.cn/models/${TINYASR_REPO}/resolve/master/models/${file}`,
  `https://huggingface.co/${TINYASR_REPO}/resolve/main/models/${file}`,
  `https://hf-mirror.com/${TINYASR_REPO}/resolve/main/models/${file}`,
]

/** TinyASR 单个语言包（.tzf.gz 压缩包，下载后解压为 .tzf 供原生库读取） */
export interface TinyAsrPack {
  /** 语言包 id（即 .tzf 文件名前缀，如 zh / en-es-it-pt） */
  id: string
  /** 展示名（如「中文（简体）」） */
  name: string
  /** 该包包含的语言代码（tinyasr_lang / tinylid 使用的代码） */
  languages: string[]
  /** 压缩包文件信息 */
  file: VoiceModelFile
}

/** TinyASR 公共文件（tinylid 语种识别 + Silero VAD），压缩包下载后解压到 output */
export interface TinyAsrSharedFile {
  /** 压缩包文件名（如 tinylid.bin.gz） */
  name: string
  /** 解压后的文件名（如 tinylid.bin） */
  output: string
  bytes: number
  sha256: string
  urls: string[]
}

export interface TinyAsrManifest {
  id: string
  displayName: string
  engine: string
  license: string
  description: string
  packs: TinyAsrPack[]
  sharedFiles: TinyAsrSharedFile[]
  /** 语言代码 → 中文展示名 */
  languageNames: Record<string, string>
}

/** 语言代码 → 中文名（tinylid/tinyasr 使用的代码） */
export const TINYASR_LANGUAGE_NAMES: Record<string, string> = {
  zh: '中文（简体）',
  yue: '粤语',
  ja: '日语',
  ko: '韩语',
  en: '英语',
  ru: '俄语',
  uk: '乌克兰语',
  es: '西班牙语',
  it: '意大利语',
  pt: '葡萄牙语',
  fr: '法语',
  de: '德语',
  ar: '阿拉伯语',
  fa: '波斯语',
  hi: '印地语',
  mr: '马拉地语',
  ur: '乌尔都语',
  bn: '孟加拉语',
  ta: '泰米尔语',
  te: '泰卢固语',
  kn: '卡纳达语',
  ml: '马拉雅拉姆语',
  gu: '古吉拉特语',
  pa: '旁遮普语',
  si: '僧伽罗语',
  or: '奥里亚语',
  as: '阿萨姆语',
  th: '泰语',
  lo: '老挝语',
  vi: '越南语',
  id: '印尼语',
  ms: '马来语',
  tr: '土耳其语',
  az: '阿塞拜疆语',
  pl: '波兰语',
  cs: '捷克语',
  sk: '斯洛伐克语',
  nl: '荷兰语',
  sv: '瑞典语',
  no: '挪威语',
  da: '丹麦语',
  is: '冰岛语',
  af: '南非荷兰语',
  hu: '匈牙利语',
  fi: '芬兰语',
  et: '爱沙尼亚语',
  lt: '立陶宛语',
  lv: '拉脱维亚语',
  ro: '罗马尼亚语',
  sq: '阿尔巴尼亚语',
  bg: '保加利亚语',
  sr: '塞尔维亚语',
  hr: '克罗地亚语',
  bs: '波斯尼亚语',
  sl: '斯洛文尼亚语',
  mk: '马其顿语',
  el: '希腊语',
  he: '希伯来语',
  am: '阿姆哈拉语',
  be: '白俄罗斯语',
  ka: '格鲁吉亚语',
  hy: '亚美尼亚语',
  kk: '哈萨克语',
  ky: '吉尔吉斯语',
  ku: '库尔德语',
  mn: '蒙古语',
  my: '缅甸语',
  tg: '塔吉克语',
  tk: '土库曼语',
  tt: '鞑靼语',
  ba: '巴什基尔语',
  uz: '乌兹别克语',
  km: '高棉语',
}

export function tinyAsrLanguageName(code: string): string {
  return TINYASR_LANGUAGE_NAMES[code] || code
}

/** [packId, bytes, sha256]：HF TelegramMessenger/TinyASR 的 models/*.tzf.gz 清单 */
const TINYASR_PACK_TABLE: Array<[string, number, string]> = [
  ['am', 36730123, '51a75b6df8bdc1b1d220015c5a9849499dfe63b8e1c59b7e9d4fa5777f6bb827'],
  ['ar', 31288180, 'ab77dcb6a17fd2b4b0d0ecf1534f6b1147ab28dbabcd6e5a4c4340bdd5eeb4e3'],
  ['be', 36771925, '550c75a2e67f7d9a8f9a294a30d174ea3d4e6823035ce7905581f034c406f744'],
  ['bg-sr-hr-bs-sl-mk', 36792910, '5a0818f88129b4ca15a6e5684901329a056661d9b8b8025d69ac8bb242d9d189'],
  ['bn', 35834382, 'acf676cdf33b97072f83224a5af7af105f1a4d86d7e448b6a4afc5d387cba791'],
  ['el', 35845004, 'd3f8672c1908d2bcc34c92ee33b32ea89deea0c0e94559b923d5b4a7f3cc2361'],
  ['en-es-it-pt', 32201841, '7f2dcfcf16abd076769291aff538afa48ae08697c1ec69b90c7b9896f28b2e20'],
  ['en-fa', 30111631, '026ec5da9f9eede7619f2c18e1fe2766a389dd6368f998572d2edc7cb9e36411'],
  ['en-km', 30127841, '3c967ecf85208ef859f8610084df306b844f01a82f072aeda1413f960774d590'],
  ['en-ru-uk', 33400935, '5215d4e6c90b9c119f1267862d83833ba5b6ea9c28c5df4ebefe4265e26f2f53'],
  ['fa', 35815690, '88dce8f9af55e337f325834222808017fe5764a35e5a8ac52375b4779808e71f'],
  ['fr-de', 32274593, 'bad824503ae2250abab9004e36e863746e540209e01200a2294314e185a6b226'],
  ['gu-bn-pa-si-or-as', 38290793, '5199fb8981ed019731d7baa1b078043607814b9c10ee76f0ef741a4583d9c83d'],
  ['he', 37799563, 'dcda824d137c690816796803af6dfccaab82beb3a1d9387e446803b12aa2d365'],
  ['hi-mr-ur', 31845582, 'e3e961db0dfb0fc7508b70015280a1e7aae97d5a458840ca08b7d475e59a94ed'],
  ['hu-fi-et', 37774766, '1a9748a89206e1dd0d34111d36e9c26e6ce81118da9258287601adcaaebca353'],
  ['id-ms', 31307736, '5f4dc3a9a59b4ffbac3dfcef3cbd487c1859cb3967f38c1400e7a85230ae7eac'],
  ['ja', 38764152, 'a45ae9ceefd835f445129186d305162ee40a2c7603b2c8bd762e4a51cbb303d7'],
  ['ka-hy', 36813389, '28977ea8f4dae34968e1bc8f717dc8c34773fdbad97e5991c4fa369e22e5d73b'],
  ['kk-ky', 37766858, '9af0bc3bb49824d7c5e02a9f81118b19d5d8984af75479a8ab18e8e0ccc7bd12'],
  ['ko', 37771646, '90628502ceb88b0d06f7d47a0d01f2a2c5be7ff5df940050c8a58837396a24f0'],
  ['ku', 36787158, '142e1985f19571e75761fecd7d40d27d67f6c21090e4245cdebbb28205b08ae8'],
  ['lt-lv', 36807639, '908d833e27a77289c20ff114b9567e45836d33eb7b79af037df649906b7d6991'],
  ['mn', 36715471, '4ad0c074a4996f2e7de27a96504b5967fb53dc218b1c701c7c7b34d87f50f295'],
  ['my', 35838550, 'd0deec7b8c745e5f66424c3b98e745d300b0c5f881372a040216dfcbdffda7ce'],
  ['nl-sv-no-da-is-af', 38278216, 'f3953e13b986071c11fc333ae6d9ca973fc0a67e9364fb5203e4ac7082e8d234'],
  ['pl-cs-sk', 31813763, '66ecf9a7b787e9dc77e8b1eb56357e38f309101ea8c531825b34961f8da891fd'],
  ['ro-sq', 36809390, '3ded1e7a2330cf38ebabbf1521d90f91ab6f3c32fbf01be009910fc190546d91'],
  ['ta-te-kn-ml', 38749394, '650a602c38c3472f0edc7aed79419fa059dc1b8887dc2e49e2333503add04853'],
  ['tg', 36742394, '362f72d70df36b7c7dfeb78b440165d2c3035468dcb39eed0997aa371ebe2f69'],
  ['th-lo', 36804870, '0293cfe94a3a344c308365e348570427d6436f7bcc737da961d69eedc4c2b7d8'],
  ['tk', 36778359, '17c8a03f92f6a80f3d20536fea81b685b8fe801f7b2226c767cf0f27fb27c967'],
  ['tr-az', 31313496, '8c24de3262e4615cb0734a32be7ebf9e48eaddf60d9a9bfd4f95d16bb0691a78'],
  ['tt-ba', 37754681, '3417ec872ce7cd9fff0935534a01d788d05b66d5c3e1b6c84f2b46d020442052'],
  ['uz', 34192838, '28593eb4d94907077162a508c3953913e25ee1ae7e1c49888812e86e4a955546'],
  ['vi', 36794068, '57435cb0ccc03aabd571b15fe550dcb5474f7abc75d4e7f541aaa7d5cf6d25fe'],
  ['yue', 39728127, '8e7cce5aed5c546930259bb7f0eb5073b72194c2a403775b5b30e00c32fec29e'],
  ['zh', 37248428, '533cd1ccf30fc6f4e0308dfa81f80f0323bacc51a927c1850a24e7a8e176bb59'],
]

export const TINYASR_MANIFEST: TinyAsrManifest = {
  id: 'tinyasr',
  displayName: 'TinyASR',
  engine: 'tinyasr',
  license: 'GPL-3.0-or-later（模型与 libtinyasr）',
  description: 'INT4 量化多语种离线语音识别（75 种语言 / 38 个语言包），支持实时流式识别；每个语言包约 30~38MB',
  packs: TINYASR_PACK_TABLE.map(([id, bytes, sha256]) => {
    const languages = id.split('-')
    const name = languages.map(tinyAsrLanguageName).join(' / ')
    return {
      id,
      name,
      languages,
      file: {
        name: `${id}.tzf.gz`,
        bytes,
        sha256,
        urls: TINYASR_URLS(`${id}.tzf.gz`),
      },
    }
  }),
  sharedFiles: [
    {
      name: 'tinylid.bin.gz',
      output: 'tinylid.bin',
      bytes: 3877996,
      sha256: '40237963d6012b31ac8a62a3efe887f0a1a1a07ed6dd99bf0b3e48b739029876',
      urls: TINYASR_URLS('tinylid.bin.gz'),
    },
    {
      name: 'silero_vad.onnx.gz',
      output: 'silero_vad.onnx',
      bytes: 1936861,
      sha256: '4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13',
      urls: TINYASR_URLS('silero_vad.onnx.gz'),
    },
  ],
  languageNames: TINYASR_LANGUAGE_NAMES,
}

/** 语言包展示排序优先级：中文 → 粤语 → 英文包 → 其它 */
export function tinyAsrPackPriority(pack: { id: string; languages: string[] }): number {
  if (pack.id === 'zh') return 0
  if (pack.id === 'yue') return 1
  if (pack.languages.includes('en')) return 2
  return 3
}

/**
 * 语言包列表排序：已下载优先，其次按中文、粤语、英文包、其它，最后保持清单原顺序。
 * 服务端状态接口与 App 本地列表共用同一规则。
 */
export function sortTinyAsrPacks<T extends { id: string; languages: string[]; downloaded?: boolean }>(packs: T[]): T[] {
  const manifestIndex = new Map(TINYASR_MANIFEST.packs.map((p, i) => [p.id, i]))
  return [...packs].sort((a, b) => {
    const da = a.downloaded ? 0 : 1
    const db = b.downloaded ? 0 : 1
    if (da !== db) return da - db
    const pa = tinyAsrPackPriority(a)
    const pb = tinyAsrPackPriority(b)
    if (pa !== pb) return pa - pb
    return (manifestIndex.get(a.id) ?? 999) - (manifestIndex.get(b.id) ?? 999)
  })
}

/** TinyASR 模型目录：默认 `backend/uploads/voice/tinyasr`（可被 TINYASR_MODEL_DIR 覆盖） */
export function getTinyAsrModelDir(): string {
  return process.env.TINYASR_MODEL_DIR || path.join(process.cwd(), 'uploads', 'voice', 'tinyasr')
}

export function getTinyAsrModelFile(name: string): string {
  return path.join(getTinyAsrModelDir(), name)
}

/** 语音模型根目录（active.json 等跨引擎状态放这里） */
export function getVoiceRootDir(): string {
  return process.env.VOICE_ROOT_DIR || path.join(process.cwd(), 'uploads', 'voice')
}
