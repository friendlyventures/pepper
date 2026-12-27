"""Exercise requestAnimationFrame in the built macOS runtime before signing."""
import os
from pathlib import Path
import re
import subprocess
import tempfile


def run(*args):
    subprocess.run(args, check=True)


def check():
    with tempfile.TemporaryDirectory() as tmp:
        # The production bundle, signature, updater and user account are never used.
        app = Path(tmp) / "FrameProbe.app"
        run("ditto", "build/Build/Products/Release/Pepper.app", app)
        contents = app / "Contents"
        info = contents / "Info.plist"
        run("plutil", "-replace", "CFBundleIdentifier", "-string", "com.friendlyventures.frameprobe", info)
        run("plutil", "-insert", "LSBackgroundOnly", "-bool", "true", info)
        run("plutil", "-remove", "SUPublicEDKey", info)
        run("node_modules/.bin/react-native", "bundle", "--platform", "macos", "--dev", "false",
            "--entry-file", "scripts/frame-probe.js", "--bundle-output", contents / "Resources/main.jsbundle")
        run("codesign", "-fs", "-", "--deep", app)
        env = dict(os.environ, HOME=tmp, CFFIXED_USER_HOME=tmp, OS_ACTIVITY_DT_MODE="YES")
        with subprocess.Popen([contents / "MacOS/Pepper"], env=env, stdout=subprocess.PIPE,
                              stderr=subprocess.STDOUT) as process:
            try:
                output, _ = process.communicate(timeout=6)
            except subprocess.TimeoutExpired:
                process.kill()
                output, _ = process.communicate()
            else:
                raise SystemExit(f"Frame probe exited early ({process.returncode})")
        result = re.search(rb"PepperFrameRate=(\d+)", output)
        if not result:
            raise SystemExit("No frame callbacks reported by the macOS runtime")
        rate = int(result[1])
        print(f"Single animation loop delivered {rate} callbacks/second")
        # Allow high-refresh displays and the 4 Hz display-sleep fallback.
        # The broken background scheduler delivers thousands per second.
        if not 0 < rate <= 500:
            raise SystemExit("Unexpected macOS animation pacing")


if __name__ == "__main__":
    check()
