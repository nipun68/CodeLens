import React, { useState } from 'react';
import { LockKeyhole, Crown, ArrowRight } from 'lucide-react';

function ProVisualizerGate({ title, onUpgrade }) {
  return (
    <div className="ds-gate">
      <LockKeyhole size={22} />
      <h4>{title} Visualizer requires Pro</h4>
      <p>Free includes the interactive Array visualizer. Upgrade to CodeLens Pro to explore Stack, Queue, Linked List, Min-Heap, Binary Tree, and Graph operations.</p>
      <button type="button" className="ds-btn ds-btn-primary" onClick={onUpgrade}>
        <Crown size={14} /> Upgrade to Pro <ArrowRight size={14} />
      </button>
    </div>
  );
}

export default function Algorithms({ account, navigate }) {
  const allowedVisualizers = account?.entitlements?.features?.visualizers || ['array'];
  const isAllowed = (key) => allowedVisualizers.includes(key);

  // 1. Array State (Free + Pro)
  const [arrayItems, setArrayItems] = useState([10, 25, 40, 75]);
  const [arrayValInput, setArrayValInput] = useState('');
  const [arrayIdxInput, setArrayIdxInput] = useState('');
  const [arrayLog, setArrayLog] = useState({ text: 'Ready. Insert or delete elements to inspect O(1)/O(n) shifts.', icon: '⚡' });
  const [arrayHighlight, setArrayHighlight] = useState(null);

  // 2. Stack State (Pro)
  const [stackItems, setStackItems] = useState([5, 12, 28]);
  const [stackInput, setStackInput] = useState('');
  const [stackLog, setStackLog] = useState({ text: 'LIFO Stack ready. Push or pop elements.', icon: '🥞' });
  const [stackHighlight, setStackHighlight] = useState(null);

  // 3. Queue State (Pro)
  const [queueItems, setQueueItems] = useState([15, 30, 45]);
  const [queueInput, setQueueInput] = useState('');
  const [queueLog, setQueueLog] = useState({ text: 'FIFO Queue ready. Enqueue or dequeue elements.', icon: '🚶' });
  const [queueHighlight, setQueueHighlight] = useState(null);

  // 4. Linked List State (Pro)
  const [listItems, setListItems] = useState([34, 10, 20, 30]);
  const [listInput, setListInput] = useState('');
  const [listLog, setListLog] = useState({ text: 'Singly Linked List ready.', icon: '🔗' });
  const [listHighlight, setListHighlight] = useState(null);

  // 5. Min-Heap State (Pro)
  const [heapItems, setHeapItems] = useState([10, 24, 18, 42, 31]);
  const [heapInput, setHeapInput] = useState('');
  const [heapLog, setHeapLog] = useState({ text: 'Min-Heap ready. Root is always minimum.', icon: '⛰️' });

  // 6. Binary Tree (BST) State (Pro)
  const [treeNodes, setTreeNodes] = useState([40, 20, 60, 10, 30, 50, 70]);
  const [treeInput, setTreeInput] = useState('');
  const [treeLog, setTreeLog] = useState({ text: 'Binary Search Tree level-order view ready.', icon: '🌳' });

  // 7. Graph Adjacency State (Pro)
  const [graphEdges, setGraphEdges] = useState([['A', 'B'], ['A', 'C'], ['B', 'D'], ['C', 'D']]);
  const [graphFrom, setGraphFrom] = useState('');
  const [graphTo, setGraphTo] = useState('');
  const [graphLog, setGraphLog] = useState({ text: 'Undirected Graph ready. Add edges to explore adjacency.', icon: '🕸️' });

  const goUpgrade = () => navigate?.('subscription');

  // ---- Array Handlers ----
  const handleArrayInsert = () => {
    if (!arrayValInput.trim()) return;
    const val = isNaN(Number(arrayValInput)) ? arrayValInput.trim() : Number(arrayValInput);
    const idx = arrayIdxInput.trim() === '' ? arrayItems.length : Math.max(0, Math.min(arrayItems.length, parseInt(arrayIdxInput, 10) || 0));
    const updated = [...arrayItems];
    updated.splice(idx, 0, val);
    setArrayItems(updated);
    setArrayHighlight(idx);
    setArrayLog({ text: `Inserted "${val}" at index ${idx}. Time Complexity: ${idx === arrayItems.length ? 'O(1)' : 'O(n)'}`, icon: '⚡' });
    setArrayValInput('');
    setArrayIdxInput('');
    setTimeout(() => setArrayHighlight(null), 1200);
  };

  const handleArrayDelete = () => {
    if (arrayItems.length === 0) return;
    const idx = arrayIdxInput.trim() === '' ? arrayItems.length - 1 : Math.max(0, Math.min(arrayItems.length - 1, parseInt(arrayIdxInput, 10) || 0));
    const val = arrayItems[idx];
    setArrayItems(arrayItems.filter((_, i) => i !== idx));
    setArrayLog({ text: `Deleted "${val}" at index ${idx}. Time Complexity: ${idx === arrayItems.length - 1 ? 'O(1)' : 'O(n)'}`, icon: '🗑️' });
    setArrayIdxInput('');
  };

  // ---- Stack Handlers ----
  const handleStackPush = () => {
    if (!stackInput.trim()) return;
    const val = isNaN(Number(stackInput)) ? stackInput.trim() : Number(stackInput);
    setStackItems([...stackItems, val]);
    setStackHighlight(stackItems.length);
    setStackLog({ text: `Pushed "${val}" to top of stack. Time Complexity: O(1)`, icon: '🥞' });
    setStackInput('');
    setTimeout(() => setStackHighlight(null), 1200);
  };

  const handleStackPop = () => {
    if (stackItems.length === 0) return setStackLog({ text: 'Stack Underflow: empty.', icon: '⚠️' });
    const val = stackItems[stackItems.length - 1];
    setStackItems(stackItems.slice(0, -1));
    setStackLog({ text: `Popped "${val}". Time Complexity: O(1)`, icon: '📥' });
  };

  // ---- Queue Handlers ----
  const handleQueueEnqueue = () => {
    if (!queueInput.trim()) return;
    const val = isNaN(Number(queueInput)) ? queueInput.trim() : Number(queueInput);
    setQueueItems([...queueItems, val]);
    setQueueHighlight(queueItems.length);
    setQueueLog({ text: `Enqueued "${val}" at rear. Time Complexity: O(1)`, icon: '🚶' });
    setQueueInput('');
    setTimeout(() => setQueueHighlight(null), 1200);
  };

  const handleQueueDequeue = () => {
    if (queueItems.length === 0) return setQueueLog({ text: 'Queue Underflow: empty.', icon: '⚠️' });
    const val = queueItems[0];
    setQueueItems(queueItems.slice(1));
    setQueueLog({ text: `Dequeued "${val}" from front. Time Complexity: O(1)`, icon: '🏃' });
  };

  // ---- Linked List Handlers ----
  const handleListAppend = () => {
    if (!listInput.trim()) return;
    const val = isNaN(Number(listInput)) ? listInput.trim() : Number(listInput);
    setListItems([...listItems, val]);
    setListHighlight(listItems.length);
    setListLog({ text: `Appended "${val}" to linked list. Time Complexity: O(n)`, icon: '🔗' });
    setListInput('');
    setTimeout(() => setListHighlight(null), 1200);
  };

  const handleListPrepend = () => {
    if (!listInput.trim()) return;
    const val = isNaN(Number(listInput)) ? listInput.trim() : Number(listInput);
    setListItems([val, ...listItems]);
    setListHighlight(0);
    setListLog({ text: `Prepended "${val}" at head. Time Complexity: O(1)`, icon: '🔗' });
    setListInput('');
    setTimeout(() => setListHighlight(null), 1200);
  };

  const handleListDeleteHead = () => {
    if (listItems.length === 0) {
      setListLog({ text: 'Linked List is already empty.', icon: '⚠️' });
      return;
    }
    const val = listItems[0];
    setListItems(listItems.slice(1));
    setListLog({ text: `Deleted head "${val}". Time Complexity: O(1)`, icon: '✂️' });
  };

  const handleListClear = () => {
    setListItems([]);
    setListLog({ text: 'Cleared linked list. Time Complexity: O(1)', icon: '🧹' });
  };

  return (
    <div className="ds-page">
      {/* Header section with accent bar */}
      <div className="ds-header">
        <div className="ds-title-row">
          <span className="ds-accent-bar" />
          <h2 className="ds-heading">Data Structure Visualizer</h2>
        </div>
        <p className="ds-subtitle">
          Interact with Array, Stack, Queue and Linked List — watch state change visually at each operation.
        </p>
      </div>

      {/* 2x2 Interactive Visualizer Grid */}
      <div className="ds-grid">
        {/* Card 1: Array */}
        <div className="ds-card">
          <div className="ds-card-top">
            <div className="ds-card-title">
              <span className="ds-card-emoji">📦</span>
              <h3>Array</h3>
            </div>
          </div>

          <div className="ds-controls">
            <input 
              type="text" 
              placeholder="Value to insert" 
              className="ds-input"
              value={arrayValInput}
              onChange={e => setArrayValInput(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') handleArrayInsert(); }}
            />
            <input 
              type="text" 
              placeholder="Index" 
              className="ds-input ds-input-sm"
              value={arrayIdxInput}
              onChange={e => setArrayIdxInput(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') handleArrayInsert(); }}
            />
            <button className="ds-btn ds-btn-primary" onClick={handleArrayInsert}>
              Insert
            </button>
            <button className="ds-btn ds-btn-outline" onClick={handleArrayDelete}>
              Delete at Index
            </button>
            <button className="ds-btn ds-btn-danger" onClick={handleArrayClear}>
              Clear
            </button>
          </div>

          <div className="ds-stage ds-stage-array">
            {arrayItems.length === 0 ? (
              <span className="ds-empty-msg">Array is empty. Insert a value above.</span>
            ) : (
              <div className="ds-array-row">
                {arrayItems.map((val, idx) => (
                  <div key={idx} className={`ds-array-cell ${arrayHighlight === idx ? 'cell-highlight' : ''}`}>
                    <div className="ds-cell-box">{val}</div>
                    <span className="ds-cell-idx">[{idx}]</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="ds-log-bar">
            <span className="ds-log-icon">{arrayLog.icon}</span>
            <span className="ds-log-text">{arrayLog.text}</span>
          </div>
        </div>

        {/* Card 2: Stack */}
        <div className="ds-card">
          <div className="ds-card-top">
            <div className="ds-card-title">
              <span className="ds-card-emoji">🥞</span>
              <h3>Stack</h3>
            </div>
            <span className="ds-badge ds-badge-mint">LIFO</span>
          </div>

          <div className="ds-controls">
            <input 
              type="text" 
              placeholder="Value to push" 
              className="ds-input"
              value={stackInput}
              onChange={e => setStackInput(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') handleStackPush(); }}
            />
            <button className="ds-btn ds-btn-primary" onClick={handleStackPush}>
              Push
            </button>
            <button className="ds-btn ds-btn-outline" onClick={handleStackPop}>
              Pop
            </button>
            <button className="ds-btn ds-btn-outline" onClick={handleStackPeek}>
              Peek
            </button>
            <button className="ds-btn ds-btn-danger" onClick={handleStackClear}>
              Clear
            </button>
          </div>

          <div className="ds-stage ds-stage-stack">
            {stackItems.length === 0 ? (
              <span className="ds-empty-msg">Stack is empty. Push a value above.</span>
            ) : (
              <div className="ds-stack-col">
                {/* Render from top to bottom */}
                {[...stackItems].reverse().map((val, revIdx) => {
                  const actualIdx = stackItems.length - 1 - revIdx;
                  const isTop = revIdx === 0;
                  return (
                    <div key={actualIdx} className={`ds-stack-cell ${stackHighlight === actualIdx ? 'cell-highlight' : ''}`}>
                      {isTop && <span className="ds-pill-top">TOP</span>}
                      <div className={`ds-cell-box ${isTop ? 'box-top' : ''}`}>{val}</div>
                      <span className="ds-cell-idx">[{actualIdx}]</span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="ds-log-bar">
            <span className="ds-log-icon">{stackLog.icon}</span>
            <span className="ds-log-text">{stackLog.text}</span>
          </div>
        </div>

        {/* Card 3: Queue */}
        <div className="ds-card">
          <div className="ds-card-top">
            <div className="ds-card-title">
              <span className="ds-card-emoji">🚶</span>
              <h3>Queue</h3>
            </div>
            <span className="ds-badge ds-badge-mint">FIFO</span>
          </div>

          <div className="ds-controls">
            <input 
              type="text" 
              placeholder="Value to enqueue" 
              className="ds-input"
              value={queueInput}
              onChange={e => setQueueInput(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') handleQueueEnqueue(); }}
            />
            <button className="ds-btn ds-btn-primary" onClick={handleQueueEnqueue}>
              Enqueue
            </button>
            <button className="ds-btn ds-btn-outline" onClick={handleQueueDequeue}>
              Dequeue
            </button>
            <button className="ds-btn ds-btn-outline" onClick={handleQueueFront}>
              Front
            </button>
            <button className="ds-btn ds-btn-danger" onClick={handleQueueClear}>
              Clear
            </button>
          </div>

          <div className="ds-stage ds-stage-queue">
            {queueItems.length === 0 ? (
              <span className="ds-empty-msg">Queue is empty. Enqueue a value above.</span>
            ) : (
              <div className="ds-queue-row">
                {queueItems.map((val, idx) => {
                  const isFront = idx === 0;
                  const isRear = idx === queueItems.length - 1;
                  return (
                    <div key={idx} className={`ds-queue-cell ${queueHighlight === idx ? 'cell-highlight' : ''}`}>
                      {isFront && <span className="ds-pill-front">FRONT</span>}
                      {isRear && !isFront && <span className="ds-pill-rear">REAR</span>}
                      {isFront && isRear && <span className="ds-pill-rear ds-pill-rear-dual">REAR</span>}
                      <div className={`ds-cell-box ${isFront ? 'box-front' : isRear ? 'box-rear' : ''}`}>{val}</div>
                      <span className="ds-cell-idx">[{idx}]</span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="ds-log-bar">
            <span className="ds-log-icon">{queueLog.icon}</span>
            <span className="ds-log-text">{queueLog.text}</span>
          </div>
        </div>

        {/* Card 4: Linked List */}
        <div className="ds-card">
          <div className="ds-card-top">
            <div className="ds-card-title">
              <span className="ds-card-emoji">🔗</span>
              <h3>Linked List</h3>
            </div>
            <span className="ds-badge ds-badge-mint">SINGLY</span>
          </div>

          <div className="ds-controls">
            <input 
              type="text" 
              placeholder="Value" 
              className="ds-input"
              value={listInput}
              onChange={e => setListInput(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') handleListAppend(); }}
            />
            <button className="ds-btn ds-btn-primary" onClick={handleListAppend}>
              Append
            </button>
            <button className="ds-btn ds-btn-outline" onClick={handleListPrepend}>
              Prepend
            </button>
            <button className="ds-btn ds-btn-outline" onClick={handleListDeleteHead}>
              Delete Head
            </button>
            <button className="ds-btn ds-btn-danger" onClick={handleListClear}>
              Clear
            </button>
          </div>

          <div className="ds-stage ds-stage-list">
            {listItems.length === 0 ? (
              <span className="ds-empty-msg">List is empty (NULL). Append a node above.</span>
            ) : (
              <div className="ds-list-row">
                {listItems.map((val, idx) => {
                  const isHead = idx === 0;
                  return (
                    <React.Fragment key={idx}>
                      <div className={`ds-node-wrapper ${listHighlight === idx ? 'cell-highlight' : ''}`}>
                        {isHead && <span className="ds-pill-head">HEAD</span>}
                        <div className="ds-node-capsule">
                          <span className="ds-node-val">{val}</span>
                          <span className="ds-node-sep">|</span>
                          <span className="ds-node-ptr">next</span>
                          <span className="ds-node-arrow">➔</span>
                        </div>
                      </div>
                    </React.Fragment>
                  );
                })}
                <div className="ds-node-null">NULL</div>
              </div>
            )}
          </div>

          <div className="ds-log-bar">
            <span className="ds-log-icon">{listLog.icon}</span>
            <span className="ds-log-text">{listLog.text}</span>
          </div>
        </div>
      </div>
    </div>
  );
}
