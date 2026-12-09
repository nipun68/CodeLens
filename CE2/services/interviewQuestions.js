// Fixed, objectively scored questions. The session snapshots the selected items
// so editing the bank cannot change the result of an interview already started.
const bank = {
  algorithms: {
    easy: ['Which structure provides FIFO removal?', ['Stack', 'Queue', 'Binary search tree'], 1],
    medium: ['Which search finds the fewest edges between two vertices in an unweighted graph?', ['Depth-first search', 'Binary search', 'Breadth-first search'], 2],
    hard: ['All edge weights are nonnegative. Which algorithm finds single-source shortest paths using a min-priority queue?', ['Dijkstra', 'Kruskal', 'Depth-first search'], 0]
  },
  databases: {
    easy: ['Which database constraint prevents two rows from sharing the same email value?', ['Foreign key', 'Unique constraint', 'Default value'], 1],
    medium: ['Which index best supports equality on accountId followed by a range on createdAt?', ['{ createdAt: 1 }', '{ accountId: 1, createdAt: 1 }', '{ status: 1, createdAt: 1 }'], 1],
    hard: ['Two transactions read the same snapshot, then update different rows and violate a shared invariant. What anomaly occurred?', ['Dirty read', 'Lost update', 'Write skew'], 2]
  },
  systems: {
    easy: ['Which response code indicates that a client exceeded a request rate limit?', ['429', '401', '404'], 0],
    medium: ['What prevents duplicate effects when a client retries a payment request?', ['A longer timeout', 'A new request ID each time', 'A durably recorded idempotency key'], 2],
    hard: ['How can a service atomically record an order and its pending event in one database?', ['Publish first, then commit', 'Use a transactional outbox', 'Retry both operations independently'], 1]
  }
};

export const interviewTopics = Object.keys(bank);
export const experienceLevels = ['beginner', 'intermediate', 'advanced'];
export const difficulties = ['easy', 'medium', 'hard'];

export function selectQuestions(topics, difficulty) {
  return topics.map(topic => {
    const [prompt, options, correctIndex] = bank[topic][difficulty];
    return { topic, prompt, options, correctIndex };
  });
}
