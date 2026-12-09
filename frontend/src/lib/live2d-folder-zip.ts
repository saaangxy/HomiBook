import { zipSync } from 'fflate'

/**
 * Live2D 模型一般是「一个文件夹」，后端只接收 zip。
 * 这里在前端把拖入的文件夹/多个文件打包成 zip，保留相对目录结构。
 */

function isJunk(path: string) {
  return path.startsWith('__MACOSX/') || path.endsWith('/.DS_Store') || path === '.DS_Store'
}

function fileFromEntry(entry: FileSystemFileEntry): Promise<File> {
  return new Promise((resolve, reject) => entry.file(resolve, reject))
}

async function readEntry(
  entry: FileSystemEntry,
  parent: string,
  files: Record<string, Uint8Array>,
) {
  const fullPath = parent ? `${parent}/${entry.name}` : entry.name
  if (entry.isFile) {
    const file = await fileFromEntry(entry as FileSystemFileEntry)
    files[fullPath] = new Uint8Array(await file.arrayBuffer())
    return
  }
  if (!entry.isDirectory) return

  const reader = (entry as FileSystemDirectoryEntry).createReader()
  // readEntries 一次返回一批，需要读到空数组为止
  while (true) {
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => {
      reader.readEntries(resolve, reject)
    })
    if (batch.length === 0) break
    for (const child of batch) await readEntry(child, fullPath, files)
  }
}

function toZipFile(files: Record<string, Uint8Array>, name: string): File | null {
  const cleaned: Record<string, Uint8Array> = {}
  for (const [path, data] of Object.entries(files)) {
    if (!isJunk(path)) cleaned[path] = data
  }
  if (Object.keys(cleaned).length === 0) return null
  // 模型里的贴图本身已压缩，store 模式打包更快
  const zipped = zipSync(cleaned, { level: 0 })
  return new File([zipped], name, { type: 'application/zip' })
}

/**
 * 拖拽上传：支持一次拖入多个文件夹 / zip。
 * 每个顶层文件夹、每个 zip 都会各自成为一个模型；散落文件合并成一个 zip。
 */
export async function dataTransferToZips(dataTransfer: DataTransfer): Promise<File[]> {
  // webkitGetAsEntry 必须在 drop 事件的同步阶段取完，await 之后 items 会失效
  const entries = Array.from(dataTransfer.items)
    .filter((item) => item.kind === 'file')
    .map((item) => {
      const withEntry = item as DataTransferItem & {
        webkitGetAsEntry?: () => FileSystemEntry | null
      }
      return withEntry.webkitGetAsEntry?.() ?? null
    })

  const zips: File[] = []
  const loose: Record<string, Uint8Array> = {}

  for (const entry of entries) {
    if (!entry) continue
    if (entry.isFile) {
      const file = await fileFromEntry(entry as FileSystemFileEntry)
      if (/\.zip$/i.test(file.name)) zips.push(file)
      else loose[file.name] = new Uint8Array(await file.arrayBuffer())
      continue
    }
    if (entry.isDirectory) {
      const files: Record<string, Uint8Array> = {}
      await readEntry(entry, '', files)
      const zip = toZipFile(files, `${entry.name}.zip`)
      if (zip) zips.push(zip)
    }
  }

  if (Object.keys(loose).length > 0) {
    const zip = toZipFile(loose, 'model.zip')
    if (zip) zips.push(zip)
  }
  return zips
}

/** 文件夹选择器：按 webkitRelativePath 保留目录结构 */
export async function fileListToZip(fileList: FileList): Promise<File | null> {
  const files: Record<string, Uint8Array> = {}
  for (const file of Array.from(fileList)) {
    const path = file.webkitRelativePath || file.name
    files[path] = new Uint8Array(await file.arrayBuffer())
  }
  const rootName = fileList[0]?.webkitRelativePath?.split('/')[0]
  return toZipFile(files, `${rootName || 'model'}.zip`)
}
