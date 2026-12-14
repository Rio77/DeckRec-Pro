//! High-throughput streaming copy + fsync + readback SHA-256 verification.

use crate::sha256::{to_hex, Sha256};
use std::fs::{File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::Path;
use std::time::{Duration, Instant};

const BUF_SIZE: usize = 1024 * 1024; // 1 MiB

pub fn run_copy_verify(src: &Path, dst: &Path) -> Result<(), String> {
    let mut inp = File::open(src).map_err(|e| format!("OPEN_SRC: {e}"))?;
    let total = inp
        .metadata()
        .map_err(|e| format!("STAT_SRC: {e}"))?
        .len();

    let mut out = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(dst)
        .map_err(|e| format!("OPEN_DST: {e}"))?;

    let mut buf = vec![0u8; BUF_SIZE];
    let mut src_hasher = Sha256::new();
    let mut copied: u64 = 0;
    let started = Instant::now();
    let mut last_emit = Instant::now() - Duration::from_secs(1);
    let mut stdout = io::stdout().lock();

    loop {
        let n = inp.read(&mut buf).map_err(|e| format!("READ_SRC: {e}"))?;
        if n == 0 {
            break;
        }
        out.write_all(&buf[..n])
            .map_err(|e| format!("WRITE_DST: {e}"))?;
        src_hasher.update(&buf[..n]);
        copied += n as u64;

        if last_emit.elapsed() >= Duration::from_millis(120) || copied == total {
            let elapsed = started.elapsed().as_secs_f64().max(0.01);
            let speed = (copied as f64) / elapsed;
            let _ = writeln!(
                stdout,
                "{{\"done\":{},\"total\":{},\"speed\":{:.1},\"verifying\":false}}",
                copied, total, speed
            );
            let _ = stdout.flush();
            last_emit = Instant::now();
        }
    }

    out.flush().map_err(|e| format!("FLUSH_DST: {e}"))?;
    out.sync_all().map_err(|e| format!("SYNC_DST: {e}"))?;
    drop(out);

    let expected = src_hasher.finalize();

    let elapsed = started.elapsed().as_secs_f64().max(0.01);
    let speed = (copied as f64) / elapsed;
    let _ = writeln!(
        stdout,
        "{{\"done\":{},\"total\":{},\"speed\":{:.1},\"verifying\":true}}",
        copied, total, speed
    );
    let _ = stdout.flush();

    let mut verify_file = File::open(dst).map_err(|e| format!("VERIFY_OPEN: {e}"))?;
    let mut dst_hasher = Sha256::new();
    loop {
        let n = verify_file
            .read(&mut buf)
            .map_err(|e| format!("VERIFY_READ: {e}"))?;
        if n == 0 {
            break;
        }
        dst_hasher.update(&buf[..n]);
    }
    let actual = dst_hasher.finalize();

    if actual != expected {
        return Err("HASH".to_string());
    }

    let _ = writeln!(
        stdout,
        "{{\"ok\":true,\"done\":{},\"total\":{},\"sha256\":\"{}\"}}",
        copied,
        total,
        to_hex(&actual)
    );
    let _ = stdout.flush();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn copy_verify_roundtrip() {
        let dir = std::env::temp_dir().join(format!("deckrec_cv_test_{}", std::process::id()));
        let _ = fs::create_dir_all(&dir);
        let src = dir.join("sample.mp4");
        let dst = dir.join("sample.part");
        let _ = fs::remove_file(&dst);

        let payload: Vec<u8> = (0..1_500_000).map(|i| ((i * 31) % 256) as u8).collect();
        fs::write(&src, &payload).unwrap();

        run_copy_verify(&src, &dst).unwrap();
        assert_eq!(fs::read(&dst).unwrap(), payload);

        let _ = fs::remove_file(&src);
        let _ = fs::remove_file(&dst);
        let _ = fs::remove_dir(&dir);
    }
}
