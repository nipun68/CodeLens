/**
 * Algorithm Pattern Classifier & Step-Synchronized Telemetry Engine
 * Avoids false classifications on arbitrary code: returns "Generic Program Execution" when no known algorithm pattern matches.
 */

const ALGORITHM_CATALOG = [
  {
    id: 'bubble_sort',
    name: 'Bubble Sort',
    category: 'Sorting',
    visualKind: 'array',
    match: (c) => /(?:arr|nums|list|a)\[j(?:\s*\+\s*1)?\]\s*>\s*(?:arr|nums|list|a)\[j(?:\s*\+\s*1)?\]|bubbleSort|bubble/i.test(c) && /for\s*\(|for\s+\w+\s+in\b/.test(c),
    summary: 'Repeatedly compares adjacent elements and swaps out-of-order pairs so larger values bubble to the end of the array on each pass.',
    complexity: { best: 'O(n)', average: 'O(n²)', worst: 'O(n²)', space: 'O(1)' },
    stability: 'Stable',
    inPlace: true,
    invariants: [
      'After pass k, the last k elements are strictly in their final sorted positions.',
      'Only adjacent pairs are compared/swapped, preserving equal-element relative order.'
    ]
  },
  {
    id: 'selection_sort',
    name: 'Selection Sort',
    category: 'Sorting',
    visualKind: 'array',
    match: (c) => /minIdx|min_idx|minIndex|selectionSort|selection/i.test(c) && /for\s*\(|for\s+\w+\s+in\b/.test(c),
    summary: 'Finds the minimum element from the unsorted suffix and swaps it into the next position of the sorted prefix.',
    complexity: { best: 'O(n²)', average: 'O(n²)', worst: 'O(n²)', space: 'O(1)' },
    stability: 'Unstable',
    inPlace: true,
    invariants: [
      'The prefix arr[0..i-1] contains the i smallest elements in sorted order.',
      'At most O(n) swaps occur across all passes.'
    ]
  },
  {
    id: 'insertion_sort',
    name: 'Insertion Sort',
    category: 'Sorting',
    visualKind: 'array',
    match: (c) => /insertionSort|(?:key\s*=\s*\w+\[i\].*\w+\[j\s*\+\s*1\]\s*=\s*\w+\[j\])/is.test(c),
    summary: 'Builds the sorted prefix one element at a time by shifting larger elements rightward to insert the current key.',
    complexity: { best: 'O(n)', average: 'O(n²)', worst: 'O(n²)', space: 'O(1)' },
    stability: 'Stable',
    inPlace: true,
    invariants: [
      'Subarray arr[0..i-1] always contains the original elements sorted relative to one another.'
    ]
  },
  {
    id: 'merge_sort',
    name: 'Merge Sort',
    category: 'Sorting (Divide & Conquer)',
    visualKind: 'array',
    match: (c) => /mergeSort|merge_sort|(?:merge\s*\([^)]*left[^)]*right)/i.test(c),
    summary: 'Recursively divides the input in half, sorts subarrays independently, and merges two sorted halves in linear time.',
    complexity: { best: 'O(n log n)', average: 'O(n log n)', worst: 'O(n log n)', space: 'O(n)' },
    stability: 'Stable',
    inPlace: false,
    invariants: [
      'Every merge call receives two individually sorted subarrays and produces one sorted array.'
    ]
  },
  {
    id: 'quick_sort',
    name: 'Quick Sort',
    category: 'Sorting (Divide & Conquer)',
    visualKind: 'array',
    match: (c) => /quickSort|quick_sort|partition\s*\(/i.test(c) && /pivot/i.test(c),
    summary: 'Selects a pivot element, partitions smaller elements left and larger elements right, and sorts partitions recursively.',
    complexity: { best: 'O(n log n)', average: 'O(n log n)', worst: 'O(n²)', space: 'O(log n)' },
    stability: 'Unstable',
    inPlace: true,
    invariants: [
      'After partition, the pivot rests at its final sorted index with smaller keys on the left.'
    ]
  },
  {
    id: 'heap_sort',
    name: 'Heap Sort',
    category: 'Sorting',
    visualKind: 'heap',
    match: (c) => /heapSort|heap_sort|heapify\s*\(/i.test(c),
    summary: 'Builds a binary heap in linear time and repeatedly extracts the root maximum/minimum into the sorted suffix.',
    complexity: { best: 'O(n log n)', average: 'O(n log n)', worst: 'O(n log n)', space: 'O(1)' },
    stability: 'Unstable',
    inPlace: true,
    invariants: [
      'Heap property holds for all unextracted elements before every root swap.'
    ]
  },
  {
    id: 'binary_search',
    name: 'Binary Search',
    category: 'Searching',
    visualKind: 'array',
    match: (c) => /(?:low\s*<=\s*high|left\s*<=\s*right|lo\s*<=\s*hi)/i.test(c) && /\bmid\b/.test(c),
    summary: 'Halves a sorted search interval on each comparison by moving the lower or upper bound past mid.',
    complexity: { best: 'O(1)', average: 'O(log n)', worst: 'O(log n)', space: 'O(1)' },
    stability: 'N/A',
    inPlace: true,
    invariants: [
      'If target exists in the sorted input, it must lie within [low..high].',
      'Search interval strictly shrinks by at least half every iteration.'
    ]
  },
  {
    id: 'linear_search',
    name: 'Linear Search',
    category: 'Searching',
    visualKind: 'array',
    match: (c) => /linearSearch|linear_search|\bfound\s*=\s*-?1\b/i.test(c) && /target|key/.test(c),
    summary: 'Scans elements sequentially from index 0 until the target value matches or the array ends.',
    complexity: { best: 'O(1)', average: 'O(n)', worst: 'O(n)', space: 'O(1)' },
    stability: 'N/A',
    inPlace: true,
    invariants: [
      'All indices < i have already been verified unequal to target.'
    ]
  },
  {
    id: 'dijkstra',
    name: "Dijkstra's Shortest Path",
    category: 'Graph Algorithms',
    visualKind: 'graph',
    match: (c) => /dijkstra|dist\[.*\]\s*\+\s*\w+\s*<\s*dist\[/i.test(c),
    summary: 'Relaxes weighted graph edges greedily using a min-priority queue sorted by tentative shortest distance.',
    complexity: { best: 'O((V + E) log V)', average: 'O((V + E) log V)', worst: 'O((V + E) log V)', space: 'O(V + E)' },
    stability: 'N/A',
    inPlace: false,
    invariants: ['All popped vertices already hold their final shortest distance from source (non-negative weights).']
  },
  {
    id: 'bfs',
    name: 'Breadth-First Search (BFS)',
    category: 'Graph / Tree Traversal',
    visualKind: 'graph',
    match: (c) => /\bbfs\b|levelOrder|level_order|(?:queue|deque).*(?:visited|seen)/is.test(c),
    summary: 'Explores vertices level-by-level in FIFO queue order, guaranteeing minimum hop distance in unweighted graphs.',
    complexity: { best: 'O(V + E)', average: 'O(V + E)', worst: 'O(V + E)', space: 'O(V)' },
    stability: 'N/A',
    inPlace: false,
    invariants: ['Nodes enter the queue in non-decreasing edge-hop distance from start.']
  },
  {
    id: 'dfs',
    name: 'Depth-First Search (DFS)',
    category: 'Graph / Tree Traversal',
    visualKind: 'graph',
    match: (c) => /\bdfs\b|inorder|preorder|postorder/i.test(c),
    summary: 'Explores as deep as possible along each branch before backtracking via recursion stack or explicit LIFO stack.',
    complexity: { best: 'O(V + E)', average: 'O(V + E)', worst: 'O(V + E)', space: 'O(V)' },
    stability: 'N/A',
    inPlace: false,
    invariants: ['Active recursion/stack holds the current ancestor path from start.']
  },
  {
    id: 'dp',
    name: 'Dynamic Programming',
    category: 'Optimization Paradigm',
    visualKind: 'array',
    match: (c) => /\bdp\[|\bmemo\[|\bfib\s*=\s*\[0,\s*1\]|tabulation/i.test(c),
    summary: 'Solves overlapping subproblems once and caches subproblem results in a table or memo map to avoid redundant work.',
    complexity: { best: 'Problem-dependent', average: 'O(states * transitions)', worst: 'O(states * transitions)', space: 'O(states)' },
    stability: 'N/A',
    inPlace: false,
    invariants: ['Each table entry dp[state] stores the optimal subproblem answer once computed.']
  },
  {
    id: 'backtracking',
    name: 'Backtracking',
    category: 'Search & Combinatorics',
    visualKind: 'recursion',
    match: (c) => /backtrack|nQueens|permute|subsets/i.test(c) && /\.pop\(|pop_back\(/i.test(c),
    summary: 'Constructs candidate solutions incrementally and undoes choices (backtracks) when constraints fail.',
    complexity: { best: 'O(b^d)', average: 'O(b^d)', worst: 'O(b^d)', space: 'O(d)' },
    stability: 'N/A',
    invariants: ['Decision stack restores exact prior partial candidate before trying next branch.']
  },
  {
    id: 'sliding_window',
    name: 'Sliding Window',
    category: 'Array / String Technique',
    visualKind: 'array',
    match: (c) => /window(?:Sum|Size|Start|End)|slidingWindow|while\s*\([^)]*left\s*<=?\s*right/is.test(c) && /right/.test(c),
    summary: 'Maintains a contiguous [left..right] subarray window and updates aggregates incrementally as endpoints advance.',
    complexity: { best: 'O(n)', average: 'O(n)', worst: 'O(n)', space: 'O(1) - O(k)' },
    stability: 'N/A',
    inPlace: true,
    invariants: ['Window invariant holds over arr[left..right] at every step; each pointer advances <= n times.']
  },
  {
    id: 'two_pointers',
    name: 'Two Pointers',
    category: 'Array Technique',
    visualKind: 'array',
    match: (c) => /\bleft\b.*\bright\b/is.test(c) && (/left\+\+|left\s*\+=\s*1/.test(c) && /right--|right\s*-=\s*1/.test(c)),
    summary: 'Moves converging left and right index pointers across sorted/partitioned data in a single linear pass.',
    complexity: { best: 'O(n)', average: 'O(n)', worst: 'O(n)', space: 'O(1)' },
    stability: 'N/A',
    inPlace: true,
    invariants: ['Indices outside [left..right] have already been proven optimal or disqualified.']
  },
  {
    id: 'recursion',
    name: 'Recursion',
    category: 'Control Flow / Divide & Conquer',
    visualKind: 'recursion',
    match: (c) => {
      const fnNames = [...c.matchAll(/(?:function|def|int|void|long|boolean)\s+([a-zA-Z_]\w*)\s*\(/g)].map(m => m[1]);
      return fnNames.some(fn => fn !== 'main' && new RegExp(`\\b${fn}\\s*\\(`, 'g').test(c.replace(new RegExp(`(?:function|def|int|void|long|boolean)\\s+${fn}\\s*\\(`), '')));
    },
    summary: 'Decomposes a problem into smaller self-similar subproblems on the call stack down to explicit base cases.',
    complexity: { best: 'Problem-dependent', average: 'Depends on branching & depth', worst: 'Depends on memoization', space: 'O(recursion depth)' },
    stability: 'N/A',
    inPlace: false,
    invariants: ['Every recursive step progresses toward a reachable terminating base case.']
  }
];

function detectDataStructureFallback(code, reconstructed) {
  const dsTypes = new Set(Object.values(reconstructed?.dataStructures || {}).map(d => d.type));
  if (dsTypes.has('tree') || /TreeNode|CodeLensTreeNode|BinaryTree/i.test(code)) {
    return {
      id: 'tree',
      name: 'Binary Tree / BST',
      category: 'Hierarchical Data Structure',
      visualKind: 'tree',
      summary: 'Organizes nodes with parent-child links (left/right subtrees) for recursive or level-order traversal.',
      complexity: { best: 'O(log n)', average: 'O(log n) search / O(n) traverse', worst: 'O(n) skewed', space: 'O(n)' },
      stability: 'N/A',
      inPlace: false,
      invariants: ['Every node links deterministically to child subtrees without cycles.']
    };
  }
  if (dsTypes.has('graph') || /CodeLensGraph|addEdge/i.test(code)) {
    return {
      id: 'graph',
      name: 'Graph Adjacency Structure',
      category: 'Graph Data Structure',
      visualKind: 'graph',
      summary: 'Models vertices and edges in an adjacency representation supporting frontier exploration and shortest paths.',
      complexity: { best: 'O(1) lookup', average: 'O(V + E) traversal', worst: 'O(V + E)', space: 'O(V + E)' },
      stability: 'N/A',
      inPlace: false,
      invariants: ['Adjacency lists remain synchronized with vertex insertions and edges.']
    };
  }
  if (dsTypes.has('heap') || /CodeLensHeap|PriorityQueue/i.test(code)) {
    return {
      id: 'heap',
      name: 'Binary Heap / Priority Queue',
      category: 'Data Structure',
      visualKind: 'heap',
      summary: 'Maintains min- or max-heap ordering in a contiguous array layout for O(log n) priority extraction.',
      complexity: { best: 'O(1) peek', average: 'O(log n) push/pop', worst: 'O(log n)', space: 'O(n)' },
      stability: 'Unstable',
      inPlace: true,
      invariants: ['Parent priority always dominates both children (2*i+1, 2*i+2).']
    };
  }
  if (dsTypes.has('linked_list') || /CodeLensLinkedList|ListNode/i.test(code)) {
    return {
      id: 'linked_list',
      name: 'Linked List',
      category: 'Data Structure',
      visualKind: 'linked_list',
      summary: 'Chains dynamically allocated nodes via next (and optional prev) references with O(1) endpoint splicing.',
      complexity: { best: 'O(1) insert/delete', average: 'O(n) search', worst: 'O(n)', space: 'O(n)' },
      stability: 'N/A',
      inPlace: false,
      invariants: ['Tail node terminates at null (or wraps to head in circular lists).']
    };
  }
  if (dsTypes.has('queue') || /CodeLensQueue|ArrayDeque/i.test(code)) {
    return {
      id: 'queue',
      name: 'Queue / Deque (FIFO)',
      category: 'Data Structure',
      visualKind: 'queue',
      summary: 'Enforces First-In First-Out (FIFO) ordering with O(1) tail enqueue and head dequeue.',
      complexity: { best: 'O(1)', average: 'O(1) push/pop', worst: 'O(1)', space: 'O(n)' },
      stability: 'Preserves Arrival Order',
      inPlace: false,
      invariants: ['Elements leave from front strictly in the sequence they were pushed.']
    };
  }
  if (dsTypes.has('stack') || /CodeLensStack/i.test(code)) {
    return {
      id: 'stack',
      name: 'Stack (LIFO)',
      category: 'Data Structure',
      visualKind: 'stack',
      summary: 'Enforces Last-In First-Out (LIFO) ordering where only the top frame/element is pushed or popped.',
      complexity: { best: 'O(1)', average: 'O(1) push/pop', worst: 'O(1)', space: 'O(n)' },
      stability: 'Reverses Order',
      inPlace: false,
      invariants: ['Only the topmost pushed item is accessible until popped.']
    };
  }
  if (dsTypes.has('map') || /CodeLensMap|HashMap/i.test(code)) {
    return {
      id: 'hash_table',
      name: 'Hash Table / Dictionary',
      category: 'Data Structure',
      visualKind: 'map',
      summary: 'Stores key-value bindings for average O(1) lookup, insertion, and frequency counting.',
      complexity: { best: 'O(1)', average: 'O(1)', worst: 'O(n)', space: 'O(n)' },
      stability: 'N/A',
      inPlace: false,
      invariants: ['Keys map uniquely to their latest assigned values.']
    };
  }
  return null;
}

export function analyzeAlgorithmExecution({ code = '', language = 'javascript', trace = null, currentStepIndex = 0, reconstructed = null }) {
  const matched = ALGORITHM_CATALOG.find(item => item.match(code)) || detectDataStructureFallback(code, reconstructed);

  const steps = Array.isArray(trace?.steps) ? trace.steps : [];
  const boundedEnd = steps.length > 0 ? Math.max(0, Math.min(currentStepIndex, steps.length - 1)) : -1;

  let comparisons = 0;
  let swaps = 0;
  let maxDepth = 1;
  let currentDepth = 1;

  for (let i = 0; i <= boundedEnd; i++) {
    const st = steps[i];
    if (!st) continue;
    if (st.eventType === 'compare' || st.type === 'compare' || (Array.isArray(st.variables?.comparing) && st.variables.comparing.length > 0)) {
      comparisons++;
    }
    if (st.eventType === 'swap' || st.type === 'swap' || (Array.isArray(st.variables?.swapped) && st.variables.swapped.length > 0)) {
      swaps++;
    }
    const depth = Array.isArray(st.callStack) ? Math.max(1, st.callStack.length) : 1;
    if (depth > maxDepth) maxDepth = depth;
    if (i === boundedEnd) currentDepth = depth;
  }

  const activeStep = boundedEnd >= 0 ? steps[boundedEnd] : null;
  const activeArrayEntry = Object.entries(reconstructed?.dataStructures || {}).find(([, ds]) => Array.isArray(ds.snapshot));
  const arrayValues = Array.isArray(activeStep?.variables?.arr)
    ? activeStep.variables.arr
    : (activeArrayEntry ? activeArrayEntry[1].snapshot : null);

  if (!matched) {
    return {
      detected: false,
      id: 'generic',
      name: trace?.algorithm && !/Custom Script|JavaScript Runtime/i.test(trace.algorithm)
        ? trace.algorithm
        : 'Generic Program Execution',
      category: `${String(language || 'code').toUpperCase()} Control Flow`,
      visualKind: arrayValues ? 'array' : 'generic',
      summary: 'No specific textbook sorting/searching/graph pattern was classified. Showing authentic step-by-step variable, line, and control-flow progression without forced categorization.',
      complexity: {
        best: trace?.stats?.timeComplexity || 'Dynamic',
        average: trace?.stats?.timeComplexity || 'Dynamic',
        worst: trace?.stats?.timeComplexity || 'Dynamic',
        space: trace?.stats?.spaceComplexity || 'Dynamic'
      },
      stability: trace?.stats?.stability || 'N/A',
      inPlace: trace?.stats?.inPlace ?? true,
      invariants: ['Execution advances strictly along valid runtime statements.'],
      metrics: {
        comparisons,
        swaps,
        currentDepth,
        maxDepth,
        stepNumber: boundedEnd >= 0 ? boundedEnd + 1 : 0,
        totalSteps: steps.length
      },
      arrayValues,
      comparingIndices: activeStep?.variables?.comparing || [],
      swappedIndices: activeStep?.variables?.swapped || [],
      sortedCount: typeof activeStep?.variables?.i === 'number' && /sort/i.test(code) ? activeStep.variables.i : 0,
      stepExplanation: activeStep?.description || 'Run or step through code to inspect live runtime state.'
    };
  }

  // Extract array pointer indicators if present
  const vars = { ...(reconstructed?.variables || {}), ...(activeStep?.variables || {}) };
  const pointers = [];
  for (const key of ['i', 'j', 'low', 'mid', 'high', 'left', 'right', 'minIdx', 'pivot']) {
    if (typeof vars[key] === 'number' && Number.isInteger(vars[key]) && vars[key] >= 0) {
      pointers.push({ name: key, index: vars[key] });
    }
  }

  let sortedFromRight = 0;
  if (matched.id === 'bubble_sort' && typeof vars.i === 'number' && Array.isArray(arrayValues)) {
    sortedFromRight = Math.max(0, Math.min(arrayValues.length, vars.i));
  }

  return {
    detected: true,
    ...matched,
    metrics: {
      comparisons,
      swaps,
      currentDepth,
      maxDepth,
      stepNumber: boundedEnd >= 0 ? boundedEnd + 1 : 0,
      totalSteps: steps.length
    },
    arrayValues,
    comparingIndices: vars.comparing || [],
    swappedIndices: vars.swapped || [],
    pointers,
    sortedFromRight,
    stepExplanation: activeStep?.description || `Step ${boundedEnd + 1}`
  };
}
