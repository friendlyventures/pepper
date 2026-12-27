if (process.platform === 'win32') {
  require('node:child_process').execFileSync('cmd.exe', ['/d', '/c', 'build.cmd'], {
    cwd: __dirname, stdio: 'inherit',
  });
}
