import { difficulties, experienceLevels, interviewTopics } from './interviewQuestions.js';

export const CODING_PROBLEM_BANK_VERSION = '2026.2.1';
export const codingLanguages = Object.freeze(['python', 'javascript', 'java', 'cpp']);

const problems = [
  {
    id: 'alg-two-sum-v1',
    version: 1,
    topic: 'algorithms',
    difficulty: 'easy',
    experienceLevels: ['beginner', 'intermediate'],
    title: 'Two Sum Indices',
    description:
      'Read n and target on line 1, then n space-separated integers on line 2. Print the two 0-based indices i and j (i < j) separated by a space whose elements sum to target. Exactly one valid pair exists.',
    constraints: ['2 <= n <= 10^4', '-10^9 <= nums[i], target <= 10^9', 'Target time complexity: O(n)'],
    examples: [
      { input: '4 9\n2 7 11 15', output: '0 1', explanation: 'nums[0] + nums[1] = 2 + 7 = 9.' },
      { input: '3 6\n3 2 4', output: '1 2', explanation: 'nums[1] + nums[2] = 2 + 4 = 6.' }
    ],
    starterCode: {
      python: `import sys\n\ndef solve():\n    data = list(map(int, sys.stdin.read().split()))\n    n, target = data[0], data[1]\n    nums = data[2:2 + n]\n    # Print two indices i j (i < j)\n    seen = {}\n    for i, x in enumerate(nums):\n        pass\n\nsolve()\n`,
      javascript: `const fs = require('fs');\nconst data = fs.readFileSync(0, 'utf8').trim().split(/\\s+/).map(Number);\nconst [n, target] = data;\nconst nums = data.slice(2, 2 + n);\n\nfunction solve(nums, target) {\n  // Return [i, j] with i < j\n  return [0, 1];\n}\n\nconst [i, j] = solve(nums, target);\nconsole.log(i + ' ' + j);\n`,
      java: `import java.util.*;\n\npublic class Main {\n  public static void main(String[] args) {\n    Scanner sc = new Scanner(System.in);\n    int n = sc.nextInt();\n    long target = sc.nextLong();\n    long[] nums = new long[n];\n    for (int i = 0; i < n; i++) nums[i] = sc.nextLong();\n    // Print two 0-based indices i j\n  }\n}\n`,
      cpp: `#include <iostream>\n#include <unordered_map>\n#include <vector>\nusing namespace std;\n\nint main() {\n  int n;\n  long long target;\n  if (!(cin >> n >> target)) return 0;\n  vector<long long> nums(n);\n  for (int i = 0; i < n; ++i) cin >> nums[i];\n  // Print two 0-based indices i j\n  return 0;\n}\n`
    },
    publicTests: [
      { id: 'pub-1', label: 'Basic sorted pair', stdin: '4 9\n2 7 11 15\n', expectedStdout: '0 1' },
      { id: 'pub-2', label: 'Unsorted pair', stdin: '3 6\n3 2 4\n', expectedStdout: '1 2' }
    ],
    privateTests: [
      { id: 'priv-1', stdin: '2 6\n3 3\n', expectedStdout: '0 1' },
      { id: 'priv-2', stdin: '5 -8\n-1 -2 -3 -4 -5\n', expectedStdout: '2 4' },
      { id: 'priv-3', stdin: '6 0\n-3 4 3 90 1 2\n', expectedStdout: '0 2' }
    ]
  },
  {
    id: 'alg-valid-parens-v1',
    version: 1,
    topic: 'algorithms',
    difficulty: 'medium',
    experienceLevels: ['beginner', 'intermediate', 'advanced'],
    title: 'Balanced Brackets',
    description:
      'Read a single bracket string consisting of characters (), [], and {}. Print true if every opening bracket is closed by the same type in the correct order, or false otherwise.',
    constraints: ['1 <= length <= 10^4', 'Characters only in ()[]{}', 'Target time complexity: O(n)'],
    examples: [
      { input: '()[]{}', output: 'true', explanation: 'Every pair closes in matching order.' },
      { input: '([)]', output: 'false', explanation: 'Closing ) before ] violates nesting order.' }
    ],
    starterCode: {
      python: `import sys\n\ndef is_valid(s: str) -> bool:\n    # Return True if brackets are balanced\n    return False\n\ns = sys.stdin.read().strip()\nprint("true" if is_valid(s) else "false")\n`,
      javascript: `const fs = require('fs');\nconst s = fs.readFileSync(0, 'utf8').trim();\n\nfunction isValid(s) {\n  // Return true if brackets are balanced\n  return false;\n}\n\nconsole.log(isValid(s) ? 'true' : 'false');\n`,
      java: `import java.util.*;\n\npublic class Main {\n  public static void main(String[] args) {\n    Scanner sc = new Scanner(System.in);\n    String s = sc.hasNextLine() ? sc.nextLine().trim() : "";\n    // Print "true" or "false"\n    System.out.println("false");\n  }\n}\n`,
      cpp: `#include <iostream>\n#include <stack>\n#include <string>\nusing namespace std;\n\nint main() {\n  string s;\n  if (!(cin >> s)) return 0;\n  // Print "true" or "false"\n  cout << "false\\n";\n  return 0;\n}\n`
    },
    publicTests: [
      { id: 'pub-1', label: 'Sequential pairs', stdin: '()[]{}\n', expectedStdout: 'true' },
      { id: 'pub-2', label: 'Interleaved mismatch', stdin: '([)]\n', expectedStdout: 'false' }
    ],
    privateTests: [
      { id: 'priv-1', stdin: '{[]}\n', expectedStdout: 'true' },
      { id: 'priv-2', stdin: '(((\n', expectedStdout: 'false' },
      { id: 'priv-3', stdin: ']\n', expectedStdout: 'false' }
    ]
  },
  {
    id: 'alg-max-subarray-v1',
    version: 1,
    topic: 'algorithms',
    difficulty: 'hard',
    experienceLevels: ['intermediate', 'advanced'],
    title: 'Maximum Subarray Sum',
    description:
      'Read n on line 1 and n space-separated integers on line 2. Print the maximum sum of any non-empty contiguous subarray.',
    constraints: ['1 <= n <= 10^5', '-10^4 <= nums[i] <= 10^4', 'Use 64-bit integers; target O(n) time and O(1) extra space'],
    examples: [
      { input: '9\n-2 1 -3 4 -1 2 1 -5 4', output: '6', explanation: 'Subarray [4, -1, 2, 1] has sum 6.' },
      { input: '1\n5', output: '5', explanation: 'Single element subarray.' }
    ],
    starterCode: {
      python: `import sys\n\ndata = list(map(int, sys.stdin.read().split()))\nn = data[0]\nnums = data[1:1 + n]\n# Print maximum contiguous subarray sum\nprint(0)\n`,
      javascript: `const fs = require('fs');\nconst data = fs.readFileSync(0, 'utf8').trim().split(/\\s+/).map(Number);\nconst n = data[0];\nconst nums = data.slice(1, 1 + n);\n// Print maximum contiguous subarray sum\nconsole.log(0);\n`,
      java: `import java.util.*;\n\npublic class Main {\n  public static void main(String[] args) {\n    Scanner sc = new Scanner(System.in);\n    int n = sc.nextInt();\n    long[] nums = new long[n];\n    for (int i = 0; i < n; i++) nums[i] = sc.nextLong();\n    // Print maximum contiguous subarray sum\n    System.out.println(0);\n  }\n}\n`,
      cpp: `#include <iostream>\n#include <vector>\nusing namespace std;\n\nint main() {\n  int n;\n  if (!(cin >> n)) return 0;\n  vector<long long> nums(n);\n  for (int i = 0; i < n; ++i) cin >> nums[i];\n  // Print maximum contiguous subarray sum\n  cout << 0 << "\\n";\n  return 0;\n}\n`
    },
    publicTests: [
      { id: 'pub-1', label: 'Mixed positive and negative', stdin: '9\n-2 1 -3 4 -1 2 1 -5 4\n', expectedStdout: '6' },
      { id: 'pub-2', label: 'Single element', stdin: '1\n5\n', expectedStdout: '5' }
    ],
    privateTests: [
      { id: 'priv-1', stdin: '3\n-5 -2 -9\n', expectedStdout: '-2' },
      { id: 'priv-2', stdin: '5\n5 4 -1 7 8\n', expectedStdout: '23' },
      { id: 'priv-3', stdin: '3\n-1 0 -2\n', expectedStdout: '0' }
    ]
  },
  {
    id: 'sys-rate-window-v1',
    version: 1,
    topic: 'systems',
    difficulty: 'easy',
    experienceLevels: ['beginner', 'intermediate', 'advanced'],
    title: 'Sliding Window Rate Limiter',
    description:
      'Read limit, windowMs, and n on line 1, then n non-decreasing integer timestamps (ms) on line 2. Process requests in order: accept (1) if strictly fewer than limit previously accepted requests have timestamp >= t - windowMs, otherwise reject (0). Print n space-separated 1/0 results.',
    constraints: ['1 <= limit <= n <= 10^4', '0 <= windowMs <= 10^9', 'Target time complexity: O(n) using a queue/pointer'],
    examples: [
      { input: '2 100 4\n10 50 80 120', output: '1 1 0 1', explanation: 'At t=80, 10 and 50 are inside [0,80], so 80 is rejected; at t=120, 10 has expired.' }
    ],
    starterCode: {
      python: `from collections import deque\nimport sys\n\ndata = list(map(int, sys.stdin.read().split()))\nlimit, window_ms, n = data[0], data[1], data[2]\ntimestamps = data[3:3 + n]\n# Print space-separated 1 (accepted) or 0 (rejected)\nprint(" ".join(["0"] * n))\n`,
      javascript: `const fs = require('fs');\nconst data = fs.readFileSync(0, 'utf8').trim().split(/\\s+/).map(Number);\nconst [limit, windowMs, n] = data;\nconst timestamps = data.slice(3, 3 + n);\n// Print space-separated 1 or 0\nconsole.log(new Array(n).fill(0).join(' '));\n`,
      java: `import java.util.*;\n\npublic class Main {\n  public static void main(String[] args) {\n    Scanner sc = new Scanner(System.in);\n    int limit = sc.nextInt();\n    long windowMs = sc.nextLong();\n    int n = sc.nextInt();\n    long[] ts = new long[n];\n    for (int i = 0; i < n; i++) ts[i] = sc.nextLong();\n    // Print space-separated 1 or 0\n  }\n}\n`,
      cpp: `#include <deque>\n#include <iostream>\n#include <vector>\nusing namespace std;\n\nint main() {\n  int limit, n;\n  long long windowMs;\n  if (!(cin >> limit >> windowMs >> n)) return 0;\n  vector<long long> ts(n);\n  for (int i = 0; i < n; ++i) cin >> ts[i];\n  // Print space-separated 1 or 0\n  return 0;\n}\n`
    },
    publicTests: [
      { id: 'pub-1', label: 'Window eviction', stdin: '2 100 4\n10 50 80 120\n', expectedStdout: '1 1 0 1' },
      { id: 'pub-2', label: 'Inclusive boundary check', stdin: '1 50 3\n0 50 51\n', expectedStdout: '1 0 1' }
    ],
    privateTests: [
      { id: 'priv-1', stdin: '2 10 5\n1 1 1 11 12\n', expectedStdout: '1 1 0 0 1' },
      { id: 'priv-2', stdin: '3 100 4\n0 20 40 60\n', expectedStdout: '1 1 1 0' },
      { id: 'priv-3', stdin: '1 0 3\n5 5 6\n', expectedStdout: '1 0 1' }
    ]
  },
  {
    id: 'db-group-aggregate-v1',
    version: 1,
    topic: 'databases',
    difficulty: 'medium',
    experienceLevels: ['beginner', 'intermediate', 'advanced'],
    title: 'Top Spending Accounts Aggregation',
    description:
      'Read k and n on line 1, then n lines each containing "<accountId> <amount>" (integer). Aggregate total amount per accountId and print the top k accounts as "accountId:total", sorted by descending total and ascending lexicographical accountId on ties.',
    constraints: ['1 <= k <= unique accounts <= n <= 10^4', 'Use a hash map + sorting or min-heap'],
    examples: [
      { input: '2 4\nacct_b 40\nacct_a 60\nacct_b 20\nacct_c 30', output: 'acct_a:60\nacct_b:60', explanation: 'acct_a and acct_b tie at 60; acct_a sorts first lexicographically.' }
    ],
    starterCode: {
      python: `import sys\n\nlines = sys.stdin.read().strip().splitlines()\nk, n = map(int, lines[0].split())\nrows = [line.split() for line in lines[1:1 + n]]\n# Aggregate amounts per accountId and print top k as accountId:total\n`,
      javascript: `const fs = require('fs');\nconst lines = fs.readFileSync(0, 'utf8').trim().split(/\\r?\\n/);\nconst [k, n] = lines[0].trim().split(/\\s+/).map(Number);\nconst rows = lines.slice(1, 1 + n).map(l => l.trim().split(/\\s+/));\n// Aggregate amounts per accountId and print top k as accountId:total\n`,
      java: `import java.util.*;\n\npublic class Main {\n  public static void main(String[] args) {\n    Scanner sc = new Scanner(System.in);\n    int k = sc.nextInt(), n = sc.nextInt();\n    Map<String, Long> totals = new HashMap<>();\n    for (int i = 0; i < n; i++) {\n      String id = sc.next();\n      long amt = sc.nextLong();\n      totals.merge(id, amt, Long::sum);\n    }\n    // Print top k lines formatted accountId:total\n  }\n}\n`,
      cpp: `#include <algorithm>\n#include <iostream>\n#include <string>\n#include <unordered_map>\n#include <vector>\nusing namespace std;\n\nint main() {\n  int k, n;\n  if (!(cin >> k >> n)) return 0;\n  unordered_map<string, long long> totals;\n  for (int i = 0; i < n; ++i) {\n    string id; long long amt;\n    cin >> id >> amt;\n    totals[id] += amt;\n  }\n  // Print top k lines formatted accountId:total\n  return 0;\n}\n`
    },
    publicTests: [
      { id: 'pub-1', label: 'Tie break ascending id', stdin: '2 4\nacct_b 40\nacct_a 60\nacct_b 20\nacct_c 30\n', expectedStdout: 'acct_a:60\nacct_b:60' },
      { id: 'pub-2', label: 'Single winner', stdin: '1 3\nu1 10\nu2 25\nu1 10\n', expectedStdout: 'u2:25' }
    ],
    privateTests: [
      { id: 'priv-1', stdin: '3 4\nz 5\na 5\nm 5\na 1\n', expectedStdout: 'a:6\nm:5\nz:5' },
      { id: 'priv-2', stdin: '2 2\nalpha 100\nbeta 100\n', expectedStdout: 'alpha:100\nbeta:100' },
      { id: 'priv-3', stdin: '1 3\nx -5\nx 20\ny 10\n', expectedStdout: 'x:15' }
    ]
  }
];

export function validateCodingProblemBank() {
  if (!problems.length) throw new Error('Coding problem bank must not be empty.');
  const ids = new Set();
  for (const p of problems) {
    if (!p.id || ids.has(p.id)) throw new Error(`Duplicate or missing problem id: ${p.id}`);
    ids.add(p.id);
    if (!Number.isInteger(p.version) || p.version < 1) throw new Error(`Invalid version on ${p.id}`);
    if (!interviewTopics.includes(p.topic)) throw new Error(`Invalid topic on ${p.id}`);
    if (!difficulties.includes(p.difficulty)) throw new Error(`Invalid difficulty on ${p.id}`);
    if (!Array.isArray(p.experienceLevels) || !p.experienceLevels.every(e => experienceLevels.includes(e))) {
      throw new Error(`Invalid experienceLevels on ${p.id}`);
    }
    if (!p.title?.trim() || !p.description?.trim() || !Array.isArray(p.constraints) || !p.constraints.length || !Array.isArray(p.examples) || !p.examples.length) {
      throw new Error(`Incomplete problem specification on ${p.id}`);
    }
    for (const lang of codingLanguages) {
      if (typeof p.starterCode?.[lang] !== 'string' || !p.starterCode[lang].trim()) {
        throw new Error(`Missing ${lang} starter code on ${p.id}`);
      }
    }
    if (!Array.isArray(p.publicTests) || p.publicTests.length < 2) throw new Error(`Need >= 2 publicTests on ${p.id}`);
    if (!Array.isArray(p.privateTests) || p.privateTests.length < 3) throw new Error(`Need >= 3 privateTests on ${p.id}`);
  }
  return true;
}

export function getCodingProblemById(id) {
  return problems.find(p => p.id === id) || null;
}

export function publicCodingProblem(p) {
  if (!p) return null;
  return {
    id: p.id,
    version: p.version,
    bankVersion: CODING_PROBLEM_BANK_VERSION,
    topic: p.topic,
    difficulty: p.difficulty,
    title: p.title,
    description: p.description,
    constraints: p.constraints,
    examples: p.examples,
    starterCode: p.starterCode,
    languages: codingLanguages,
    publicTestCount: p.publicTests.length,
    privateTestCount: p.privateTests.length
  };
}

export function selectCodingProblem({ topics = [], difficulty = 'medium', experienceLevel = 'intermediate', usedProblemIds = [] } = {}) {
  const used = new Set(usedProblemIds);
  const candidates = problems.filter(p => !used.has(p.id));
  if (!candidates.length) return null;

  const targetDiffIdx = difficulties.indexOf(difficulty);
  const scored = candidates.map((p, idx) => {
    let score = 0;
    if (topics.includes(p.topic)) score += 100;
    if (p.experienceLevels.includes(experienceLevel)) score += 20;
    const diffGap = Math.abs(difficulties.indexOf(p.difficulty) - (targetDiffIdx >= 0 ? targetDiffIdx : 1));
    score -= diffGap * 10;
    if (p.topic === topics[0]) score += 5;
    return { p, score, idx };
  });
  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
  return scored[0].p;
}
