// Enforce explicit dependency directions for the modules that decide what gets sent.
import ts from 'typescript';
import { readFileSync } from 'node:fs';

const allowed = {
  model: ['node:crypto'],
  digest: ['./model.js'],
  delivery: ['./config.js', './digest.js', './discord.js', './http.js', './model.js'],
  demo: ['./model.js', './discord.js'],
};
for (const [name, imports] of Object.entries(allowed)) {
  const path = 'src/' + name + '.ts';
  const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest);
  function check(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const specifier = node.moduleSpecifier;
      if (specifier && !imports.includes(specifier.text))
        throw new Error(path + ' cannot import ' + specifier.text);
    }
    if (
      ts.isCallExpression(node) &&
      ['require', 'import', 'fetch'].includes(node.expression.getText(source))
    )
      throw new Error(path + ' cannot use ' + node.expression.getText(source));
    ts.forEachChild(node, check);
  }
  check(source);
}
