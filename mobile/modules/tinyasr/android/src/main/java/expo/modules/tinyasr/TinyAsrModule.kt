package expo.modules.tinyasr

import android.util.Base64
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicLong
import java.util.zip.GZIPInputStream

/**
 * JNI 桥接：对应 rust/src/lib.rs 中导出的 native 函数（libtinyasr_jni.so）。
 * 原生库缺失（未交叉编译 / 非 Android）时 loaded=false，不抛异常，由 JS 侧降级为不可用。
 */
object TinyAsrJni {
  val loaded: Boolean = try {
    System.loadLibrary("tinyasr_jni")
    true
  } catch (t: Throwable) {
    false
  }

  external fun nativeLoad(asrPath: String, vadPath: String, threads: Int): Long
  external fun nativeFree(handle: Long)
  external fun nativeTranscribeFile(handle: Long, lang: String, pcm: ShortArray, beam: Int): String
  external fun nativeSessionNew(handle: Long, lang: String): Long
  external fun nativeSessionPush(session: Long, pcm: ShortArray): String
  external fun nativeSessionFinish(session: Long): String
  external fun nativeSessionFree(session: Long)
  external fun nativeLidLoad(modelPath: String): Long
  external fun nativeLidSetVad(lid: Long, vadPath: String): Int
  external fun nativeLidDetect(lid: Long, pcm: ShortArray, candidates: String): String
  external fun nativeLidFree(lid: Long)
}

/**
 * 本地 TinyASR 识别模块（仅 Android，iOS 首期不提供，接口预留）。
 * - 模型管理：加载 / 卸载语言包（同一时间只加载一个）、加载 tinylid 语种识别模型
 * - 整段识别：transcribeFile（full-context 二遍解码）
 * - 流式识别：startStream / pushStream / finishStream / cancelStream（事件以 JSON 数组字符串返回）
 * - 工具：gunzipFile（解压 .gz 模型包）、computeFileSha256（下载校验）
 * 音频统一为 16kHz 单声道 PCM16，经 Base64 字符串跨桥传输（避免 TypedArray 桥接差异）。
 */
class TinyAsrModule : Module() {
  private var modelsHandle: Long = 0L
  private var lidHandle: Long = 0L
  private val sessions = ConcurrentHashMap<String, Long>()
  private val sessionSeq = AtomicLong(0)

  private fun decodePcm(base64: String): ShortArray {
    val bytes = Base64.decode(base64, Base64.DEFAULT)
    val count = bytes.size / 2
    val out = ShortArray(count)
    for (i in 0 until count) {
      val lo = bytes[i * 2].toInt() and 0xFF
      val hi = bytes[i * 2 + 1].toInt()
      out[i] = ((hi shl 8) or lo).toShort()
    }
    return out
  }

  private fun releaseModels() {
    if (modelsHandle != 0L) {
      try { TinyAsrJni.nativeFree(modelsHandle) } catch (_: Throwable) { }
      modelsHandle = 0L
    }
  }

  private fun releaseLid() {
    if (lidHandle != 0L) {
      try { TinyAsrJni.nativeLidFree(lidHandle) } catch (_: Throwable) { }
      lidHandle = 0L
    }
  }

  private fun cancelAllSessions() {
    for ((id, ptr) in sessions) {
      try { TinyAsrJni.nativeSessionFree(ptr) } catch (_: Throwable) { }
      sessions.remove(id)
    }
  }

  override fun definition() = ModuleDefinition {
    Name("TinyAsr")

    Function("isSupported") {
      TinyAsrJni.loaded
    }

    AsyncFunction("loadPack") { asrPath: String, vadPath: String, threads: Int ->
      if (!TinyAsrJni.loaded) throw IllegalStateException("当前安装包未包含 TinyASR 原生库")
      cancelAllSessions()
      releaseModels()
      val handle = TinyAsrJni.nativeLoad(asrPath, vadPath, threads)
      if (handle == 0L) throw IllegalStateException("TinyASR 模型加载失败")
      modelsHandle = handle
      true
    }

    AsyncFunction("unloadPack") {
      cancelAllSessions()
      releaseModels()
      releaseLid()
      true
    }

    AsyncFunction("loadLid") { modelPath: String, vadPath: String ->
      if (!TinyAsrJni.loaded) return@AsyncFunction false
      releaseLid()
      val handle = TinyAsrJni.nativeLidLoad(modelPath)
      if (handle == 0L) return@AsyncFunction false
      lidHandle = handle
      try {
        TinyAsrJni.nativeLidSetVad(handle, vadPath)
      } catch (_: Throwable) { }
      true
    }

    AsyncFunction("detectLang") { pcmBase64: String, candidates: String ->
      if (!TinyAsrJni.loaded || lidHandle == 0L) return@AsyncFunction null
      val raw = TinyAsrJni.nativeLidDetect(lidHandle, decodePcm(pcmBase64), candidates)
      if (raw.isNullOrEmpty()) return@AsyncFunction null
      val parts = raw.split("\n")
      val lang = parts.getOrNull(0) ?: ""
      if (lang.isEmpty()) return@AsyncFunction null
      val p = parts.getOrNull(1)?.toDoubleOrNull() ?: 0.0
      mapOf("lang" to lang, "p" to p)
    }

    AsyncFunction("transcribeFile") { lang: String, pcmBase64: String, beam: Int ->
      if (!TinyAsrJni.loaded || modelsHandle == 0L) throw IllegalStateException("TinyASR 模型未加载")
      TinyAsrJni.nativeTranscribeFile(modelsHandle, lang, decodePcm(pcmBase64), beam)
    }

    AsyncFunction("startStream") { lang: String ->
      if (!TinyAsrJni.loaded || modelsHandle == 0L) throw IllegalStateException("TinyASR 模型未加载")
      val ptr = TinyAsrJni.nativeSessionNew(modelsHandle, lang)
      if (ptr == 0L) throw IllegalStateException("创建 TinyASR 流式会话失败")
      val id = "s${sessionSeq.incrementAndGet()}"
      sessions[id] = ptr
      id
    }

    AsyncFunction("pushStream") { id: String, pcmBase64: String ->
      val ptr = sessions[id] ?: return@AsyncFunction "[]"
      TinyAsrJni.nativeSessionPush(ptr, decodePcm(pcmBase64))
    }

    AsyncFunction("finishStream") { id: String ->
      val ptr = sessions.remove(id) ?: return@AsyncFunction "[]"
      try {
        TinyAsrJni.nativeSessionFinish(ptr)
      } finally {
        try { TinyAsrJni.nativeSessionFree(ptr) } catch (_: Throwable) { }
      }
    }

    AsyncFunction("cancelStream") { id: String ->
      val ptr = sessions.remove(id)
      if (ptr != null) {
        try { TinyAsrJni.nativeSessionFree(ptr) } catch (_: Throwable) { }
      }
      true
    }

    AsyncFunction("gunzipFile") { gzPath: String, outPath: String ->
      val tmp = "$outPath.extracting"
      try {
        GZIPInputStream(FileInputStream(File(gzPath))).use { input ->
          FileOutputStream(File(tmp)).use { output ->
            val buf = ByteArray(64 * 1024)
            while (true) {
              val n = input.read(buf)
              if (n <= 0) break
              output.write(buf, 0, n)
            }
          }
        }
        val out = File(outPath)
        if (out.exists()) out.delete()
        File(tmp).renameTo(out)
        true
      } catch (e: Throwable) {
        File(tmp).delete()
        throw e
      }
    }

    AsyncFunction("computeFileSha256") { path: String ->
      val digest = MessageDigest.getInstance("SHA-256")
      FileInputStream(File(path)).use { input ->
        val buf = ByteArray(64 * 1024)
        while (true) {
          val n = input.read(buf)
          if (n <= 0) break
          digest.update(buf, 0, n)
        }
      }
      digest.digest().joinToString("") { "%02x".format(it) }
    }
  }
}
