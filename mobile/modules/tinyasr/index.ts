import { requireOptionalNativeModule } from 'expo-modules-core';

// tinyasr:Android 本地 TinyASR 识别原生模块（见 android/src/main/java/expo/modules/tinyasr）。
// 原生 .so 由 rust/ 下的 JNI crate 交叉编译产出（libtinyasr_jni.so）；未编译进安装包时
// requireOptionalNativeModule 返回 null 或 isSupported() 返回 false，由 services/tinyasr-local.ts 统一降级。
// iOS 首期不提供本地 TinyASR（接口预留，返回不可用，回退 SenseVoice / 服务器 / 云供应商）。

export interface TinyAsrDetectResult {
  lang: string;
  p: number;
}

export interface TinyAsrNativeModule {
  /** 原生库是否加载成功（Android 且已编译 libtinyasr_jni.so） */
  isSupported(): boolean;
  /** 加载语言包（.tzf + silero_vad.onnx）；会替换当前已加载的模型 */
  loadPack(asrPath: string, vadPath: string, threads: number): Promise<boolean>;
  /** 卸载当前语言包（释放内存） */
  unloadPack(): Promise<boolean>;
  /** 加载 tinylid 语种识别模型（tinylid.bin），并绑定 Silero VAD */
  loadLid(modelPath: string, vadPath: string): Promise<boolean>;
  /** 在已加载语言包范围内检测语种；无语音返回 null */
  detectLang(pcmBase64: string, candidates: string): Promise<TinyAsrDetectResult | null>;
  /** 整段识别（full-context 二遍解码），返回完整文本 */
  transcribeFile(lang: string, pcmBase64: string, beam: number): Promise<string>;
  /** 创建流式会话（需先 loadPack），返回 sessionId */
  startStream(lang: string): Promise<string>;
  /** 喂入 PCM16 音频块，返回事件 JSON 数组字符串 */
  pushStream(id: string, pcmBase64: string): Promise<string>;
  /** 结束流式会话并返回剩余事件 JSON 字符串 */
  finishStream(id: string): Promise<string>;
  /** 取消流式会话（释放原生资源） */
  cancelStream(id: string): Promise<boolean>;
  /** 解压 .gz 文件到目标路径（模型包下载后解压） */
  gunzipFile(gzPath: string, outPath: string): Promise<boolean>;
  /** 计算文件 SHA-256（十六进制小写） */
  computeFileSha256(path: string): Promise<string>;
}

export default requireOptionalNativeModule<TinyAsrNativeModule>('TinyAsr');
