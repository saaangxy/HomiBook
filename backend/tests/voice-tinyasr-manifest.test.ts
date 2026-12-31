import { describe, expect, it } from 'vitest'
import { TINYASR_MANIFEST, sortTinyAsrPacks, tinyAsrLanguageName } from '../src/services/voice/manifest.js'

describe('TinyASR 模型清单', () => {
  it('包含 38 个语言包与 tinylid / silero_vad 公共文件（不含 tinypar）', () => {
    expect(TINYASR_MANIFEST.packs).toHaveLength(38)
    expect(TINYASR_MANIFEST.sharedFiles.map((f) => f.name).sort()).toEqual([
      'silero_vad.onnx.gz',
      'tinylid.bin.gz',
    ])
    const allNames = [
      ...TINYASR_MANIFEST.packs.map((p) => p.file.name),
      ...TINYASR_MANIFEST.sharedFiles.map((f) => f.name),
    ]
    expect(allNames.some((n) => n.includes('tinypar'))).toBe(false)
  })

  it('语言包 id 唯一、文件名与校验值格式正确、带两个镜像', () => {
    const ids = new Set<string>()
    for (const pack of TINYASR_MANIFEST.packs) {
      expect(ids.has(pack.id)).toBe(false)
      ids.add(pack.id)
      expect(pack.file.name).toBe(`${pack.id}.tzf.gz`)
      expect(pack.file.bytes).toBeGreaterThan(28 * 1024 * 1024)
      expect(pack.file.sha256).toMatch(/^[0-9a-f]{64}$/)
      expect(pack.languages.length).toBeGreaterThan(0)
      expect(pack.file.urls.some((u) => u.includes('modelscope.cn/models/TelegramMessenger/TinyASR'))).toBe(true)
      expect(pack.file.urls.some((u) => u.includes('huggingface.co/TelegramMessenger/TinyASR'))).toBe(true)
      expect(pack.file.urls.some((u) => u.includes('hf-mirror.com/TelegramMessenger/TinyASR'))).toBe(true)
    }
    for (const f of TINYASR_MANIFEST.sharedFiles) {
      expect(f.sha256).toMatch(/^[0-9a-f]{64}$/)
      expect(f.output).not.toContain('.gz')
      expect(f.urls.some((u) => u.includes('modelscope.cn/models/TelegramMessenger/TinyASR'))).toBe(true)
      expect(f.urls.some((u) => u.includes('hf-mirror.com/TelegramMessenger/TinyASR'))).toBe(true)
    }
  })

  it('语言包排序：已下载优先，其次中文、粤语、英文包，其余按清单顺序', () => {
    const packs = TINYASR_MANIFEST.packs.map((p) => ({
      id: p.id,
      languages: p.languages,
      downloaded: p.id === 'fr-de' || p.id === 'am',
    }))
    const sorted = sortTinyAsrPacks(packs)
    // 已下载的两个包在前（组内按清单原顺序：am 在 fr-de 之前）
    expect(sorted.slice(0, 2).map((p) => p.id)).toEqual(['am', 'fr-de'])
    // 未下载中依次是中文、粤语、英文包，再其它
    expect(sorted.slice(2, 6).map((p) => p.id)).toEqual(['zh', 'yue', 'en-es-it-pt', 'en-fa'])
  })

  it('中文包与语言名映射正确', () => {
    const zh = TINYASR_MANIFEST.packs.find((p) => p.id === 'zh')
    expect(zh?.languages).toEqual(['zh'])
    expect(tinyAsrLanguageName('zh')).toBe('中文（简体）')
    expect(tinyAsrLanguageName('en')).toBe('英语')
    expect(tinyAsrLanguageName('unknown-code')).toBe('unknown-code')
    const multi = TINYASR_MANIFEST.packs.find((p) => p.id === 'en-es-it-pt')
    expect(multi?.languages).toEqual(['en', 'es', 'it', 'pt'])
  })
})
