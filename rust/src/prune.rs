//! Fast orphan thumbnail garbage collector.

use std::collections::HashSet;
use std::fs;
use std::io::Write;
use std::path::Path;
use std::time::{Duration, SystemTime};

pub fn run_prune_thumbs(
    cache_dir: &Path,
    keep_list_file: &Path,
    min_age_sec: u64,
) -> Result<(), String> {
    if !cache_dir.is_dir() {
        println!("{{\"removed\":0,\"kept\":0}}");
        return Ok(());
    }

    let raw = fs::read_to_string(keep_list_file).map_err(|e| format!("READ_KEEP: {e}"))?;
    let keep: HashSet<String> = raw
        .lines()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .collect();

    let now = SystemTime::now();
    let min_age = Duration::from_secs(min_age_sec);
    let mut removed: u64 = 0;
    let mut kept: u64 = 0;

    let entries = fs::read_dir(cache_dir).map_err(|e| format!("READ_DIR: {e}"))?;
    for entry in entries.flatten() {
        let path = entry.path();
        let name = match entry.file_name().into_string() {
            Ok(n) => n,
            Err(_) => continue,
        };
        if !name.ends_with(".jpg") || name.starts_with('.') {
            continue;
        }
        if keep.contains(&name) {
            kept += 1;
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        if min_age_sec > 0 {
            if let Ok(mtime) = meta.modified() {
                if let Ok(age) = now.duration_since(mtime) {
                    if age < min_age {
                        kept += 1;
                        continue;
                    }
                }
            }
        }
        if fs::remove_file(&path).is_ok() {
            removed += 1;
        }
    }

    let mut out = std::io::stdout().lock();
    let _ = writeln!(out, "{{\"removed\":{},\"kept\":{}}}", removed, kept);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prunes_only_orphans() {
        let dir = std::env::temp_dir().join(format!("deckrec_prune_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let keep_f = dir.join("keep.txt");
        fs::write(dir.join("aaa.jpg"), b"x").unwrap();
        fs::write(dir.join("bbb.jpg"), b"y").unwrap();
        fs::write(dir.join(".tmp.jpg"), b"z").unwrap();
        fs::write(&keep_f, "aaa.jpg\n").unwrap();

        run_prune_thumbs(&dir, &keep_f, 0).unwrap();
        assert!(dir.join("aaa.jpg").is_file());
        assert!(!dir.join("bbb.jpg").exists());
        assert!(dir.join(".tmp.jpg").is_file());

        let _ = fs::remove_dir_all(&dir);
    }
}
