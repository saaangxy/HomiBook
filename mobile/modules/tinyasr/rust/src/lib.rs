//! Android JNI 桥接：把 libtinyasr 的 C API 暴露给 Kotlin（TinyAsrJni）。
//! 函数名与 Kotlin 侧 `expo.modules.tinyasr.TinyAsrJni` 的 external 声明一一对应。

use jni::objects::{JObject, JShortArray, JString};
use jni::sys::{jint, jlong, jshort, jstring};
use jni::JNIEnv;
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
    fn tinyasr_set_threads(m: *mut TinyasrModels, threads: u32);

    fn tinyasr_session_new(
        m: *const TinyasrModels,
        lang: *const c_char,
        clock: Option<extern "C" fn() -> c_double>,
        beam: u32,
        low_cpu: c_int,
        err: *mut c_char,
        err_len: usize,
    ) -> *mut TinyasrSession;
    fn tinyasr_session_push(s: *mut TinyasrSession, pcm: *const c_float, n: usize) -> *const c_char;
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

fn jstr(env: &mut JNIEnv, value: &JString) -> String {
    env.get_string(value)
        .map(|s| String::from(s))
        .unwrap_or_default()
}

fn new_jstr(env: &mut JNIEnv, value: &str) -> jstring {
    env.new_string(value)
        .map(|s| s.into_raw())
        .unwrap_or(ptr::null_mut())
}

fn cstr_to_string(ptr: *const c_char) -> String {
    if ptr.is_null() {
        return String::new();
    }
    unsafe { CStr::from_ptr(ptr).to_string_lossy().into_owned() }
}

fn pcm_f32(env: &mut JNIEnv, arr: &JShortArray) -> Vec<f32> {
    let len = env.get_array_length(arr).unwrap_or(0) as usize;
    if len == 0 {
        return Vec::new();
    }
    let mut buf = vec![0i16; len];
    let _ = env.get_short_array_region(arr, 0, &mut buf);
    buf.iter().map(|s| *s as f32 / 32768.0).collect()
}

fn cstring(value: &str) -> Option<CString> {
    CString::new(value).ok()
}

fn last_error(buf: &[c_char]) -> String {
    let bytes: Vec<u8> = buf.iter().take_while(|c| **c != 0).map(|c| *c as u8).collect();
    String::from_utf8_lossy(&bytes).trim().to_string()
}

#[no_mangle]
pub extern "system" fn Java_expo_modules_tinyasr_TinyAsrJni_nativeLoad(
    mut env: JNIEnv,
    _this: JObject,
    asr_path: JString,
    vad_path: JString,
    threads: jint,
) -> jlong {
    let asr = jstr(&mut env, &asr_path);
    let vad = jstr(&mut env, &vad_path);
    let (Some(asr_c), Some(vad_c)) = (cstring(&asr), cstring(&vad)) else {
        return 0;
    };
    let mut err = [0 as c_char; 512];
    let models = unsafe {
        tinyasr_load_file(asr_c.as_ptr(), vad_c.as_ptr(), err.as_mut_ptr(), err.len())
    };
    if models.is_null() {
        let _ = last_error(&err);
        return 0;
    }
    if threads > 0 {
        unsafe { tinyasr_set_threads(models, threads as u32) };
    }
    Box::into_raw(Box::new(models)) as jlong
}

#[no_mangle]
pub extern "system" fn Java_expo_modules_tinyasr_TinyAsrJni_nativeFree(
    _env: JNIEnv,
    _this: JObject,
    handle: jlong,
) {
    if handle == 0 {
        return;
    }
    let models = unsafe { Box::from_raw(handle as *mut *mut TinyasrModels) };
    if !models.is_null() {
        unsafe { tinyasr_free(*models) };
    }
}

#[no_mangle]
pub extern "system" fn Java_expo_modules_tinyasr_TinyAsrJni_nativeTranscribeFile(
    mut env: JNIEnv,
    _this: JObject,
    handle: jlong,
    lang: JString,
    pcm: JShortArray,
    beam: jint,
) -> jstring {
    if handle == 0 {
        return new_jstr(&mut env, "");
    }
    let models = unsafe { *(handle as *const *mut TinyasrModels) };
    let lang_s = jstr(&mut env, &lang);
    let Some(lang_c) = cstring(&lang_s) else {
        return new_jstr(&mut env, "");
    };
    let samples = pcm_f32(&mut env, &pcm);
    let mut err = [0 as c_char; 512];
    let file = unsafe {
        tinyasr_file_new(
            models,
            lang_c.as_ptr(),
            if beam > 0 { beam as u32 } else { 0 },
            err.as_mut_ptr(),
            err.len(),
        )
    };
    if file.is_null() {
        return new_jstr(&mut env, "");
    }
    unsafe {
        tinyasr_file_push(file, samples.as_ptr(), samples.len());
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
    new_jstr(&mut env, &out)
}

#[no_mangle]
pub extern "system" fn Java_expo_modules_tinyasr_TinyAsrJni_nativeSessionNew(
    mut env: JNIEnv,
    _this: JObject,
    handle: jlong,
    lang: JString,
) -> jlong {
    if handle == 0 {
        return 0;
    }
    let models = unsafe { *(handle as *const *mut TinyasrModels) };
    let lang_s = jstr(&mut env, &lang);
    let Some(lang_c) = cstring(&lang_s) else {
        return 0;
    };
    let mut err = [0 as c_char; 512];
    let session = unsafe {
        tinyasr_session_new(models, lang_c.as_ptr(), None, 0, 0, err.as_mut_ptr(), err.len())
    };
    if session.is_null() {
        return 0;
    }
    Box::into_raw(Box::new(session)) as jlong
}

#[no_mangle]
pub extern "system" fn Java_expo_modules_tinyasr_TinyAsrJni_nativeSessionPush(
    mut env: JNIEnv,
    _this: JObject,
    session: jlong,
    pcm: JShortArray,
) -> jstring {
    if session == 0 {
        return new_jstr(&mut env, "[]");
    }
    let ptr = unsafe { *(session as *const *mut TinyasrSession) };
    let samples = pcm_f32(&mut env, &pcm);
    let out = unsafe { tinyasr_session_push(ptr, samples.as_ptr(), samples.len()) };
    let json = cstr_to_string(out);
    new_jstr(&mut env, if json.is_empty() { "[]" } else { &json })
}

#[no_mangle]
pub extern "system" fn Java_expo_modules_tinyasr_TinyAsrJni_nativeSessionFinish(
    mut env: JNIEnv,
    _this: JObject,
    session: jlong,
) -> jstring {
    if session == 0 {
        return new_jstr(&mut env, "[]");
    }
    let ptr = unsafe { *(session as *const *mut TinyasrSession) };
    let out = unsafe { tinyasr_session_finish(ptr) };
    let json = cstr_to_string(out);
    new_jstr(&mut env, if json.is_empty() { "[]" } else { &json })
}

#[no_mangle]
pub extern "system" fn Java_expo_modules_tinyasr_TinyAsrJni_nativeSessionFree(
    _env: JNIEnv,
    _this: JObject,
    session: jlong,
) {
    if session == 0 {
        return;
    }
    let boxed = unsafe { Box::from_raw(session as *mut *mut TinyasrSession) };
    if !boxed.is_null() {
        unsafe { tinyasr_session_free(*boxed) };
    }
}

#[no_mangle]
pub extern "system" fn Java_expo_modules_tinyasr_TinyAsrJni_nativeLidLoad(
    mut env: JNIEnv,
    _this: JObject,
    model_path: JString,
) -> jlong {
    let path = jstr(&mut env, &model_path);
    let Ok(bytes) = std::fs::read(&path) else {
        return 0;
    };
    let lid = unsafe { tinylid_load(bytes.as_ptr(), bytes.len()) };
    if lid.is_null() {
        return 0;
    }
    Box::into_raw(Box::new(lid)) as jlong
}

#[no_mangle]
pub extern "system" fn Java_expo_modules_tinyasr_TinyAsrJni_nativeLidSetVad(
    mut env: JNIEnv,
    _this: JObject,
    lid: jlong,
    vad_path: JString,
) -> jint {
    if lid == 0 {
        return -1;
    }
    let path = jstr(&mut env, &vad_path);
    let Ok(bytes) = std::fs::read(&path) else {
        return -1;
    };
    let ptr = unsafe { *(lid as *const *mut TinylidModel) };
    unsafe { tinylid_set_vad(ptr, bytes.as_ptr(), bytes.len()) as jint }
}

#[no_mangle]
pub extern "system" fn Java_expo_modules_tinyasr_TinyAsrJni_nativeLidDetect(
    mut env: JNIEnv,
    _this: JObject,
    lid: jlong,
    pcm: JShortArray,
    candidates: JString,
) -> jstring {
    if lid == 0 {
        return new_jstr(&mut env, "");
    }
    let ptr = unsafe { *(lid as *const *mut TinylidModel) };
    let samples = pcm_f32(&mut env, &pcm);
    let cand_s = jstr(&mut env, &candidates);
    let Some(cand_c) = cstring(&cand_s) else {
        return new_jstr(&mut env, "");
    };
    let mut lang_buf = [0u8 as c_char; 64];
    let mut p: c_float = 0.0;
    let ok = unsafe {
        tinylid_detect(
            ptr,
            samples.as_ptr(),
            samples.len(),
            cand_c.as_ptr(),
            lang_buf.as_mut_ptr(),
            lang_buf.len(),
            &mut p,
        )
    };
    if ok != 1 {
        return new_jstr(&mut env, "");
    }
    let lang = cstr_to_string(lang_buf.as_ptr());
    if lang.is_empty() {
        return new_jstr(&mut env, "");
    }
    new_jstr(&mut env, &format!("{}\n{}", lang, p))
}

#[no_mangle]
pub extern "system" fn Java_expo_modules_tinyasr_TinyAsrJni_nativeLidFree(
    _env: JNIEnv,
    _this: JObject,
    lid: jlong,
) {
    if lid == 0 {
        return;
    }
    let boxed = unsafe { Box::from_raw(lid as *mut *mut TinylidModel) };
    if !boxed.is_null() {
        unsafe { tinylid_free(*boxed) };
    }
}

#[allow(dead_code)]
fn _unused(_: jshort) {}
