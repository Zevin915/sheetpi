// 复刻 src-tauri/src/assistant_api.rs::generate_token 的 getrandom 失败退路（三行 copy_from_slice 原样照抄），
// 用来独立复现 docs/verify-20261216-assistant-api.md 的 Y4：走到这里就 panic（长度不匹配），
// 而 Cargo.toml 的 release profile 是 panic = "abort"。
//
// 跑法（不依赖 cargo）：
//   rustc -O audit-tools/probes/assistant_api_token_fallback.rs -o /tmp/fb && /tmp/fb                  # panic，exit 101
//   rustc -O -C panic=abort audit-tools/probes/assistant_api_token_fallback.rs -o /tmp/fb_a && /tmp/fb_a  # abort，exit 134
// 不是测试、不进门禁。

use std::time::{Duration, SystemTime, UNIX_EPOCH};

fn fallback_bytes() -> [u8; 24] {
    let now: Duration = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
    let mut fallback = [0u8; 24];
    fallback[..8].copy_from_slice(&now.as_nanos().to_le_bytes());
    fallback[8..16].copy_from_slice(&std::process::id().to_le_bytes());
    fallback[16..].copy_from_slice(&now.as_secs().to_le_bytes());
    fallback
}

fn main() {
    println!("as_nanos().to_le_bytes().len() = {}", SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos().to_le_bytes().len());
    println!("process::id().to_le_bytes().len()    = {}", std::process::id().to_le_bytes().len());
    println!("as_secs().to_le_bytes().len()        = {}", SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_secs().to_le_bytes().len());
    let b = fallback_bytes();
    println!("fallback ok: {:02x?}", b);
}
