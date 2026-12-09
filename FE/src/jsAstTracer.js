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
  for (const stmt of ast.body) {
    if (stmt.type === 'FunctionDeclaration' && stmt.id?.name) {
      fnStack.push(stmt.id.name);
      visitStatement(stmt, rootScope);
      fnStack.pop();
    } else {
      visitStatement(stmt, rootScope);
    }
  }

  patches.sort((a, b) => b.start - a.start || b.end - a.end);
  let instrumented = code;
  for (const p of patches) {
    instrumented = instrumented.slice(0, p.start) + p.text + instrumented.slice(p.end);
  }
  return instrumented;
}

export function traceWithJsAst(code, { maxSteps = 800 } = {}) {
  const ast = acorn.parse(code, { ecmaVersion: 2024, sourceType: 'script', locations: true });
  const instrumentedCode = makeIndentSplices(code, ast);

  const steps = [];
  const stdoutLogs = [];
  const stderrLogs = [];
  const heapRegistry = {
    counter: 0,
    refMap: new WeakMap(),
    objects: new Map(),
    allocations: []
  };
  const callStack = [{ name: 'main', args: {}, locals: {}, line: 1, status: 'active' }];
  let abortedForStepLimit = false;

  const customConsole = {
    log: (...args) => stdoutLogs.push(args.map(a => (typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' ')),
    error: (...args) => stderrLogs.push(args.map(a => (typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' ')),
    warn: (...args) => stdoutLogs.push('[warn] ' + args.map(a => (typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' ')),
    info: (...args) => stdoutLogs.push(args.map(a => (typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' '))
  };

  const captureSnapshot = (line, type, statement, varsObj, retVal = undefined) => {
    if (steps.length >= maxSteps) {
      abortedForStepLimit = true;
      throw Object.assign(new Error(`Trace step cap (${maxSteps}) reached.`), { __clLimit: true });
    }
    const serializedVars = {};
    for (const [k, v] of Object.entries(varsObj || {})) {
      serializedVars[k] = serializeSafe(v, heapRegistry);
    }
    if (callStack.length > 0) {
      callStack[callStack.length - 1].locals = serializedVars;
      callStack[callStack.length - 1].line = line;
    }

    const framesSnapshot = callStack.map((fr, idx) => ({
      name: fr.name,
      args: fr.args,
      locals: fr.locals,
      line: fr.line,
      status: idx === callStack.length - 1 ? (type === 'method_exit' ? 'returning' : 'active') : 'waiting',
      ...(idx === callStack.length - 1 && type === 'method_exit' ? { returnValue: retVal } : {})
    }));

    const callLabels = framesSnapshot.map(fr => {
      const argEntries = Object.entries(fr.args || {});
      return argEntries.length
        ? `${fr.name}(${argEntries.map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(', ')})`
        : `${fr.name}()`;
    });

    const heapObjects = Array.from(heapRegistry.objects.values());

    // Bind main array variable as visual array data structure if present so Stepper & Algorithm tab stay synchronized
    const primaryArrEntry = Object.entries(serializedVars).find(([, v]) => Array.isArray(v));

    steps.push({
      step: steps.length + 1,
      line,
      sourceLine: line,
      type,
      statement,
      functionName: callStack.at(-1)?.name || 'main',
      variables: serializedVars,
      ...(primaryArrEntry
        ? {
            dataStructureId: primaryArrEntry[0],
            dataStructureType: 'vector',
            stateSnapshot: JSON.parse(JSON.stringify(primaryArrEntry[1])),
            operation: type
          }
        : {}),
      output: stdoutLogs.join('\n'),
      callStack: callLabels,
      stackFrames: framesSnapshot,
      stackAccuracy: 'ast_runtime_instrumentation',
      memory: {
        model: 'js_managed_logical_heap',
        accuracy: 'logical_reference_ids',
        heapObjects,
        recentAllocations: heapRegistry.allocations.slice(-6)
      },
      description:
        type === 'method_enter'
          ? `Entered ${callStack.at(-1)?.name} at line ${line}`
          : type === 'method_exit'
            ? `Returned ${JSON.stringify(retVal)} from ${callStack.at(-1)?.name}`
            : `Line ${line}: ${statement}`
    });
  };

  const __clEnter = (name, line, args) => {
    const safeArgs = {};
    for (const [k, v] of Object.entries(args || {})) {
      safeArgs[k] = serializeSafe(v, heapRegistry);
    }
    callStack.push({ name, args: safeArgs, locals: safeArgs, line, status: 'active' });
    captureSnapshot(line, 'method_enter', `${name}(...)`, safeArgs);
  };

  const __clReturn = (name, line, val) => {
    const safeVal = serializeSafe(val, heapRegistry);
    captureSnapshot(line, 'method_exit', `return ${JSON.stringify(safeVal)}`, callStack.at(-1)?.locals || {}, safeVal);
    return val;
  };

  const __clExit = () => {
    if (callStack.length > 1) callStack.pop();
  };

  const __clStep = (line, type, stmt, getVars) => {
    let vars = {};
    try {
      vars = getVars();
    } catch {}
    captureSnapshot(line, type, stmt, vars);
  };

  try {
    const runner = new Function('console', '__clEnter', '__clReturn', '__clExit', '__clStep', instrumentedCode);
    runner(customConsole, __clEnter, __clReturn, __clExit, __clStep);
  } catch (err) {
    if (!err?.__clLimit) {
      throw err;
    }
  }

  return {
    steps,
    stdout: stdoutLogs.join('\n'),
    stderr: stderrLogs.join('\n'),
    truncated: abortedForStepLimit
  };
}
