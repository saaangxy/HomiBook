import { useEffect, useRef, useState } from 'react';
import { AppState, Image, StyleSheet, View } from 'react-native';
import { WebView } from 'react-native-webview';
import type { Live2DPetState } from '@/hooks/useLive2DAvatar';

/** WebView 页面就绪超时：超时后回退静态预览，避免桌宠一直透明 */
const READY_TIMEOUT_MS = 8000;

/** 模型可见区域（去掉画布透明留白，单位 dp），由渲染页面上报 */
export interface PetFitBox {
  /** 相对画布左上角的位置；PetX 精灵图铺满画布时可省略 */
  x?: number;
  y?: number;
  width: number;
  height: number;
}

/**
 * 移动端 Live2D 形象。
 *
 * 采用 WebView 复用 Web 端的渲染器（/live2d-pet.html）：
 *   · 不在 App 内打包 Cubism Core，运行库由部署者服务器提供；
 *   · 缺少运行库、页面加载失败或迟迟不就绪时，内置模型回退到静态预览图；
 *   · 纯展示，不拦截触摸（pointerEvents=none），不影响聊天操作。
 */
export function Live2DPet({
  state,
  size,
  paused,
  motionTick,
  onFit,
}: {
  state: Live2DPetState;
  size?: number;
  /** 宿主侧不再可见时暂停渲染(停掉网页里的 ticker),避免后台空转 */
  paused?: boolean;
  /** 值变化时播放一次随机动作(长按互动) */
  motionTick?: number;
  /** 页面量出的人物可见范围(用于把角标/气泡贴到人物身上) */
  onFit?: (box: PetFitBox) => void;
}) {
  /** 展示尺寸：默认用配置里的尺寸，调用方可按场景（欢迎区大图 / 聊天角标）覆盖 */
  const px = size ?? state.size;
  /** 记录加载失败的 WebView 地址：换模型 / 重新挂载后自动重试 */
  const [failedUrl, setFailedUrl] = useState('');
  /** 页面主动 postMessage('ready') 后地址：未就绪前先隐藏，避免露出白底或回退页 */
  const [readyUrl, setReadyUrl] = useState('');
  const webRef = useRef<WebView>(null);

  const webUrl = state.webUrl;
  const webReady = !!webUrl && readyUrl === webUrl;
  const showWebView = !!webUrl && webUrl !== failedUrl;

  /** App 切到后台时同样算暂停:桌面宠物常驻,不能一直占 CPU */
  const [appActive, setAppActive] = useState(() => AppState.currentState === 'active');
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => setAppActive(s === 'active'));
    return () => sub.remove();
  }, []);

  /** 暂停 / 恢复网页内渲染(页面未就绪时无需注入,就绪后会按最新状态再同步一次) */
  const shouldPause = !!paused || !appActive;
  useEffect(() => {
    if (!webReady) return;
    webRef.current?.injectJavaScript(
      shouldPause
        ? 'window.__homipetPause&&window.__homipetPause();true;'
        : 'window.__homipetResume&&window.__homipetResume();true;',
    );
  }, [shouldPause, webReady]);

  /** 长按互动:让网页随机播一个动作(初值为 0 时不触发) */
  useEffect(() => {
    if (!webReady || !motionTick) return;
    webRef.current?.injectJavaScript('window.__homipetMotion&&window.__homipetMotion();true;');
  }, [motionTick, webReady]);

  /**
   * 旧服务器没有 /live2d-pet.html 时会返回 SPA 首页（HTTP 200，不报错），
   * Core / 模型加载失败也不会发 ready，WebView 会一直透明。
   * 超时后按加载失败处理，转为静态预览。
   */
  useEffect(() => {
    if (!webUrl || webUrl === failedUrl || readyUrl === webUrl) return;
    const timer = setTimeout(() => setFailedUrl(webUrl), READY_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [webUrl, failedUrl, readyUrl]);

  if (!state.active) return null;

  // 静态图也带上缓存标识：切换模型 / 刷新配置后拿到的是新地址，绕开 RN 图片缓存
  const staticUri = state.staticUrl
    ? `${state.staticUrl}${state.staticUrl.includes('?') ? '&' : '?'}v=${encodeURIComponent(state.cacheKey)}`
    : null;
  // 静态预览垫底：WebView 就绪前先看到静态形象，不用干等空白
  const showStatic = !!staticUri && !webReady;
  if (!showWebView && !showStatic) return null;

  return (
    <View style={{ width: px, height: px }} pointerEvents="none">
      {showStatic && (
        <Image
          key={staticUri!}
          source={{ uri: staticUri! }}
          style={StyleSheet.absoluteFill}
          resizeMode="contain"
        />
      )}
      {showWebView && (
        <WebView
          ref={webRef}
          // key 绑定地址：换模型时重建 WebView，避免沿用上一个模型的页面/画面
          key={webUrl!}
          source={{ uri: webUrl! }}
          cacheEnabled={false}
          style={[styles.webview, { opacity: webReady ? 1 : 0 }]}
          containerStyle={styles.webview}
          scrollEnabled={false}
          overScrollMode="never"
          originWhitelist={['*']}
          javaScriptEnabled
          allowsInlineMediaPlayback
          setSupportMultipleWindows={false}
          // Android 透明背景需要硬件层；iOS 用 opaque=false（类型里没声明，按原生 prop 透传）
          androidLayerType="hardware"
          {...({ opaque: false } as Record<string, unknown>)}
          onMessage={(event) => {
            const raw = event.nativeEvent.data;
            if (raw === 'ready') {
              setReadyUrl(webUrl!);
              return;
            }
            // 页面上报的人物可见范围:{ type:'fit', x, y, width, height }
            try {
              const msg = JSON.parse(raw) as { type?: string } & Partial<PetFitBox>;
              if (
                msg.type === 'fit' &&
                typeof msg.x === 'number' &&
                typeof msg.y === 'number' &&
                typeof msg.width === 'number' &&
                typeof msg.height === 'number'
              ) {
                onFit?.({ x: msg.x, y: msg.y, width: msg.width, height: msg.height });
              }
            } catch {
              /* 非 JSON 消息忽略 */
            }
          }}
          onError={() => setFailedUrl(webUrl!)}
          onHttpError={() => setFailedUrl(webUrl!)}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  webview: {
    flex: 1,
    backgroundColor: 'transparent',
  },
});
