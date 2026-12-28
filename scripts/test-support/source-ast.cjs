const fs = require('node:fs');
const ts = require('typescript');

function readTsx(file) {
  return ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
}

function findNode(node, predicate) {
  if (predicate(node)) return node;
  return ts.forEachChild(node, child => findNode(child, predicate));
}

function findHookOptions(source, hook, requiredKeys) {
  const call = findNode(source, node =>
    ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === hook);
  const options = call?.arguments[0];
  if (!options || !ts.isObjectLiteralExpression(options)) return false;
  const keys = new Set(options.properties.map(property => property.name?.getText(source)));
  return requiredKeys.every(key => keys.has(key));
}

module.exports = { findHookOptions, findNode, readTsx };
