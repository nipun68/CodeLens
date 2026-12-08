# CodeLens AI Assistants: XYZ & CodeLens AI Mentor

CodeLens provides two separate AI assistants backed by [`server/services/aiAssistantService.js`](../server/services/aiAssistantService.js).

## 1. XYZ — Website Help Assistant

- **Purpose**: Product guidance, navigation help, Free vs Pro vs Pro Max explanation, Razorpay billing statuses, execution/visualizer troubleshooting, and account security FAQs.
- **Knowledge Grounding**: Uses [`server/services/xyzKnowledgeService.js`](../server/services/xyzKnowledgeService.js) (`retrieveXyzKnowledge()`) to inject top-matching excerpts from approved CodeLens documentation into the system context.
- **Security Boundaries**:
  - Cannot invent undocumented features.
  - Cannot view other users' data or execute privileged account/billing actions.
  - Uses its own separate quota (`AI_XYZ_FREE_QUOTA`, `AI_XYZ_PRO_QUOTA`).
- **UI**: Floating launcher (`Ask XYZ`) + accessible chat drawer (`client/src/components/XyzHelpWidget.jsx`) with welcome card, suggested questions, history, loading/error/retry states, and clear-chat action.

## 2. CodeLens AI Mentor

- **Purpose**: Programming education, Data Structures & Algorithms (Stack, Queue, Heap, Tree, Graph, Linked List, Hash Table), Big-O complexity, progressive hints (`hint` mode), error diagnostics, practice generation, and Pro interview preparation.
- **Strict Anti-Fabrication Contract**:
  - `buildStructuredCodeContext()` explicitly sets `Code Executed Flag: TRUE | FALSE`.
  - When `executed === false`, AI Mentor is strictly instructed to state that its analysis is **static inspection only** and must never fabricate stdout, variable values, memory states, or execution trace steps.
  - Replies include provenance badges (`Static Code Explanation`, `Compiler Diagnostics`, `Runtime Output`, `Instrumented Execution Trace`, `AI-Generated Suggestions`).
- **UI**: Dedicated page (`#mentor`, `client/src/pages/AiMentor.jsx`) with conversation sidebar, mode selector, optional source context attachment, and `AiUsageIndicator`.

## 3. Career Goal Mode

Implemented in [`server/services/careerGoalService.js`](../server/services/careerGoalService.js) and `client/src/pages/CareerGoal.jsx` (`#career`):

- Target roles: Software Engineer Intern, Backend Developer, AI/ML Engineer, Data Science Intern, Machine Learning Engineer, or Custom.
- Features: Interactive skill self-assessment, automatic weak-topic detection (`< 60%`), topic roadmap checklist, weekly objectives, DSA focus tags, project recommendations, and Pro-expanded interview questions.
- **Explicit Disclaimer**: Career Goal Mode does not guarantee job placement or interview selection.
