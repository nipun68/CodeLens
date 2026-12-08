# CodeLens — Python Code Execution & Tracing

Python execution in CodeLens uses an isolated **Judge0-compatible sandbox** (`JUDGE0_URL`), ensuring untrusted user code never executes inside the Node.js API server.

---

## 1. Runtime & API Contract
- **Judge0 Language ID**: `109` (`language: "python"`)
- **Runtime**: Python 3.13 (`Python 3.11.2+` compatible, `EXECUTION_TIMEOUT_MS` default `45000ms`)
- **Endpoint**: `POST /api/v1/execution` (alias `POST /api/execution`)
- **Sandbox Caps**:
  - Max source: `30,000` characters (`30 KB`)
  - Max `stdin`: `10,000` characters (`10 KB`)
  - Max output: `60,000` characters
  - Judge0 resource limits: `5s` CPU, `8s` wall time, `128 MB` memory (`128000 KB`), `64 MB` stack, `1024 KB` file limit

---

## 2. Standard Execution vs. Instrumented Tracing

When running in **Trace mode** (`mode: "trace"`) or when user code references CodeLens Python tracing helpers (`import codelens`, `from codelens import ...`, or `CodeLens*` classes), `prepareSourceForExecution()` in `server/execution.js` automatically injects `server/headers/codelens.py` before submitting to Judge0 and strips `import codelens` lines (replacing them with `# [CodeLens Instrumentation Active]`).

### Available Python Tracing Wrappers (`server/headers/codelens.py`)
- `CodeLensQueue` (FIFO queue — tracks `append`, `push`, `popleft`, `pop`)
- `CodeLensStack` (LIFO stack — tracks `push`, `append`, `pop`)
- `CodeLensList`, `CodeLensMap`, `CodeLensTreeNode`, `CodeLensGraph`, `CodeLensLinkedList`, `CodeLensHeap` / `CodeLensPriorityQueue`

Events are written to `stdout` prefixed with `__CODELENS_EVENT__` JSON records, separated cleanly from user `print()` output by `extractTraceFromOutput()`.

---

## 3. Diagnostic Line Mapping & Error Handling
- `parseExecutionDiagnostic()` inspects Python `stderr` for syntax errors (`SyntaxError`, `IndentationError`, `TabError`) and runtime exceptions (`ZeroDivisionError`, `IndexError`, etc.).
- Because `codelens.py` is prepended above user source when instrumentation is active, `parseExecutionDiagnostic()` automatically subtracts `headerLineOffset` so reported line and caret column numbers match the user's editor lines in Studio.
- If `JUDGE0_URL` is missing or unreachable, CodeLens returns HTTP `503` / `502` explicitly rather than simulating Python output.
