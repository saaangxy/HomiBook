#!/usr/bin/env bash
# 交叉编译 Android 本地 TinyASR 原生库（libtinyasr_jni.so），并复制到模块 jniLibs 目录。
# 需要：Rust 工具链 + cargo-ndk + Android NDK（ANDROID_NDK_HOME）。
# 用法（在仓库根目录或任意目录执行均可）：
#   TINYASR_SRC=/path/to/tinyasr bash mobile/modules/tinyasr/scripts/build-android.sh [abis...]
# 默认 ABI：arm64-v8a armeabi-v7a
# Windows 建议在 WSL Ubuntu 中执行，NDK 用 /mnt/d/... 路径；见移动端交接文档 §10.9。
set -euo pipefail

TINYASR_SRC="${TINYASR_SRC:-/tmp/tinyasr}"
MODULE_DIR="$(cd "$(dirname "$0")/.." && pwd)"
ABIS=("$@")
if [ ${#ABIS[@]} -eq 0 ]; then
  ABIS=(arm64-v8a armeabi-v7a)
fi

if [ ! -f "$TINYASR_SRC/Cargo.toml" ]; then
  echo "找不到 TinyASR 源码：$TINYASR_SRC（请先 git clone 并通过 TINYASR_SRC 指定）" >&2
  exit 1
fi

abi_triple() {
  case "$1" in
    arm64-v8a) echo "aarch64-linux-android" ;;
    armeabi-v7a) echo "armv7-linux-androideabi" ;;
    x86_64) echo "x86_64-linux-android" ;;
    x86) echo "i686-linux-android" ;;
    *) echo "" ;;
  esac
}

# cargo-ndk 不同版本产物目录可能是 target/<abi>/release 或 target/<triple>/release，两者都兼容
find_built() {
  local root="$1" abi="$2" name="$3"
  local triple
  triple="$(abi_triple "$abi")"
  for p in "$root/target/$abi/release/$name" "$root/target/$triple/release/$name"; do
    if [ -f "$p" ]; then
      echo "$p"
      return 0
    fi
  done
  return 1
}

# 1) 构建 libtinyasr.a（每个 ABI 各一份）
# armeabi-v7a 需要显式开启 NEON（TinyASR 的 ARM SIMD 内核依赖 NEON 指令）
pushd "$TINYASR_SRC" >/dev/null
for abi in "${ABIS[@]}"; do
  echo "==> 构建 libtinyasr.a ($abi)"
  if [ "$abi" = "armeabi-v7a" ]; then
    RUSTFLAGS="-C target-feature=+neon" cargo ndk -t "$abi" build --release --features c-api
  else
    cargo ndk -t "$abi" build --release --features c-api
  fi
done
popd >/dev/null

# 2) 构建 JNI 桥接并放置到 jniLibs/<abi>/libtinyasr_jni.so
for abi in "${ABIS[@]}"; do
  echo "==> 构建 libtinyasr_jni.so ($abi)"
  triple="$(abi_triple "$abi")"
  lib_a=""
  if [ -f "$TINYASR_SRC/target/$abi/release/libtinyasr.a" ]; then
    lib_a="$TINYASR_SRC/target/$abi/release/libtinyasr.a"
  elif [ -f "$TINYASR_SRC/target/$triple/release/libtinyasr.a" ]; then
    lib_a="$TINYASR_SRC/target/$triple/release/libtinyasr.a"
  else
    echo "未找到 $abi 的 libtinyasr.a" >&2
    exit 1
  fi
  pushd "$MODULE_DIR/rust" >/dev/null
  # libtinyasr 静态库内含 std，与本 crate 的 std 为同一 rlib，允许重复符号合并
  link_flags="-C link-arg=-Wl,--allow-multiple-definition"
  if [ "$abi" = "armeabi-v7a" ]; then
    link_flags="$link_flags -C target-feature=+neon"
  fi
  RUSTFLAGS="$link_flags" TINYASR_LIB_DIR="$(dirname "$lib_a")" cargo ndk -t "$abi" build --release
  popd >/dev/null
  so="$(find_built "$MODULE_DIR/rust" "$abi" "libtinyasr_jni.so")"
  out_dir="$MODULE_DIR/android/src/main/jniLibs/$abi"
  mkdir -p "$out_dir"
  cp "$so" "$out_dir/libtinyasr_jni.so"
  echo "    -> $out_dir/libtinyasr_jni.so"
done

echo "done: jniLibs 已更新（${ABIS[*]}）"
