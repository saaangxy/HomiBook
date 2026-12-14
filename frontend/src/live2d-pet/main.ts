/**
 * 独立的 Live2D 渲染页，供移动端 WebView 使用。
 *
 * 与 Web 端共用部署者的后端接口：
 *   · model：模型入口地址（内置模型或用户上传模型的公开静态路径）
 *   · kind：cubism2 / cubism4
 *   · core：运行库地址，默认取 /api/live2d/core/file/{kind}
 * 页面没有任何 UI，背景透明，只负责把模型画到视口中央。
 */

type CoreKind = 'cubism2' | 'cubism4'

/** 仅类型:运行时的 pixi 仍按需动态 import,不参与首屏体积 */
type PixiApplication = import('pixi.js').Application
type PixiRenderer = import('pixi.js').Renderer

declare global {
  interface Window {
    /** react-native-webview 注入的桥，页面用 postMessage('ready') 通知宿主 */
    ReactNativeWebView?: { postMessage: (data: string) => void }
    /** 宿主控制渲染：App 切后台或桌宠被遮挡时暂停，回到前台恢复 */
    __homipetPause?: () => void
    __homipetResume?: () => void
    /** 播放一次随机动作（移动端长按互动） */
    __homipetMotion?: () => void
  }
}

type Live2DModelInstance = import('pixi-live2d-display/cubism4').Live2DModel

interface PetOptions {
  model: string
  kind: CoreKind
  core: string
  /** 模型缩放百分比（与 Web 端一致） */
  scale: number
  /** 长宽比百分比 */
  aspect: number
  /** 上下 / 左右偏移百分比 */
  offsetX: number
  offsetY: number
}

function readNumber(params: URLSearchParams, key: string, fallback: number, min: number, max: number): number {
  const raw = Number(params.get(key))
  if (!Number.isFinite(raw)) return fallback
  return Math.min(max, Math.max(min, raw))
}

function readOptions(): PetOptions | null {
  const params = new URLSearchParams(window.location.search)
  const model = params.get('model')
  if (!model) return null
  const kind: CoreKind = params.get('kind') === 'cubism4' ? 'cubism4' : 'cubism2'
  return {
    model,
    kind,
    core: params.get('core') || `/api/live2d/core/file/${kind}`,
    scale: readNumber(params, 'scale', 100, 20, 300),
    aspect: readNumber(params, 'aspect', 100, 25, 300),
    offsetX: readNumber(params, 'ox', 0, -120, 120),
    offsetY: readNumber(params, 'oy', 0, -120, 120),
  }
}

function injectScript(src: string): Promise<boolean> {
  return new Promise((resolve) => {
    const script = document.createElement('script')
    script.src = src
    script.async = true
    script.onload = () => resolve(true)
    script.onerror = () => {
      script.remove()
      resolve(false)
    }
    document.head.appendChild(script)
  })
}

/** 模型可用的动作分组（Cubism 2 常把动作放在匿名组 '' 下） */
function listMotionGroups(model: Live2DModelInstance): string[] {
  const definitions = (
    model.internalModel as unknown as { motionManager?: { definitions?: Record<string, unknown> } }
  ).motionManager?.definitions
  return Object.keys(definitions ?? {})
}

/**
 * 让桌宠持续播放动作。
 *
 * pixi-live2d-display 只在「当前动作播完」时自动续播 idle 组，
 * 所以有 idle 组时只需启动第一次；没有 idle 组的模型（部分 Cubism 2）
 * 用定时器轮播一个动作，避免站在那里一动不动。
 */
function loopIdleMotion(model: Live2DModelInstance) {
  const groups = listMotionGroups(model)
  if (groups.length === 0) return

  const idleGroup = groups.includes('idle') ? 'idle' : groups.includes('Idle') ? 'Idle' : null
  if (idleGroup) {
    void model.motion(idleGroup).catch(() => {})
    return
  }

  const group = groups.includes('') ? '' : groups[0]
  const play = () => {
    void model.motion(group).catch(() => {})
  }
  play()
  const timer = window.setInterval(play, 8000)
  window.addEventListener('pagehide', () => window.clearInterval(timer), { once: true })
}

/** 与 Web 端 AiPet.fitModel 同一套算法：等比缩放到视口内并居中 */
function fitModel(model: Live2DModelInstance, options: PetOptions) {
  const width = window.innerWidth
  const height = window.innerHeight
  const baseW = model.internalModel.width || width
  const baseH = model.internalModel.height || height
  const baseScale = Math.min(width / baseW, height / baseH) * 0.9 * (options.scale / 100)
  const scaleX = baseScale * (options.aspect / 100)
  model.anchor.set(0.5, 0.5)
  model.scale.set(scaleX, baseScale)
  model.position.set(
    width / 2 + (width * options.offsetX) / 100,
    height / 2 + (height * options.offsetY) / 100,
  )
}

/**
 * 上报模型「可见区域」给宿主。
 *
 * 模型画布(model.internalModel 的 canvas)四周带一圈透明留白,
 * 宿主若按画布四角贴状态角标/气泡,会离人物很远。这里读一帧画面找不透明像素的范围,
 * 换算成 CSS px(= 移动端 dp)发回去,宿主就能贴着人物摆放。
 */
function reportTightBox(app: PixiApplication) {
  try {
    const renderer = app.renderer as PixiRenderer
    const gl = renderer.gl
    const res = renderer.resolution
    const w = Math.floor(renderer.width)
    const h = Math.floor(renderer.height)
    if (!w || !h) return
    // 先手动渲染一帧,保证读到的是当前画面(自动渲染在 ticker 里,时序不受控)
    renderer.render(app.stage)
    const buf = new Uint8Array(w * h * 4)
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf)

    let minX = w
    let maxX = -1
    let minY = h
    let maxY = -1
    // 每 4 像素采样一次:误差 < 2px,足够贴角标用
    for (let y = 0; y < h; y += 4) {
      for (let x = 0; x < w; x += 4) {
        if (buf[(y * w + x) * 4 + 3]! <= 12) continue
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
    }
    if (maxX < 0) return

    // WebGL 的 y 轴自下而上,转成宿主坐标系(左上原点)
    window.ReactNativeWebView?.postMessage(
      JSON.stringify({
        type: 'fit',
        x: minX / res,
        y: (h - 1 - maxY) / res,
        width: (maxX - minX) / res,
        height: (maxY - minY) / res,
      }),
    )
  } catch {
    /* 读像素失败时宿主退回按画布四角布局 */
  }
}

async function boot() {
  const options = readOptions()
  if (!options) return

  const coreOk = await injectScript(options.core)
  if (!coreOk) return

  const PIXI = await import('pixi.js')
  const lib =
    options.kind === 'cubism2'
      ? await import('pixi-live2d-display/cubism2')
      : await import('pixi-live2d-display/cubism4')
  const Live2DModel = lib.Live2DModel as unknown as typeof import('pixi-live2d-display/cubism4').Live2DModel

  Live2DModel.registerTicker(PIXI.Ticker)

  const app = new PIXI.Application({
    width: window.innerWidth,
    height: window.innerHeight,
    backgroundAlpha: 0,
    antialias: true,
    resolution: Math.min(window.devicePixelRatio || 1, 2),
    autoDensity: true,
    autoStart: false,
  })
  app.ticker.maxFPS = 30
  document.body.appendChild(app.view)

  const model = await Live2DModel.from(options.model, { autoInteract: false, autoUpdate: false })
  fitModel(model, options)
  app.stage.addChild(model)
  app.ticker.add(() => model.update(app.ticker.deltaMS))
  app.ticker.start()

  // 通知移动端「可以显示了」：避免页面尚未渲染时在 WebView 里露出白底/回退页
  window.ReactNativeWebView?.postMessage('ready')

  // 循环播放待机动作（避免部分模型初始全透明，也让移动端桌宠一直是「活的」）
  loopIdleMotion(model)

  // 量一次模型的可见范围上报宿主:等两帧,首帧模型可能还没真正画出来
  requestAnimationFrame(() => requestAnimationFrame(() => reportTightBox(app)))

  // 暂停/恢复渲染：桌宠在移动端是常驻的，App 切到后台或被弹窗遮挡时不能继续空转
  let running = true
  const pause = () => {
    if (!running) return
    running = false
    app.ticker.stop()
  }
  const resume = () => {
    if (running) return
    running = true
    app.ticker.start()
  }
  window.__homipetPause = pause
  window.__homipetResume = resume

  // 可见性兜底：WebView 被系统挂起/隐藏时自动停，不依赖宿主注入
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) pause()
    else resume()
  })

  // 长按互动：随机挑一个动作组播放一次
  window.__homipetMotion = () => {
    const groups = listMotionGroups(model)
    if (groups.length === 0) return
    const group = groups[Math.floor(Math.random() * groups.length)]!
    void model.motion(group).catch(() => {})
  }

  let resizeTimer = 0
  window.addEventListener('resize', () => {
    window.clearTimeout(resizeTimer)
    resizeTimer = window.setTimeout(() => {
      app.renderer.resize(window.innerWidth, window.innerHeight)
      fitModel(model, options)
      requestAnimationFrame(() => reportTightBox(app))
    }, 120)
  })
}

void boot().catch((err) => {
  // WebView 侧无法弹窗，失败时保持透明；移动端会保留静态兜底
  console.warn('[live2d-pet] 加载失败', err)
})
