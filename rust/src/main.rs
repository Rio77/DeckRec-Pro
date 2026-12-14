//! deckrec-core — Native Rust companion binary for DeckRec Pro.
//!
//! Subcommands:
//!   --version
//!   copy-verify <src> <dst_tmp>
//!   prune-thumbs <cache_dir> <keep_list_file> [min_age_sec]
//!   hotkey-daemon [--back-button L4|L5|R4|R5|NONE] [--debounce-ms 750]

mod copy_verify;
mod hotkey;
mod prune;
mod sha256;

use std::env;
use std::path::PathBuf;
use std::process;

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    if args.is_empty() {
        eprintln!("Usage: deckrec-core <copy-verify|prune-thumbs|hotkey-daemon|--version>");
        process::exit(2);
    }

    let result = match args[0].as_str() {
        "--version" | "-V" => {
            println!("deckrec-core {}", env!("CARGO_PKG_VERSION"));
            Ok(())
        }
        "copy-verify" => {
            if args.len() < 3 {
                Err("Usage: deckrec-core copy-verify <src> <dst_tmp>".to_string())
            } else {
                copy_verify::run_copy_verify(&PathBuf::from(&args[1]), &PathBuf::from(&args[2]))
            }
        }
        "prune-thumbs" => {
            if args.len() < 3 {
                Err("Usage: deckrec-core prune-thumbs <cache_dir> <keep_list_file> [min_age_sec]".to_string())
            } else {
                let min_age = args
                    .get(3)
                    .and_then(|s| s.parse::<u64>().ok())
                    .unwrap_or(300);
                prune::run_prune_thumbs(
                    &PathBuf::from(&args[1]),
                    &PathBuf::from(&args[2]),
                    min_age,
                )
            }
        }
        "hotkey-daemon" => {
            let mut btn = None;
            let mut debounce_ms: u64 = 750;
            let mut i = 1;
            while i < args.len() {
                match args[i].as_str() {
                    "--back-button" if i + 1 < args.len() => {
                        btn = hotkey::BackButton::parse(&args[i + 1]);
                        i += 2;
                    }
                    "--debounce-ms" if i + 1 < args.len() => {
                        debounce_ms = args[i + 1].parse::<u64>().unwrap_or(750);
                        i += 2;
                    }
                    _ => i += 1,
                }
            }
            hotkey::run_hotkey_daemon(btn, debounce_ms)
        }
        other => Err(format!("Unknown subcommand: {other}")),
    };

    if let Err(err) = result {
        eprintln!("{err}");
        process::exit(1);
    }
}
