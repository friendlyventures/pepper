import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const folder = new URL('../.github/workflows/', import.meta.url);
export function checkWorkflow(file, source) {
  const errors = [];
  for (const [index, line] of source.split('\n').entries()) {
    const action = /^\s*-?\s*uses:\s*([^\s#]+)/.exec(line)?.[1];
    if (action && !/@[0-9a-f]{40}$/.test(action)) {
      errors.push(`${file}:${index + 1}: pin ${action} to a commit SHA`);
    }
  }
  if (file === 'ios.yml' && /^  push:/m.test(source)) {
    errors.push('ios.yml: signed build workflow must remain manual on the self-hosted Mac');
  }
  if (file === 'security-ci.yml' && /self-hosted/.test(source.replace(/^\s*#.*$/gm, ''))) {
    errors.push('security-ci.yml: untrusted pull requests must use GitHub-hosted runners');
  }
  if (file === 'security-ci.yml') {
    if (/^\s*cache-mode:\s*write\s*$/m.test(source.replace(/^\s*#.*$/gm, ''))) {
      errors.push('security-ci.yml: untrusted runs must not have workflow cache write access');
    }
    const steps = source.split(/(?=^      - (?:uses|name|if):)/m);
    for (const step of steps.filter(item => /^      - uses: actions\/cache\/save@/m.test(item))) {
      const condition = /^        if: >-\n((?:          .+\n)+)/m.exec(step)?.[1] ?? '';
      const required = [
        "github.repository == 'friendlyventures/pepper'",
        "github.repository == 'friendlyventures/pepper-source'",
        "github.ref == 'refs/heads/main'",
        "github.event_name == 'push'",
        "github.event_name == 'schedule'",
      ];
      if (!required.every(part => condition.includes(part))) {
        errors.push('security-ci.yml: native cache saves must be limited to trusted main push or schedule');
      }
    }
  }
  if (file === 'public-source-export.yml') {
    const jobGuard = /^  export:\n    if: >-\n((?:^      .*\n)+)/m.exec(source)?.[1] ?? '';
    if (!jobGuard.includes("github.repository == 'friendlyventures/pepper'") ||
        !jobGuard.includes("github.ref == 'refs/heads/main'") ||
        !jobGuard.includes('vars.PEPPER_REPOSITORY_ID == github.repository_id')) {
      errors.push('public-source-export.yml: snapshot artifacts must come from protected private main');
    }
  }
  return errors;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const errors = readdirSync(folder)
    .filter(name => /\.ya?ml$/.test(name))
    .flatMap(file => checkWorkflow(file, readFileSync(new URL(file, folder), 'utf8')));
  if (errors.length) {
    console.error(errors.join('\n'));
    process.exitCode = 1;
  } else {
    console.log('Workflow security policy passed');
  }
}
