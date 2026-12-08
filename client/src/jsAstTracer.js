/**
 * Authentic Acorn AST-based JavaScript Execution, Call Stack & Logical Heap Tracer
 * Safely instruments user functions, loops, variables, array mutations, and return values
 * inside an isolated Function execution without fabricating memory addresses or runtime results.
 */
import * as acorn from 'acorn';

function serializeSafe(value, heapRegistry, seen = new WeakMap(), depth = 0) {
  if (depth > 3) return '[Nested]';
  if (value === null) return null;
  if (value === undefined) return 'undefined';
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'string') return value.length > 120 ? `${value.slice(0, 120)}...` : value;
  if (typeof value === 'function') return `[fn ${value.name || 'anonymous'}]`;

  if (typeof value === 'object') {
    if (seen.has(value)) {
      return `-> Heap[${seen.get(value)}]`;
    }
    let heapId = heapRegistry.refMap.get(value);
    if (!heapId) {
      heapId = `Heap#${++heapRegistry.counter}`;
      heapRegistry.refMap.set(value, heapId);
      heapRegistry.allocations.push({ id: heapId, type: Array.isArray(value) ? 'Array' : 'Object' });
    }
    seen.set(value, heapId);

    const isArr = Array.isArray(value);
    const snapshot = isArr
      ? value.slice(0, 32).map(item => serializeSafe(item, heapRegistry, seen, depth + 1))
      : Object.fromEntries(
          Object.entries(value)
            .slice(0, 20)
            .map(([k, v]) => [k, serializeSafe(v, heapRegistry, seen, depth + 1)])
        );

    heapRegistry.objects.set(heapId, {
      id: heapId,
      type: isArr ? 'Array' : (value.constructor?.name || 'Object'),
      size: isArr ? value.length : Object.keys(value).length,
      value: snapshot
    });

    return snapshot;
  }
  return String(value);
}

function makeIndentSplices(code, ast) {
  const patches = [];
  const fnStack = [];

  const pushPatch = (start, end, text) => patches.push({ start, end, text });

  const extractVarNames = (node) => {
    const names = [];
    if (!node) return names;
    if (node.type === 'Identifier') names.push(node.name);
    else if (node.type === 'VariableDeclaration') {
      for (const decl of node.declarations) {
        if (decl.id?.type === 'Identifier') names.push(decl.id.name);
      }
    }
    return names;
  };

  function visitStatement(node, declaredInScope) {
    if (!node) return;
    const line = node.loc?.start?.line || 1;

    if (node.type === 'FunctionDeclaration' && node.id?.name && node.body?.type === 'BlockStatement') {
      const fnName = node.id.name;
      const paramNames = node.params
        .map(p => (p.type === 'Identifier' ? p.name : (p.type === 'AssignmentPattern' && p.left?.type === 'Identifier' ? p.left.name : null)))
        .filter(Boolean);
      const localSet = new Set(paramNames);
      const bodyStart = node.body.start + 1;
      const bodyEnd = node.body.end - 1;
      const argsObj = paramNames.map(n => `${JSON.stringify(n)}: ${n}`).join(', ');

      pushPatch(bodyStart, bodyStart, `\n__clEnter(${JSON.stringify(fnName)}, ${line}, { ${argsObj} });\ntry {\n`);
      visitBlock(node.body, localSet);
      pushPatch(bodyEnd, bodyEnd, `\n} finally { __clExit(${JSON.stringify(fnName)}, ${node.loc?.end?.line || line}); }\n`);
      return;
    }

    if (node.type === 'ReturnStatement') {
      if (node.argument) {
        const argCode = code.slice(node.argument.start, node.argument.end);
        pushPatch(
          node.start,
          node.end,
          `return __clReturn(${JSON.stringify(fnStack.at(-1) || 'fn')}, ${line}, (${argCode}));`
        );
      } else {
        pushPatch(node.start, node.end, `return __clReturn(${JSON.stringify(fnStack.at(-1) || 'fn')}, ${line}, undefined);`);
      }
      return;
    }

    if (node.type === 'BlockStatement') {
      visitBlock(node, declaredInScope);
      return;
    }

    if (node.type === 'IfStatement') {
      visitStatement(node.consequent, new Set(declaredInScope));
      if (node.alternate) visitStatement(node.alternate, new Set(declaredInScope));
      const varsSnapshot = [...declaredInScope].map(n => `${JSON.stringify(n)}: (typeof ${n} !== 'undefined' ? ${n} : undefined)`).join(', ');
      pushPatch(node.start, node.start, `__clStep(${line}, 'compare', ${JSON.stringify(code.slice(node.test.start, node.test.end))}, () => ({ ${varsSnapshot} }));\n`);
      return;
    }

    if (node.type === 'ForStatement' || node.type === 'WhileStatement' || node.type === 'ForOfStatement') {
      const loopScope = new Set(declaredInScope);
      for (const n of extractVarNames(node.init || node.left)) loopScope.add(n);
      const varsSnapshot = [...loopScope].map(n => `${JSON.stringify(n)}: (typeof ${n} !== 'undefined' ? ${n} : undefined)`).join(', ');
      if (node.body?.type === 'BlockStatement') {
        pushPatch(node.body.start + 1, node.body.start + 1, `\n__clStep(${line}, 'loop', ${JSON.stringify(code.slice(node.start, Math.min(node.end, node.start + 60)).split('\n')[0])}, () => ({ ${varsSnapshot} }));\n`);
        visitBlock(node.body, loopScope);
      }
      return;
    }

    if (node.type === 'VariableDeclaration') {
      for (const decl of node.declarations) {
        if (decl.id?.type === 'Identifier') declaredInScope.add(decl.id.name);
      }
    }

    if (node.type === 'VariableDeclaration' || node.type === 'ExpressionStatement') {
      const varsSnapshot = [...declaredInScope].map(n => `${JSON.stringify(n)}: (typeof ${n} !== 'undefined' ? ${n} : undefined)`).join(', ');
      const stmtPreview = code.slice(node.start, Math.min(node.end, node.start + 70)).replace(/\s+/g, ' ');
      const kind = node.type === 'ExpressionStatement' && node.expression?.type === 'AssignmentExpression' ? 'assign' : 'step';
      pushPatch(node.end, node.end, `\n__clStep(${line}, ${JSON.stringify(kind)}, ${JSON.stringify(stmtPreview)}, () => ({ ${varsSnapshot} }));\n`);
    }
  }

  function visitBlock(block, scopeVars) {
    if (!block?.body) return;
    const localScope = new Set(scopeVars);
    for (const stmt of block.body) {
      if (stmt.type === 'FunctionDeclaration' && stmt.id?.name) {
        fnStack.push(stmt.id.name);
        visitStatement(stmt, localScope);
        fnStack.pop();
      } else {
        visitStatement(stmt, localScope);
      }
    }
  }

  const rootScope = new Set();
