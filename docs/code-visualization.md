# CodeLens — Code Visualization Engine

CodeLens's visualization engine transforms runtime execution events and AST trace frames into interactive, step-by-step reversible visual states across two surfaces:
- **Algorithms Console (`#algorithms`, `client/src/pages/Algorithms.jsx`)**: Standalone interactive visualizations.
- **Studio Workspace (`#studio`, `client/src/pages/StudioWorkspace.jsx`)**: Code-driven execution traces synced to editor lines.

---

## 1. End-to-End Hybrid Tracing Pipeline

1. **Source Preparation (`server/execution.js`)**:
   - **JavaScript**: Client-side AST interpreter (`client/src/tracer.js`) steps through variables, call stacks, loops, and array operations, or Judge0 Node.js executes user scripts.
   - **Python / Java / C++**: Injects language instrumentation (`codelens.py`, `CodeLensTrace.java`, `codelens.hpp`) on trace runs (`mode: "trace"`) or when CodeLens wrappers are imported.
2. **Wire Protocol Separation (`client/src/reconstruction.js`)**:
   - Runtimes emit JSON trace events prefixed with `__CODELENS_EVENT__` (or delimited between `__CODELENS_TRACE_START__` and `__CODELENS_TRACE_END__`).
   - `extractTraceFromOutput(stdout)` cleanly separates `cleanStdout` (program output shown to the user) from structured `traceEvents`.
3. **Deterministic State Reconstruction (`reconstructStateAtStep`)**:
   - Normalizes steps across forward/backward playback so stepping backwards in Studio displays the exact container snapshot, active element highlight, call stack, and source line (`line`) at that moment.

---

## 2. Supported Data Structures & Plan Gating

| Structure | Representation | Plan Availability |
|---|---|---|
| **Arrays (1D & 2D)** | Indexed cell grid, active index highlights, value swap/mutation markers | **Free & Pro** |
| **Stacks (LIFO)** | Vertical stack container with `Top` pointer and push/pop states | **Pro** (and Studio traces) |
| **Queues / Deques (FIFO)** | Horizontal pipeline with `Front` / `Rear` pointers | **Pro** |
| **Linked Lists** | Node blocks with directional arrows (Singly `→`, Doubly `⇄`, Circular `⟲`) | **Pro** |
| **Binary Trees & BSTs** | Hierarchical node-link SVG using object identity (`System.identityHashCode`, `id()`, pointer address) to support duplicate node values, traversal breadcrumb ribbon, zoom/fit controls | **Pro** |
| **Heaps / Priority Queues** | Dual synchronized view: level-order binary tree SVG + 1D heap array (`2i+1`, `2i+2`) | **Pro** |
| **Graphs** | Directed, undirected, weighted, cyclic, and disconnected graphs rendered in dual SVG network + adjacency view | **Pro** |
| **Hash Maps & Sets** | Bucket cards and distinct membership collections | **Studio trace** |

---

## 3. Correctness Guarantees
- **No Fake Traces on Failure**: Compilation errors or syntax errors halt before execution (`hasTrace: false`) and return empty trace state (`createEmptyTrace`) alongside exact compiler diagnostics.
- **Stdout Integrity**: User console output is never polluted by internal `__CODELENS_EVENT__` frames.
