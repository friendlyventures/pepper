// Build only. The isolated preload and main process both consume this fixed
// catalogue. No SQL supplied at runtime crosses the IPC boundary.
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const kinds = { execSync: 'exec', runSync: 'run', getFirstSync: 'rows', getAllSync: 'rows' };
const catalog = { exec: ['BEGIN IMMEDIATE', 'COMMIT', 'ROLLBACK'], run: [], rows: [] };
for (const name of ['mailbox.ts', 'unreadStore.ts', 'sharedIndex.ts', 'searchIndex.ts', 'appearance.ts', 'showTimestamps.ts', 'usePepperNews.ts']) {
  const source = fs.readFileSync(path.resolve(__dirname, '../../../../mobile', name), 'utf8');
  const file = ts.createSourceFile(name, source, ts.ScriptTarget.Latest);
  function visit(node) {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const { expression, name } = node.expression;
      if (ts.isIdentifier(expression) && expression.text === 'db' && name.text !== 'withTransactionSync') {
        const kind = kinds[name.text];
        const sql = node.arguments[0];
        if (!kind || !sql || !ts.isStringLiteralLike(sql)) {
          const { line } = file.getLineAndCharacterOfPosition(node.getStart(file));
          throw new Error(`${file.fileName}:${line + 1}: Only static mailbox statements are supported`);
        }
        if (!catalog[kind].includes(sql.text)) catalog[kind].push(sql.text);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
}

fs.writeFileSync(path.resolve(__dirname, '../../electron/statements.json'), JSON.stringify(catalog));
