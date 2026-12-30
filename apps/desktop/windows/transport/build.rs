use std::{env, path::PathBuf, process::Command};

fn main() {
    if env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("linux")
        || env::var_os("CARGO_FEATURE_LINUX_AUDIO").is_none()
    {
        return;
    }
    println!("cargo:rerun-if-changed=src/linux/pulse.c");
    println!("cargo:rerun-if-env-changed=CC");
    println!("cargo:rerun-if-env-changed=AR");
    let dir = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    let obj = dir.join("pulse.o");
    let cc = env::var_os("CC").unwrap_or_else(|| "cc".into());
    let ar = env::var_os("AR").unwrap_or_else(|| "ar".into());
    assert!(
        Command::new(cc)
            .args([
                "-std=gnu11",
                "-O2",
                "-Wall",
                "-Wextra",
                "-Werror",
                "-fPIC",
                "-fstack-protector-strong",
                "-D_FORTIFY_SOURCE=2",
                "-c",
                "src/linux/pulse.c",
                "-o"
            ])
            .arg(&obj)
            .status()
            .unwrap()
            .success(),
        "Install libpulse-dev before building Pepper for Linux"
    );
    assert!(
        Command::new(ar)
            .arg("crs")
            .arg(dir.join("libpepper_pcm.a"))
            .arg(obj)
            .status()
            .unwrap()
            .success()
    );
    println!("cargo:rustc-link-search=native={}", dir.display());
    println!("cargo:rustc-link-lib=static=pepper_pcm");
    println!("cargo:rustc-link-lib=pulse");
}
