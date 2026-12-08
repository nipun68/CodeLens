# CodeLens Python Runtime Tracing Module
import sys
import json
import atexit
from collections import deque

class _TraceEmitter:
    _instance = None

    def __init__(self):
        self.step = 0

    @classmethod
    def instance(cls):
        if cls._instance is None:
            cls._instance = _TraceEmitter()
        return cls._instance

    def emit(self, line, event_type, ds_id, ds_type, op, val, snapshot, desc):
        self.step += 1
        event = {
            "step": self.step,
            "line": line or 1,
            "type": event_type,
            "dsId": ds_id,
            "dsType": ds_type,
            "op": op,
            "val": val,
            "snapshot": snapshot,
            "desc": desc
        }
        sys.stdout.write("\n__CODELENS_EVENT__" + json.dumps(event) + "\n")
        sys.stdout.flush()

_emitter = _TraceEmitter.instance()

class CodeLensQueue:
    def __init__(self, name="q", line=1):
        self._name = name
        self._deque = deque()
        _emitter.emit(line, "init", self._name, "queue", "init", None, [], f"Initialized empty queue {self._name}")

    def append(self, item, line=1):
        self._deque.append(item)
        _emitter.emit(line, "operation", self._name, "queue", "push", item, list(self._deque), f"{self._name}.append({item}) -> front is {self._deque[0]}")

    def push(self, item, line=1):
        self.append(item, line)

    def popleft(self, line=1):
        if not self._deque:
            return None
        val = self._deque.popleft()
        _emitter.emit(line, "operation", self._name, "queue", "pop", val, list(self._deque), f"{self._name}.popleft() removed {val}")
        return val

    def pop(self, line=1):
        return self.popleft(line)

    def front(self):
        return self._deque[0] if self._deque else None

    def __len__(self):
        return len(self._deque)

    def __bool__(self):
        return bool(self._deque)

    def __repr__(self):
        return repr(list(self._deque))

class CodeLensStack:
    def __init__(self, name="s", line=1):
        self._name = name
        self._list = []
        _emitter.emit(line, "init", self._name, "stack", "init", None, [], f"Initialized empty stack {self._name}")

    def push(self, item, line=1):
        self._list.append(item)
        _emitter.emit(line, "operation", self._name, "stack", "push", item, list(self._list), f"{self._name}.push({item}) -> top is {item}")

    def append(self, item, line=1):
        self.push(item, line)

    def pop(self, line=1):
        if not self._list:
            return None
        val = self._list.pop()
        _emitter.emit(line, "operation", self._name, "stack", "pop", val, list(self._list), f"{self._name}.pop() removed {val} from top")
        return val

    def top(self):
        return self._list[-1] if self._list else None

    def peek(self):
        return self.top()

    def __len__(self):
        return len(self._list)

    def __bool__(self):
        return bool(self._list)

    def __repr__(self):
        return repr(self._list)

class CodeLensList(list):
    def __init__(self, items=None, name="nums", line=1):
        super().__init__(items or [])
        self._name = name
        _emitter.emit(line, "init", self._name, "vector", "init", None, list(self), f"Initialized list {self._name} with {len(self)} elements")

    def append(self, item, line=1):
        super().append(item)
        _emitter.emit(line, "operation", self._name, "vector", "push", item, list(self), f"{self._name}.append({item})")

    def pop(self, index=-1, line=1):
        val = super().pop(index)
        _emitter.emit(line, "operation", self._name, "vector", "pop", val, list(self), f"{self._name}.pop() removed {val}")
        return val

    def __setitem__(self, key, value):
        super().__setitem__(key, value)
        _emitter.emit(1, "operation", self._name, "vector", "set", {"index": key, "value": value}, list(self), f"{self._name}[{key}] = {value}")

class CodeLensMap(dict):
    def __init__(self, initial=None, name="m", line=1):
        super().__init__(initial or {})
        self._name = name
        _emitter.emit(line, "init", self._name, "map", "init", None, dict(self), f"Initialized map {self._name}")

    def __setitem__(self, key, value):
        super().__setitem__(key, value)
        _emitter.emit(1, "operation", self._name, "map", "set", {"key": key, "value": value}, dict(self), f"{self._name}[{key}] = {value}")

    def pop(self, key, *args):
        val = super().pop(key, *args)
        _emitter.emit(1, "operation", self._name, "map", "erase", key, dict(self), f"{self._name}.pop({key})")
        return val

class CodeLensTreeNode:
    def __init__(self, val, left=None, right=None, name="tree"):
        self.val = val
        self.left = left
        self.right = right
        self._name = name
        self.emit("init", f"Created node {val}")

    def emit(self, op="update", desc="Tree updated", current=None, visited=None, traversal=None):
        nodes = {}
        def walk(n):
            if not n:
                return None
            nid = f"n_{id(n)}"
            lid = walk(n.left)
            rid = walk(n.right)
            nodes[nid] = {
                "id": nid,
                "val": n.val,
                "leftId": lid,
                "rightId": rid
            }
            return nid
        root_id = walk(self)
        v_ids = [f"n_{id(v)}" for v in (visited or [])]
        curr_id = f"n_{id(current)}" if current else None
        snapshot = {
            "rootId": root_id,
            "nodes": nodes,
            "currentNodeId": curr_id,
            "visitedNodeIds": v_ids,
            "traversalOrder": traversal or []
        }
        _emitter.emit(1, "operation", self._name, "tree", op, self.val, snapshot, desc)

    def insert(self, val):
        if val < self.val:
            if self.left is None:
                self.left = CodeLensTreeNode(val, name=self._name)
            else:
                self.left.insert(val)
        else:
            if self.right is None:
                self.right = CodeLensTreeNode(val, name=self._name)
            else:
                self.right.insert(val)
        self.emit("insert", f"Inserted {val} into tree")

class CodeLensGraph:
    def __init__(self, name="graph", directed=False, weighted=False):
        self._name = name
        self.directed = directed
        self.weighted = weighted
        self.adj = {}
        self.nodes_data = {}
        self.edges = []
        self._edge_counter = 1
        self.emit("init", "Initialized empty graph")

    def add_node(self, u, val=None):
        u_str = str(u)
        if u_str not in self.nodes_data:
            self.nodes_data[u_str] = {"id": u_str, "val": val if val is not None else u, "state": "unvisited"}
            self.adj[u_str] = []
            self.emit("add_node", f"Added node {u_str}")

    def add_edge(self, u, v, weight=1):
        u_str, v_str = str(u), str(v)
        self.add_node(u_str)
        self.add_node(v_str)
        edge_id = f"e_{self._edge_counter}"
        self._edge_counter += 1
        edge = {"id": edge_id, "from": u_str, "to": v_str, "weight": weight, "directed": self.directed, "state": "unvisited"}
        self.edges.append(edge)
        self.adj[u_str].append({"to": v_str, "weight": weight})
        if not self.directed:
            self.adj[v_str].append({"to": u_str, "weight": weight})
        self.emit("add_edge", f"Added edge ({u_str} -> {v_str}, weight={weight})")

    def emit(self, op="update", desc="Graph updated", current=None, visited=None, frontier=None, traversal=None):
        nodes_copy = {}
        for nid, nd in self.nodes_data.items():
            state = "current" if current == nid else ("visited" if visited and nid in visited else ("frontier" if frontier and nid in frontier else "unvisited"))
            nodes_copy[nid] = {**nd, "state": state}
        snapshot = {
            "nodes": nodes_copy,
            "edges": self.edges,
            "isDirected": self.directed,
            "isWeighted": self.weighted,
            "traversalState": {
                "currentNodeId": str(current) if current else None,
                "visitedNodeIds": [str(x) for x in (visited or [])],
                "frontierNodeIds": [str(x) for x in (frontier or [])],
                "traversalOrder": traversal or []
            }
        }
        _emitter.emit(1, "operation", self._name, "graph", op, current, snapshot, desc)

    def bfs(self, start):
        start = str(start)
        visited = []
        frontier = [start]
        queue = [start]
        visited_set = {start}
        self.emit("bfs_start", f"BFS starting from {start}", current=start, visited=visited, frontier=frontier)
        while queue:
            curr = queue.pop(0)
            visited.append(curr)
            frontier = list(queue)
            self.emit("visit", f"BFS visited {curr}", current=curr, visited=visited, frontier=frontier, traversal=visited)
            for neighbor in self.adj.get(curr, []):
                nxt = neighbor["to"]
                if nxt not in visited_set:
                    visited_set.add(nxt)
                    queue.append(nxt)
                    frontier.append(nxt)
                    self.emit("frontier", f"Discovered node {nxt}", current=curr, visited=visited, frontier=frontier, traversal=visited)
        return visited

class CodeLensLinkedList:
    def __init__(self, name="list", doubly=False, circular=False):
        self._name = name
        self.doubly = doubly
        self.circular = circular
        self.items = []
        self.emit("init", "Initialized empty linked list")

    def append(self, val):
        self.items.append(val)
        self.emit("append", f"Appended {val} to linked list")

    def emit(self, op="update", desc="Linked list updated", current=None):
        nodes = {}
        order = []
        prev_id = None
        for idx, val in enumerate(self.items):
            nid = f"node_{idx + 1}"
            order.append(nid)
            nodes[nid] = {"id": nid, "val": val, "nextId": None, "prevId": prev_id if self.doubly else None}
            if prev_id and prev_id in nodes:
                nodes[prev_id]["nextId"] = nid
            prev_id = nid
        if self.circular and order:
            nodes[order[-1]]["nextId"] = order[0]
            if self.doubly:
                nodes[order[0]]["prevId"] = order[-1]
        snapshot = {
            "headId": order[0] if order else None,
            "tailId": order[-1] if order else None,
            "nodes": nodes,
            "order": order,
            "isDoubly": self.doubly,
            "isCircular": self.circular
        }
        _emitter.emit(1, "operation", self._name, "linked_list", op, val, snapshot, desc)

class CodeLensHeap:
    def __init__(self, name="heap", heap_type="min"):
        import heapq
        self._name = name
        self.heap_type = heap_type
        self.elements = []
        self.emit("init", f"Initialized {heap_type}-heap")

    def push(self, val):
        import heapq
        if self.heap_type == "min":
            heapq.heappush(self.elements, val)
        else:
            heapq.heappush(self.elements, -val)
        self.emit("push", f"Pushed {val} into heap", active=val)

    def pop(self):
        import heapq
        if not self.elements:
            return None
        raw = heapq.heappop(self.elements)
        val = raw if self.heap_type == "min" else -raw
        self.emit("pop", f"Popped {val} from heap", active=val)
        return val

    def emit(self, op="update", desc="Heap updated", active=None):
        display_elems = [x if self.heap_type == "min" else -x for x in self.elements]
        snapshot = {
            "heapType": self.heap_type,
            "elements": display_elems,
            "size": len(display_elems)
        }
        _emitter.emit(1, "operation", self._name, "heap", op, active, snapshot, desc)

# Register 'codelens' in sys.modules so 'import codelens' and 'from codelens import ...' work natively
sys.modules['codelens'] = sys.modules[__name__]

# ==============================================================================
# Lightweight Python sys.settrace Call Stack & Logical Memory Instrumentation
# Activated ONLY in Trace mode by CodeLens server preparation.
# ==============================================================================
def _codelens_safe_repr(val, depth=0):
    if depth > 2:
        return repr(val)[:60]
    if val is None or isinstance(val, (bool, int, float)):
        return val
    if isinstance(val, str):
        return val[:120]
    if isinstance(val, (list, tuple)):
        return [_codelens_safe_repr(x, depth + 1) for x in list(val)[:20]]
    if isinstance(val, dict):
        out = {}
        for idx, (k, v) in enumerate(val.items()):
            if idx >= 15:
                break
            out[str(k)[:40]] = _codelens_safe_repr(v, depth + 1)
        return out
    return repr(val)[:80]

def _codelens_collect_memory_and_stack(frame, line_offset, event_type, ret_val=None):
    frames = []
    heap_objects = {}
    f = frame
    while f is not None:
        code_obj = f.f_code
        if code_obj.co_filename == __file__ and (f.f_lineno > line_offset or code_obj.co_name == "<module>"):
            fn_name = "main" if code_obj.co_name == "<module>" else code_obj.co_name
            arg_count = code_obj.co_argcount
            arg_names = list(code_obj.co_varnames[:arg_count])
            args_map = {}
            locals_map = {}
            for k, v in list(f.f_locals.items()):
                if k.startswith("_codelens") or callable(v) or getattr(type(v), "__module__", "") == "builtins" and isinstance(v, type):
                    continue
                if isinstance(v, (CodeLensQueue, CodeLensStack, CodeLensList, CodeLensMap, CodeLensTreeNode, CodeLensGraph, CodeLensLinkedList, CodeLensHeap)):
                    continue
                safe_v = _codelens_safe_repr(v)
                if isinstance(v, (list, dict, set, tuple)):
                    ref_id = f"py_0x{id(v):x}"
                    heap_objects[ref_id] = {
                        "id": ref_id,
                        "type": type(v).__name__,
                        "size": len(v),
                        "value": safe_v
                    }
                    display_v = f"-> Heap[{ref_id}]"
                else:
                    display_v = safe_v
                if k in arg_names:
                    args_map[k] = safe_v
                locals_map[k] = display_v
            mapped_line = max(1, (f.f_lineno - line_offset) if f.f_lineno > line_offset else 1)
            frames.append({
                "name": fn_name,
                "args": args_map,
                "locals": locals_map,
                "line": mapped_line,
                "status": "returning" if (f is frame and event_type == "return") else ("active" if f is frame else "waiting"),
                **({"returnValue": _codelens_safe_repr(ret_val)} if (f is frame and event_type == "return" and ret_val is not None) else {})
            })
        f = f.f_back
    frames.reverse()
    if frames:
        frames[-1]["status"] = "returning" if event_type == "return" else "active"
    try:
        import tracemalloc
        cur_bytes, peak_bytes = tracemalloc.get_traced_memory() if tracemalloc.is_tracing() else (0, 0)
    except Exception:
        cur_bytes, peak_bytes = 0, 0
    return frames, {
        "model": "python_logical_id_tracemalloc",
        "accuracy": "logical_cpython_id",
        "currentBytes": cur_bytes,
        "peakBytes": peak_bytes,
        "heapObjects": list(heap_objects.values())
    }

def _codelens_enable_auto_trace(line_offset=0, max_steps=180):
    try:
        import tracemalloc
        if not tracemalloc.is_tracing():
            tracemalloc.start()
    except Exception:
        pass

    state = {"count": 0, "done": False}

    def _tracer(frame, event, arg):
        if state["done"] or _emitter.step >= max_steps or state["count"] >= max_steps:
            state["done"] = True
            sys.settrace(None)
            return None
        if frame.f_code.co_filename != __file__:
            return None
        fn = frame.f_code.co_name
        if fn.startswith("_codelens") or fn in ("emit", "__init__", "push", "pop", "append", "popleft"):
            return None
        if frame.f_lineno <= line_offset:
            return _tracer if fn == "<module>" else None
        if event not in ("call", "line", "return"):
            return _tracer

        user_line = max(1, frame.f_lineno - line_offset)
        display_fn = "main" if fn == "<module>" else fn
        if event == "return" and display_fn == "main":
            return None

        state["count"] += 1
        frames, mem = _codelens_collect_memory_and_stack(frame, line_offset, event, arg if event == "return" else None)
        call_labels = [
            f"{fr['name']}({', '.join(f'{k}={json.dumps(v)}' for k, v in fr['args'].items())})" if fr['args'] else f"{fr['name']}()"
            for fr in frames
        ] or ["main()"]
        top_locals = {}
        if frames:
            for k, v in frames[-1]["locals"].items():
                if not (isinstance(v, str) and v.startswith("-> Heap[")):
                    top_locals[k] = v
                else:
                    # Include resolved value from heap for Variables view
                    ref_key = v[len("-> Heap["):-1]
                    for ho in mem["heapObjects"]:
                        if ho["id"] == ref_key:
                            top_locals[k] = ho["value"]
                            break

        _emitter.step += 1
        ev_payload = {
            "step": _emitter.step,
            "line": user_line,
            "type": "method_enter" if event == "call" else ("method_exit" if event == "return" else "step"),
            "fn": display_fn,
            "op": event,
            "val": _codelens_safe_repr(arg) if event == "return" else None,
            "variables": top_locals,
            "callStack": call_labels,
            "stackFrames": frames,
            "memory": mem,
            "stackAccuracy": "runtime_settrace",
            "desc": f"{'Entered' if event == 'call' else ('Returned from' if event == 'return' else 'Executed')} {display_fn} at line {user_line}"
        }
        sys.stdout.write("\n__CODELENS_EVENT__" + json.dumps(ev_payload) + "\n")
        sys.stdout.flush()
        return _tracer

    sys.settrace(_tracer)

