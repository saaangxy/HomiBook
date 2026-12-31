fn main() {
    // libtinyasr.a：由 TinyASR 源码交叉编译产出（cargo ndk -t arm64-v8a build --release --features c-api）
    // 通过 TINYASR_LIB_DIR 指定；本地默认找 ../../../../tinyasr/target/<target>/release
    let target = std::env::var("TARGET").unwrap_or_default();
    let candidates = [
        std::env::var("TINYASR_LIB_DIR").ok(),
        Some(format!("../../../../tinyasr/target/{}/release", target)),
        Some("../../../../tinyasr/target/release".to_string()),
    ];
    let mut chosen: Option<String> = None;
    for c in candidates.into_iter().flatten() {
        if std::path::Path::new(&c).join("libtinyasr.a").exists() {
            chosen = Some(c);
            break;
        }
    }
    let dir = chosen.expect(
        "libtinyasr.a 未找到：请先交叉编译 TinyASR（--features c-api），并通过 TINYASR_LIB_DIR 指定目录",
    );
    println!("cargo:rustc-link-search=native={}", dir);
    println!("cargo:rustc-link-lib=static=tinyasr");
    println!("cargo:rustc-link-lib=dylib=log");
    println!("cargo:rustc-link-lib=dylib=dl");
    println!("cargo:rustc-link-lib=dylib=m");
    println!("cargo:rerun-if-env-changed=TINYASR_LIB_DIR");
}
