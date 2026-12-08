# CodeLens — C++ Execution & Tracing

C++17 programs compile and execute inside an isolated **Judge0-compatible GCC sandbox** (`JUDGE0_URL`) via `server/execution.js`.

---

## 1. Runtime & Compilation Settings
- **Judge0 Language ID**: `105` (`language: "cpp"`)
- **Compiler**: GCC 14 (`-std=c++17`, compiled as `main.cpp`)
- **Endpoint**: `POST /api/v1/execution` (alias `POST /api/execution`)
- **Entrypoint**: Standard `int main() { ... }` reading optional `stdin` (`≤ 10 KB`) via `std::cin`.
- **Resource Limits**: `30 KB` max source, `5s` CPU time, `8s` wall time, `128 MB` memory (`128000 KB`), `64 MB` stack, `60,000`-character output cap.

---

## 2. `#include <codelens.hpp>` Expansion & `codelens::` Namespace

When `mode === "trace"`, `#include <codelens.hpp>` / `"codelens.hpp"`, or `codelens::*` containers appear in C++ code, `prepareSourceForExecution()` injects `server/headers/codelens.hpp` directly into the submission and inserts:
```cpp
#line 1 "main.cpp"
```
right above user code so GCC compiler diagnostics report exact user source line numbers.

### Instrumented `codelens` Containers (`server/headers/codelens.hpp`)
- `codelens::queue<T>` (FIFO push/pop)
- `codelens::stack<T>` (LIFO push/pop)
- `codelens::vector<T>`, `codelens::map<K, V>`
- `codelens::linked_list<T>`, `codelens::priority_queue<T>`
- `codelens::tree_node<T>` / `codelens::tree_tracker`, `codelens::graph`

Each mutation serializes JSON via `TraceEmitter::instance().emitEvent(...)` on `__CODELENS_EVENT__` lines, preserving clean `std::cout` output alongside trace snapshots.

---

## 3. Compiler & Runtime Diagnostics
- Syntax and template errors from `main.cpp:<line>:<col>: error:` are parsed by `parseExecutionDiagnostic()` and displayed inline in the Studio diagnostics panel with exact line/column numbers.
- If `g++` fails to compile, execution never runs and no synthetic execution trace is produced.
