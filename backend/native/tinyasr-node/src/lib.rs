//! TinyASR N-API 扩展：把 libtinyasr 的 C API（include/tinyasr.h、include/tinylid.h）封装成
//! Node 可调用的类：TinyAsrModels（模型 + 会话 + 整段识别）与 TinyLid（语种识别）。
//! 对应 TypeScript 声明见 backend/src/services/voice/tinyasr-native.ts。

use napi::bindgen_prelude::*;
use napi_derive::napi;
use std::ffi::{CStr, CString};
use std::os::raw::{c_char, c_double, c_float, c_int};
use std::ptr;

#[repr(C)]
struct TinyasrModels {
    _private: [u8; 0],
}
#[repr(C)]
struct TinyasrSession {
    _private: [u8; 0],
}
#[repr(C)]
struct TinyasrFile {
    _private: [u8; 0],
}
#[repr(C)]
struct TinylidModel {
    _private: [u8; 0],
}

extern "C" {
    fn tinyasr_load_file(
        asr_path: *const c_char,
        vad_path: *const c_char,
        err: *mut c_char,
        err_len: usize,
    ) -> *mut TinyasrModels;
    fn tinyasr_free(m: *mut TinyasrModels);
    fn tinyasr_lang_count(m: *const TinyasrModels) -> u32;
    fn tinyasr_lang(m: *const TinyasrModels, i: u32) -> *const c_char;

    fn tinyasr_session_new(
        m: *const TinyasrModels,
        lang: *const c_char,
        clock: Option<extern "C" fn() -> c_double>,
        beam: u32,
        low_cpu: c_int,
        err: *mut c_char,
        err_len: usize,
    ) -> *mut TinyasrSession;
    fn tinyasr_session_push(
        s: *mut TinyasrSession,
        pcm: *const c_float,
        n: usize,
    ) -> *const c_char;
    fn tinyasr_session_finish(s: *mut TinyasrSession) -> *const c_char;
    fn tinyasr_session_free(s: *mut TinyasrSession);

    fn tinyasr_file_new(
        m: *const TinyasrModels,
        lang: *const c_char,
        beam: u32,
        err: *mut c_char,
        err_len: usize,
    ) -> *mut TinyasrFile;
    fn tinyasr_file_push(f: *mut TinyasrFile, pcm: *const c_float, n: usize);
    fn tinyasr_file_finish(f: *mut TinyasrFile);
    fn tinyasr_file_next(f: *mut TinyasrFile) -> *const c_char;
    fn tinyasr_file_free(f: *mut TinyasrFile);

    fn tinylid_load(model: *const u8, len: usize) -> *mut TinylidModel;
    fn tinylid_free(m: *mut TinylidModel);
    fn tinylid_set_vad(m: *mut TinylidModel, vad: *const u8, len: usize) -> i32;
    fn tinylid_detect(
        m: *const TinylidModel,
        audio: *const c_float,
        n: usize,
        candidates: *const c_char,
        lang_out: *mut c_char,
        lang_len: usize,
        p_out: *mut c_float,
    ) -> i32;
}

fn cstring(value: &str) -> Result<CString> {
    CString::new(value).map_err(|_| Error::from_reason("路径或语言代码包含非法字符"))
}

fn cstr_to_string(ptr: *const c_char) -> String {
    if ptr.is_null() {
        return String::new();
    }
    unsafe { CStr::from_ptr(ptr).to_string_lossy().into_owned() }
}

fn last_error(buf: &[c_char]) -> String {
    let bytes: Vec<u8> = buf.iter().take_while(|c| **c != 0).map(|c| *c as u8).collect();
    String::from_utf8_lossy(&bytes).trim().to_string()
}

#[napi]
pub struct TinyAsrModels {
    ptr: *mut TinyasrModels,
}

#[napi]
impl TinyAsrModels {
    #[napi]
    pub fn lang_count(&self) -> u32 {
        unsafe { tinyasr_lang_count(self.ptr) }
    }

    #[napi]
    pub fn lang(&self, index: u32) -> String {
        unsafe { cstr_to_string(tinyasr_lang(self.ptr, index)) }
    }

    #[napi]
    pub fn session_new(&self, lang: String) -> Result<TinyAsrSession> {
        let lang_c = cstring(&lang)?;
        let mut err = [0 as c_char; 512];
        let session = unsafe {
            tinyasr_session_new(
                self.ptr,
                lang_c.as_ptr(),
                None,
                0,
                0,
                err.as_mut_ptr(),
                err.len(),
            )
        };
        if session.is_null() {
            let msg = last_error(&err);
            return Err(Error::from_reason(if msg.is_empty() {
                "TinyASR 创建流式会话失败".to_string()
            } else {
                msg
            }));
        }
        Ok(TinyAsrSession {
            ptr: Some(session),
        })
    }

    /// 整段识别（full-context 二遍解码）：返回所有片段文本拼接结果
    #[napi]
    pub fn transcribe_file(&self, lang: String, samples: Float32Array, beam: Option<u32>) -> Result<String> {
        let lang_c = cstring(&lang)?;
        let mut err = [0 as c_char; 512];
        let file = unsafe {
            tinyasr_file_new(
                self.ptr,
                lang_c.as_ptr(),
                beam.unwrap_or(0),
                err.as_mut_ptr(),
                err.len(),
            )
        };
        if file.is_null() {
            let msg = last_error(&err);
            return Err(Error::from_reason(if msg.is_empty() {
                "TinyASR 创建整段识别任务失败".to_string()
            } else {
                msg
            }));
        }
        let data: &[f32] = &samples;
        unsafe {
            tinyasr_file_push(file, data.as_ptr(), data.len());
            tinyasr_file_finish(file);
        }
        let mut out = String::new();
        loop {
            let piece = unsafe { tinyasr_file_next(file) };
            if piece.is_null() {
                break;
            }
            let json = cstr_to_string(piece);
            if let Ok(serde_json::Value::Array(items)) = serde_json::from_str::<serde_json::Value>(&json) {
                for item in items {
                    if let Some(text) = item.get("text").and_then(|v| v.as_str()) {
                        if !out.is_empty() && !text.is_empty() {
                            let last = out.chars().last().unwrap_or(' ');
                            let first = text.chars().next().unwrap_or(' ');
                            if last.is_ascii_alphanumeric() && first.is_ascii_alphanumeric() {
                                out.push(' ');
                            }
                        }
                        out.push_str(text);
                    }
                }
            }
        }
        unsafe { tinyasr_file_free(file) };
        Ok(out)
    }

    #[napi]
    pub fn free(&mut self) {
        if !self.ptr.is_null() {
            unsafe { tinyasr_free(self.ptr) };
            self.ptr = ptr::null_mut();
        }
    }
}

impl Drop for TinyAsrModels {
    fn drop(&mut self) {
        if !self.ptr.is_null() {
            unsafe { tinyasr_free(self.ptr) };
            self.ptr = ptr::null_mut();
        }
    }
}

#[napi]
pub struct TinyAsrSession {
    ptr: Option<*mut TinyasrSession>,
}

#[napi]
impl TinyAsrSession {
    #[napi]
    pub fn push(&mut self, samples: Float32Array) -> String {
        let Some(ptr) = self.ptr else {
            return "[]".to_string();
        };
        let data: &[f32] = &samples;
        let out = unsafe { tinyasr_session_push(ptr, data.as_ptr(), data.len()) };
        let json = cstr_to_string(out);
        if json.is_empty() { "[]".to_string() } else { json }
    }

    #[napi]
    pub fn finish(&mut self) -> String {
        let Some(ptr) = self.ptr else {
            return "[]".to_string();
        };
        let out = unsafe { tinyasr_session_finish(ptr) };
        let json = cstr_to_string(out);
        if json.is_empty() { "[]".to_string() } else { json }
    }

    #[napi]
    pub fn free(&mut self) {
        if let Some(ptr) = self.ptr.take() {
            unsafe { tinyasr_session_free(ptr) };
        }
    }
}

impl Drop for TinyAsrSession {
    fn drop(&mut self) {
        if let Some(ptr) = self.ptr.take() {
            unsafe { tinyasr_session_free(ptr) };
        }
    }
}

#[napi(object)]
pub struct DetectResult {
    pub lang: String,
    pub p: f64,
}

#[napi]
pub struct TinyLid {
    ptr: *mut TinylidModel,
}

#[napi]
impl TinyLid {
    #[napi]
    pub fn set_vad(&self, vad_path: String) -> bool {
        let Ok(bytes) = std::fs::read(&vad_path) else {
            return false;
        };
        unsafe { tinylid_set_vad(self.ptr, bytes.as_ptr(), bytes.len()) == 0 }
    }

    #[napi]
    pub fn detect(&self, samples: Float32Array, candidates: String) -> Result<DetectResult> {
        let candidates_c = cstring(&candidates)?;
        let data: &[f32] = &samples;
        let mut lang_buf = [0u8 as c_char; 64];
        let mut p: c_float = 0.0;
        let ok = unsafe {
            tinylid_detect(
                self.ptr,
                data.as_ptr(),
                data.len(),
                candidates_c.as_ptr(),
                lang_buf.as_mut_ptr(),
                lang_buf.len(),
                &mut p,
            )
        };
        if ok != 1 {
            return Ok(DetectResult {
                lang: String::new(),
                p: 0.0,
            });
        }
        let lang = cstr_to_string(lang_buf.as_ptr());
        Ok(DetectResult {
            lang,
            p: p as f64,
        })
    }

    #[napi]
    pub fn free(&mut self) {
        if !self.ptr.is_null() {
            unsafe { tinylid_free(self.ptr) };
            self.ptr = ptr::null_mut();
        }
    }
}

impl Drop for TinyLid {
    fn drop(&mut self) {
        if !self.ptr.is_null() {
            unsafe { tinylid_free(self.ptr) };
            self.ptr = ptr::null_mut();
        }
    }
}

#[napi]
pub fn load_models(asr_path: String, vad_path: String, threads: Option<u32>) -> Result<TinyAsrModels> {
    let asr_c = cstring(&asr_path)?;
    let vad_c = cstring(&vad_path)?;
    let mut err = [0 as c_char; 512];
    let models = unsafe {
        tinyasr_load_file(
            asr_c.as_ptr(),
            vad_c.as_ptr(),
            err.as_mut_ptr(),
            err.len(),
        )
    };
    if models.is_null() {
        let msg = last_error(&err);
        return Err(Error::from_reason(if msg.is_empty() {
            "TinyASR 模型加载失败".to_string()
        } else {
            msg
        }));
    }
    if let Some(n) = threads {
        if n > 0 {
            unsafe { tinyasr_set_threads(models, n) };
        }
    }
    Ok(TinyAsrModels { ptr: models })
}

extern "C" {
    fn tinyasr_set_threads(m: *mut TinyasrModels, threads: u32);
}

#[napi]
pub fn load_tinylid(model_path: String) -> Result<TinyLid> {
    let bytes = std::fs::read(&model_path)
        .map_err(|e| Error::from_reason(format!("读取 tinylid 模型失败：{}", e)))?;
    let ptr = unsafe { tinylid_load(bytes.as_ptr(), bytes.len()) };
    if ptr.is_null() {
        return Err(Error::from_reason("tinylid 模型格式无效"));
    }
    Ok(TinyLid { ptr })
}
