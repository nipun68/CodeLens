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
