fn main() {
    napi_build::setup();

    // libtinyasr.a 由 TinyASR 源码 `cargo build --release --features c-api` 产出。
    // 构建时通过 TINYASR_LIB_DIR 指定 libtinyasr.a 所在目录（Docker 多阶段构建会传入），
    // 本地默认找 ../../tinyasr/target/release 与 ../tinyasr-src/target/release。
    let candidates = [
        std::env::var("TINYASR_LIB_DIR").ok(),
        Some("../../tinyasr/target/release".to_string()),
        Some("../tinyasr-src/target/release".to_string()),
    ];
    let mut chosen: Option<String> = None;
    for c in candidates.into_iter().flatten() {
        // GNU/Android 静态库为 libtinyasr.a；Windows MSVC 为 tinyasr.lib
        let dir = std::path::Path::new(&c);
        if dir.join("libtinyasr.a").exists() || dir.join("tinyasr.lib").exists() {
            chosen = Some(c);
            break;
        }
    }
    let dir = chosen.expect(
        "libtinyasr.a 未找到：请先构建 TinyASR（cargo build --release --features c-api），并通过 TINYASR_LIB_DIR 指定目录",
    );
    println!("cargo:rustc-link-search=native={}", dir);
    println!("cargo:rustc-link-lib=static=tinyasr");

    // Rust 静态库在 Linux/Android 上需要的系统库；Windows 目标（MSVC/MinGW）不需要
    let target = std::env::var("TARGET").unwrap_or_default();
    if !target.contains("windows") {
        println!("cargo:rustc-link-lib=dylib=dl");
        println!("cargo:rustc-link-lib=dylib=m");
        println!("cargo:rustc-link-lib=dylib=pthread");
    }
    println!("cargo:rerun-if-env-changed=TINYASR_LIB_DIR");
}
