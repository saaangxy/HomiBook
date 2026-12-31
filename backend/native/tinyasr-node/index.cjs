// tinyasr-node 原生扩展加载器：按平台加载编译产物（napi-rs cdylib 重命名为 .node）。
// 构建方式见仓库根目录 Dockerfile 的 tinyasr-build 阶段，或本地：
//   cd backend/native/tinyasr-node && cargo build --release
//   cp target/release/libtinyasr_node.so tinyasr-node.<platform>-<arch>.node
const fs = require('fs')
const path = require('path')

function loadBinding() {
  const platform = process.platform
  const arch = process.arch
  const candidates = [
    `tinyasr-node.${platform}-${arch}.node`,
    `tinyasr-node.${platform}-${arch}-gnu.node`,
    'tinyasr-node.node',
  ]
  for (const name of candidates) {
    const file = path.join(__dirname, name)
    if (fs.existsSync(file)) return require(file)
  }
  throw new Error(`tinyasr-node 原生扩展未编译（缺少 ${candidates[0]}）`)
}

module.exports = loadBinding()
