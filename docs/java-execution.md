# CodeLens — Java Code Execution & Tracing

Java programs compile and execute inside an isolated **Judge0-compatible OpenJDK sandbox** (`JUDGE0_URL`) via `server/execution.js`.

---

## 1. Runtime & Source Conventions
- **Judge0 Language ID**: `91` (`language: "java"`)
- **Runtime**: OpenJDK 17 (`Main.java`)
- **Endpoint**: `POST /api/v1/execution` (alias `POST /api/execution`)
- **Entrypoint**: Define `public class Main { public static void main(String[] args) { ... } }`. `Scanner` reads synchronous `stdin` (`≤ 10 KB`).
- **Resource Limits**: `30 KB` max source, `5s` CPU time, `8s` wall time, `128 MB` memory, `60,000`-character output cap.

---

## 2. Automatic Source Instrumentation & `CodeLensTrace.java`

When `mode === "trace"` or user code references `CodeLens*` / `TreeNode` wrappers, `prepareSourceForExecution()`:
1. Prepends `import java.util.*;` if the user file has no `import` statement (tracked as `headerLineOffset = 1`).
2. In `trace` mode, runs `instrumentJavaSource(source)` while preserving original line counts to track:
   - Static method calls & return values (`CodeLensTraceEmitter.methodEnter` / `methodExit`)
   - Collection instantiations (`ArrayList`, `ArrayDeque`, `LinkedList`, `HashMap`, `HashSet`, `Stack`, `PriorityQueue` → `CodeLens*` wrappers)
   - Tree node construction, `.left`/`.right` links, and traversal (`CodeLensTreeTracker`)
   - Primitive variables (`int`, `double`, `long`, `boolean`, `float`) and array mutations (`CodeLensArray`)
3. Appends `server/headers/CodeLensTrace.java` (`CodeLensTraceEmitter`, `CodeLensQueue`, `CodeLensStack`, `CodeLensList`, `CodeLensMap`, `CodeLensTreeTracker`, `CodeLensGraphTracker`, `CodeLensLinkedListTracker`, `CodeLensPriorityQueue`) below `// --- CodeLens Runtime Instrumentation ---`.

---

## 3. Compiler & Runtime Diagnostics
- Compilation errors (`javac` diagnostics referencing `Main.java:<line>:<col>: error: ...`) prevent execution completely and return `compileOutput` + structured diagnostic location adjusted by `lineOffset`.
- Runtime exceptions (`at Main.<method>(Main.java:<line>)`) map cleanly back to user source lines in Studio without exposing injected helper internals.
