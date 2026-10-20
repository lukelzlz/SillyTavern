---
id: PROPOSAL-004
title: SillyTavern Prompt 装配等价性纯数据契约与黄金差分验证 (Prompt Parity Golden Contract & Differential Verification)
status: accepted
author: Agent (文档架构员) & User
date: 2026-10-20
acceptedDate: 2026-10-20
branch: docs/prompt-parity-contract
implementationBranch: feat/prompt-parity-phase1
worktree: ../SillyTavern-prompt-parity
---

# PROPOSAL-004: SillyTavern Prompt 装配等价性纯数据契约与黄金差分验证

- **状态 (Status)**: Draft (草稿，等待用户明确批准后方可开工)
- **实现分支 (Implementation Branch)**: `feat/prompt-parity-phase1`
- **文档分支 (Doc Branch)**: `docs/prompt-parity-contract`
- **关联决策 (Related ADR)**: `docs/decisions/ADR-004-prompt-parity-differential-testing.md`
- **关联前序提案**: `docs/proposals/PROPOSAL-001-server-side-headless-core.md`, `docs/decisions/ADR-001-state-mirror-and-bridge-event-bus.md`, `docs/proposals/PROPOSAL-002-core-authenticated-transport.md`, `docs/proposals/PROPOSAL-003-world-info-parity-contract.md`

---

## 1. 业务背景与问题定义 (Problem Statement)

在 SillyTavern 架构向“服务端有状态核心化（Server-Side Headless Core）”演进的路线中，Prompt 组装（Prompt Assembly / Message Formatting）是位于 World Info 扫描之后、模型推理 API 请求之前的最终关键通路（Critical Path）。

目前在生产环境中，Prompt 组装的主逻辑完全运行在前端浏览器（`public/scripts/openai.js` 的 `prepareOpenAIMessages` 与 `populateChatCompletion`），高度耦合了复杂的排版规则、动态预算扣减、控制提示词穿插、多轮聊天注入、对话范例置顶与提供商格式转换。

### 现状痛点与核心风险
1. **黑盒级装配逻辑散落**：
   - 顺序决策（Ordering）、相对注入（Relative Injection to Main）、绝对深度注入（Absolute Depth / Order）、系统消息合并（`squashSystemMessages`）、连续生成预填（`continuePrefill` / `continueNudge`）、替身伪装（`impersonate`）与安静静默任务（`quietPrompt`）交织在数千行浏览器代码中。
2. **Token 预算分配的时序脆弱性**：
   - 前端采用动态扣减与预算预留（`reserveBudget` / `freeBudget`），包括为回复占位预留 3 Tokens（`<|start|>assistant<|message|>`）、为控制提示词（`controlPrompts`）预留、为 Tool Calling Schema 预分配 Token 等。服务端若缺乏严格的数学模型，极易发生预算分配时序颠倒，导致历史消息多截断一条或少截断一条。
3. **插件与扩展注入边界模糊**：
   - 前端通过 `extensionPrompts` 机制注入 Summary、Author's Note、Vectors Memory，并在 `CHAT_COMPLETION_PROMPT_READY` 事件发射时向第三方扩展暴露完整 `chat` 数组。若服务端在未建立对齐契约前贸然接管，将直接破坏成百上千个社区扩展的运行。
4. **Token 估算欺诈隐患**：
   - 历史审计已证明（见 PROPOSAL-003），在多语言（尤其是 CJK）与特殊标记符混合时，任何基于字符数（`content.length / 4`）或简易规则的伪估算，都会导致 20%~40% 的严重分词偏差，使服务端生成的 Prompt 截断点与前端真实渲染点产生系统性漂移。

因此，在任何真实生成、WS 传输或服务端接管发生之前，必须确立第一阶段的非激活 Prompt 纯数据模型契约，以**从真实前端生产链路录制的黄金测试用例（Golden Fixtures）**为唯一样本，建立严格的深层结构差分套件。

---

## 2. 方案目标与非目标 (Goals & Non-Goals)

### 2.1 核心目标 (Goals)
1. **规范化纯数据模型（Pure Data Model Contract）**：
   - 定义无副作用、无 DOM 依赖、无网络请求的输入契约 `PromptAssemblyInput` 与输出契约 `PromptAssemblyOutput`。
2. **完整覆盖前端装配全生命周期语义**：
   - 覆盖基础排序（Order Indexing）、相对与绝对深度注入（Relative & Absolute Injection）、动态 Token 预算管理（Token Budgeting）、系统消息压缩（Squash System Messages）、工具调用预留（Tools Budget）、生成模式控制（`continue` / `impersonate` / `quiet`）、多模态附件内联（Attachments）以及针对不同 Provider 的请求结构转换。
3. **录制前端生产真实 Payload 建立 Golden Fixtures 库**：
   - 在前端 `CHAT_COMPLETION_PROMPT_READY` 关键锚点处录制入参与最终生成的 `chat` payload，建立零污染的固定夹具库。
4. **离线结构深差分（Offline Deep Structural Diff）**：
   - 实现精确到字段级、角色级、Token 计数级的比对器，测试套件运行期间验证 `diff === 0`。
5. **绝对禁用启发式估算**：
   - 必须先以“录制真实 token counts”或“挂载完全相同的真实 Tokenizer 适配器”为基准，彻底杜绝基于字符长度或经验系数的伪估算。

### 2.2 绝对非目标 (Non-Goals - 阶段一铁律)
- **不激活任何服务端生成接管**：Phase 1 产物绝不替换前端 `prepareOpenAIMessages`，前端依旧是生成调用的唯一真理源（SSOT）。
- **不挂载任何网络 Endpoint 或 WS Bridge 传输**：不暴露 HTTP `/api/prompt/*`，不向 WebSocket 广播装配结果。
- **不触碰真实 LLM API 请求发送**：不调用任何远端供应商（OpenAI, Claude, OpenRouter 等）。
- **不修改第三方插件事件总线机制**：不修改前端的 `eventSource.emit(event_types.CHAT_COMPLETION_PROMPT_READY)` 发射机制，不模拟插件的任意脚本执行环境。
- **不重构既有业务代码**：Phase 1 仅新增独立的数据模型规范、测试套件与差分工具，业务代码零侵入。

---

## 3. 用户故事 (User Stories)

### US-01: 架构与测试工程师的确定性校验
> **作为一个** SillyTavern 核心架构研发人员，<br>
> **我希望** 拥有一套纯数据驱动的 Prompt 组装算法原型和差分测试套件，能够直接读取从浏览器录制的 Golden Fixtures，<br>
> **以便于** 在脱离浏览器 UI、脱离外部模型网络环境的离线单测中，100% 验证服务端算法与前端组装出的 `chat` payload 结构完全一致，杜绝任何上线即回归的风险。

### US-02: 复杂角色卡与深度世界书创作者的体验保障
> **作为一个** 重度依赖 Absolute Depth 注入、Author's Note 插槽与特定 Token 截断的创作者，<br>
> **我希望** 系统在未来演进到服务端装配时，我的消息插槽顺序、系统提示词合并规则、图片多模态附件顺序不产生任何位移，<br>
> **以便于** 保证 LLM 接收到的上下文结构分毫不差，保持角色的记忆精度与输出一致性。

### US-03: 多语言（CJK/代码）用户的长上下文防溢出保障
> **作为一个** 中文与多语言用户，<br>
> **我希望** Prompt 装配机制严格基于真实 Token 分词器或录制 Token 计数值运行预算裁剪，<br>
> **以便于** 在长对话触发上下文上限时，不会因为字符估算错误而导致模型抛出 `context_length_exceeded` 致命错误。

---

## 4. 前端真实生产装配链路全景剖析 (Production Assembly Audit)

基于对 `public/scripts/openai.js` 中 `prepareOpenAIMessages` 与 `populateChatCompletion` 的审计，装配流水线包含以下严格的十大标准装配生命周期阶段 (Ten Canonical Pipeline Stages)：

1. **预算初始化与可用上下文计算 (Budget Initialization)**: 计算初始可用上下文 `budget = max_context - max_tokens`。
2. **基础 Prompt 预处理与模型格式化 (Base Prompts Pre-Formatting)**: 读取 World Info 前后置文本、角色设定、性格、情景及扩展提示词并格式化。
3. **底部引导与特殊控制提示词预算预留 (Priming & Control Prompts Reservation)**: 预留回包引导 Token（默认 3 tokens）及替身（impersonate）、静默（quietPrompt）等控制词预算。
4. **系统/相对提示词拓扑注入 (Relative Injection to Main & System Prompts Placement)**: 执行相对注入 `injectToMain`，按 `start/end` 精准落位或安全降级。
5. **工具调用定义与模式配额预留 (Tool Calling Definition & Schema Token Reservation)**: 判定工具能力并预留工具 Schema 及其调用上下文的 Token。
6. **续写与预填控制处理 (Continue Prefill / Nudge Prompt Handling)**: 处理 `continue` 模式下的尾消息拆分与预填引导。
7. **绝对深度与优先级逆序分层合并 (Absolute Depth & Order Layered Injection)**: 按 `depth (0..maxDepth)` 分层、同层按 `order` 降序、同 `order` 按 `system -> user -> assistant` 拼接后插入。
8. **对话历史与范例反向滑动窗口裁剪 (Dialogue Examples & Chat History Reverse Sliding Window Truncation)**: 根据 `pin_examples` 策略逆序装配历史消息，精准裁切超限消息。
9. **系统消息安全合并 (Squash System Messages with Name & Whitelist Safeguards)**: 合并连续未命名的 system 消息，严格保护保留字与具名系统消息。
10. **插件就地修改钩子触发与提供商转换 (Plugin Ready Hook Emission & Provider-Specific Dialect Transformation)**: 触发插件钩子完成就地回写，并执行 Provider 特定方言转换。

```
[前端 prepareOpenAIMessages 流程图]
   │
   ├── 1. 预算初始化: setTokenBudget(max_context, max_tokens) -> budget = max_context - max_tokens
   │
   ├── 2. 基础 Prompt 预处理: preparePromptsForChatCompletion
   │      - WorldInfo 前后置、charDescription、charPersonality、scenario、impersonate、quietPrompt、bias
   │      - ExtensionPrompts 映射: summary(1_memory), authorsNote(2_floating), vectors(3/4), smartContext
   │
   ├── 3. 装配 populateChatCompletion
   │      ├── 3.1 预留底部回包引导 Token: reserveBudget(3)
   │      ├── 3.2 顺序放入基础 Prompt: worldInfoBefore -> main -> worldInfoAfter -> charDescription -> charPersonality -> scenario -> personaDescription
   │      ├── 3.3 构造 controlPrompts 集合:
   │      │       - impersonate (若 type === 'impersonate')
   │      │       - quietPrompt (若存在内容，附加 quietImage)
   │      │       - 预留预算: reserveBudget(controlPrompts)
   │      ├── 3.4 注入 System Prompts (nsfw, jailbreak) 与 User Relative Prompts
   │      ├── 3.5 相对注入 injectToMain:
   │      │       - 若 main 存在: 插入到 main 的 start / end
   │      │       - 若 main 为绝对注入: 将相对 Prompt 降级拷贝为与 main 同 depth/order 的绝对 Prompt
   │      ├── 3.6 工具调用预算预留: ToolManager.canPerformToolCalls -> reserveBudget(toolTokens)
   │      ├── 3.7 连续生成续写处理 (type === 'continue'):
   │      │       - 若 continue_prefill: 弹出最后消息，附加 assistant_prefill，压入 controlPrompts 并 reserveBudget
   │      ├── 3.8 绝对深度注入合并: populationInjectionPrompts(absolutePrompts, messages)
   │      │       - 按 depth (0..maxDepth) 分层
   │      │       - 同层按 order 降序 (高优先级在前)
   │      │       - 同 order 按角色 system -> user -> assistant 拼接后插入对应 index
   │      ├── 3.9 对话历史与范例填充:
   │      │       - pin_examples 为 true: 先 populateDialogueExamples，后 populateChatHistory
   │      │       - pin_examples 为 false: 先 populateChatHistory，后 populateDialogueExamples
   │      │       - populateChatHistory 内部逆序遍历 (最新消息优先)，canAfford 则放入，否则截断中断
   │      │       - 处理多模态附件 (media / inline images)、工具调用回显 (toolCall / toolResult)
   │      └── 3.10 控制提示词入栈: freeBudget(controlPrompts) -> chatCompletion.add(controlPrompts)
   │
   ├── 4. 压缩系统消息: oai_settings.squash_system_messages -> chatCompletion.squashSystemMessages()
   │      - 遍历打平后的消息，合并连续未命名的 system 消息（排除 newMainChat, newChat, groupNudge）
   │
   ├── 5. 触发事件钩子: emit(CHAT_COMPLETION_PROMPT_READY, { chat, dryRun })
   │
   └── 6. Provider 特性转换 (src/prompt-converters.js & src/endpoints/backends/chat-completions.js)
          - Claude (convertClaudeMessages, addAssistantPrefix, caching)
          - Google / Gemini (convertGooglePrompt, thoughtSignatures)
          - Mistral, Cohere, OpenRouter (caching, tool call reasoning injection)
```

---

## 5. 规范输入与输出纯数据契约 (Canonical Data Contracts)

### 5.1 输入模型：`PromptAssemblyInput`

```typescript
/**
 * Phase 1 纯数据 Prompt 装配输入契约
 */
export interface PromptAssemblyInput {
  // 1. 基础环境与模型设置
  settings: {
    source: string; // 'openai' | 'claude' | 'openrouter' | 'makersuite' 等
    model: string;
    maxContext: number;
    maxTokens: number;
    squashSystemMessages: boolean;
    pinExamples: boolean;
    continuePrefill: boolean;
    assistantPrefill: string;
    assistantImpersonation: string;
    continueNudgePrompt: string;
    newChatPrompt: string;
    newGroupChatPrompt: string;
    sendIfEmpty: string;
    namesBehavior: 'none' | 'completion' | 'header';
    scenarioFormat: string;
    personalityFormat: string;
    groupNudgePrompt: string;
  };

  // 2. 装配控制模式
  generationControl: {
    type: 'normal' | 'continue' | 'impersonate' | 'quiet';
    bias: string;
    quietPrompt: string;
    quietImage?: string;
    cyclePrompt?: string; // continue 续写上一轮提示
    dryRun: boolean;
  };

  // 3. 角色与实体上下文
  characterContext: {
    name1: string; // User Name
    name2: string; // Character Name
    charDescription: string;
    charPersonality: string;
    scenario: string;
    personaDescription: string;
    systemPromptOverride?: string;
    jailbreakPromptOverride?: string;
    selectedGroup?: string | null;
  };

  // 4. 世界书插槽投递结果 (对接 PROPOSAL-003 输出)
  worldInfo: {
    worldInfoBefore: string;
    worldInfoAfter: string;
  };

  // 5. 预排序与预定义的 Prompt 集合
  prompts: Array<{
    identifier: string;
    role: 'system' | 'user' | 'assistant';
    content: string;
    name?: string;
    system_prompt?: boolean;
    injection_position: 'relative' | 'absolute';
    injection_depth?: number;
    injection_order?: number;
    position?: 'start' | 'end'; // Relative 注入目标方位
    disabled?: boolean;
    extension?: boolean;
    forbid_overrides?: boolean;
  }>;

  // 6. 扩展注入内容 (Extension Prompts)
  extensionPrompts: {
    memory?: { value: string; role: number; position: number }; // summary
    floatingPrompt?: { value: string; role: number; position: number }; // authorsNote
    vectorsMemory?: { value: string; position: number };
    vectorsDataBank?: { value: string; role: number; position: number };
    [key: string]: any;
  };

  // 7. 对话历史与范例
  chatHistory: Array<{
    role: 'system' | 'user' | 'assistant' | 'tool';
    content: string;
    name?: string;
    media?: Array<{ type: 'image' | 'video' | 'audio'; url: string }>;
    mediaDisplay?: 'list' | 'gallery';
    mediaIndex?: number;
    invocations?: Array<{
      id: string;
      name: string;
      parameters: string;
      result?: string;
      reasoning?: string;
    }>;
    signature?: string;
    reasoning?: string;
    tool_calls?: any[];
  }>;

  messageExamples: Array<
    Array<{
      role: 'system' | 'user' | 'assistant';
      content: string;
      name?: string;
    }>
  >;

  // 8. 辅助工具上下文
  toolsContext?: {
    canPerformToolCalls: boolean;
    toolsSchema?: any[];
  };

  // 9. 真实录制 Token 映射表 (Phase 1 差分必备)
  // 键格式: `${role}:${sha256(content)}` 或特定的 identifier
  recordedTokenCounts: Record<string, number>;
}
```

### 5.2 输出模型：`PromptAssemblyOutput`

```typescript
/**
 * Phase 1 纯数据装配输出结构
 */
export interface PromptAssemblyOutput {
  // 1. 最终扁平化的 Chat Completion 消息列表 (同 CHAT_COMPLETION_PROMPT_READY payload)
  chat: Array<{
    role: 'system' | 'user' | 'assistant' | 'tool';
    content: string;
    name?: string;
    tool_calls?: any[];
    tool_call_id?: string;
    signature?: string;
    reasoning?: string;
  }>;

  // 2. 详细审计与中间态追踪 (Deep Trace)
  metadata: {
    totalBudget: number;
    tokensUsed: number;
    remainingTokens: number;
    reservedTokens: {
      replyPriming: number; // 默认 3
      controlPrompts: number;
      tools: number;
      newChatMessage: number;
    };
    droppedHistoryCount: number; // 因预算超限被截断的历史消息数
    squashedCount: number; // 被合并的 system 消息数量
    injectedPromptsCount: number; // 绝对深度注入的消息数
    timingLog: Array<{ step: string; timestamp: number }>;
  };

  // 3. Provider 适配器转换结果 (离线验证)
  providerTransforms?: {
    claude?: any;
    gemini?: any;
    openrouter?: any;
  };
}
```

---

## 6. Token 预算与对齐基准铁律 (Token Adapter Hard Rule)

1. **绝对禁止伪估算**：
   - 任何类似于 `Math.ceil(text.length / 3.5)`、`byteLength` 启发式规则在 Phase 1 严禁用于声明“等价性”；
   - 启发式规则只能作为未配置 Tokenizer 时的降级兜底，且必须在输出 metadata 中标记 `isEstimated: true` 并阻断差分通过。
2. **Phase 1 差分双轨标准**：
   - **轨道 A（录制真实 Token 数）**：在录制 Golden Fixture 时，完整记录前端每个 Prompt、每条历史消息、每条系统注入的 `countAsync` 真实数值，并随 fixture 一同持久化。装配引擎直接读取录制计数，消除分词器跨环境实现差异；
   - **轨道 B（挂载相同 Tokenizer 适配器）**：在 Node 环境下挂载与前端一致的 `tiktoken`、`sentencepiece`、`claude.json` 真实词表。若环境未正确载入对应词表，测试用例强制 `throw Error`，坚决不降级为字符计数。

---

## 7. 黄金夹具库设计与录制规范 (Golden Fixtures Specification)

夹具文件存储在 `tests/fixtures/prompt-parity/` 目录下，采用 JSON 格式存储：

### 7.1 必须覆盖的八大典型场景夹具 (Mandatory Scenarios)
1. `GF-PROMPT-01-standard-chat.json`: 标准单人对话，常规预算，包含 WorldInfo、Description、Scenario 与常规对话历史。
2. `GF-PROMPT-02-relative-injection.json`: 包含 Summary / Author's Note 相对注入（`position: 'start' | 'end'`），验证 `injectToMain` 的精准落位。
3. `GF-PROMPT-03-absolute-depth-order.json`: 包含多个多层深度（Depth 0, 1, 4）和优先级（Order 100, 50）的 Prompt，验证逆序插入、排序与合并算法。
4. `GF-PROMPT-04-budget-exhaustion.json`: 包含 50+ 轮长文本历史，Token 预算极度吃紧，验证逆序裁剪临界点（不多截一条，不少截一条）。
5. `GF-PROMPT-05-squash-system-messages.json`: 连续 5 条系统消息（部分具名、部分不具名、部分为保留字如 `newMainChat`），验证合并规则与 Token 重新计算。
6. `GF-PROMPT-06-tools-and-reasoning.json`: 包含 Tool Calls、Tool Results 与 Interleaved Reasoning 签名，验证工具调用的 Token 预扣与插槽结构。
7. `GF-PROMPT-07-continue-impersonate-quiet.json`: 交叉验证续写（`continue_prefill` 与 `continue_nudge`）、替身伪装（`impersonate`）与静默摘要任务（`quietPrompt`）。
8. `GF-PROMPT-08-multimodal-and-provider-transforms.json`: 包含图片附件内联（`inlineMediaAttachment`）、Claude 提示词缓存标记与 Gemini 思考签名转换。

### 7.2 夹具数据结构标准
```json
{
  "fixtureId": "GF-PROMPT-02-relative-injection",
  "description": "验证 Author's Note 与 Summary 对 Main 的相对插入及降级处理",
  "recordedAt": "2026-10-20T10:00:00Z",
  "clientVersion": "1.12.x",
  "input": { /* 符合 PromptAssemblyInput 的全量数据 */ },
  "expectedOutput": {
    "chat": [ /* 前端真实 CHAT_COMPLETION_PROMPT_READY 时的完整 chat 数组 */ ],
    "metadata": { /* 关键统计信息 */ }
  }
}
```

---

## 8. 验收准则与差分矩阵 (Acceptance Criteria & Diff Matrix)

### 8.1 八大黄金差分断言体系 (8 Golden Differential Assertions)
差分比对器必须对两端计算产物执行以下 8 项零误差深度断言：
1. **消息序列长度与裁剪截断点断言 (Message Count & Truncation Invariant)**：两端装配出的消息总数相同，因预算超限被截断的历史消息起止位置 100% 相同。
2. **角色枚举与时序对齐断言 (Role Sequence & Alignment)**：每个索引位置的消息 `role`（`system`、`user`、`assistant`、`tool`）严格对齐。
3. **文本内容与哈希恒定断言 (Content Text & Hash Invariant)**：每条消息的文本内容 `sha256` 签名完全匹配，杜绝任何意外的空格、换行符差异。
4. **相对注入与绝对深度槽位拓扑断言 (Relative & Absolute Depth Slot Topological Invariant)**：Author's Note、Summary、绝对深度提示词的最终索引与目标深度一致。
5. **系统消息合并与白名单排除断言 (Squashed System Messages & Exclusion Whitelist)**：合并后的系统文本完全一致，白名单保留项（`newMainChat` 等）未被误合并。
6. **成对工具调用与思考签名完整性断言 (Tool Call Pairs & Interleaved Reasoning Invariant)**：`tool_calls` 与对应 `tool_call_id` 成对保留，思考签名不丢失。
7. **多模态附件内联与几何排版断言 (Multimodal Inline Media & Layout Structure)**：图片、多模态媒体 URL 及其在 content 数组中的拓扑结构无偏差。
8. **Token 预算分配与元数据审计对齐断言 (Token Budget Accounting & Trace Metadata Parity)**：装配过程报告的已用 Token、剩余 Token、预留 Token 绝对相等。

### 8.2 插件 CHAT_COMPLETION_PROMPT_READY 原地修改语义保护
1. **夹具纯净性真理源约定**：Phase 1 的 Golden Fixture 必须录制在触发该事件前/纯净装配完成的 `chat` 数组，作为装配算法对齐的纯等价性真理源。
2. **强可变性与拦截回写保证**：根据 PROPOSAL-001 与 ADR-001 规范，`CHAT_COMPLETION_PROMPT_READY` 赋予第三方插件修改 `chat` 数组的入参引用是强可变的（Mutable & In-Place）。任何未来的服务端装配必须保留“推回前端触发修改 -> 接收就地修改后的 `chat` 数组 -> 校验后发送”的完整拦截回写语义，严禁私自绕过或降级为只读副本。

### 8.3 八大测试场景矩阵 (Test Scenarios Matrix)

| 场景编号 | 场景名称 | 关键验证点 | 允许差异 (Tolerated Diff) | 判定通过标准 |
| :--- | :--- | :--- | :--- | :--- |
| **AC-01** | 核心排序与相对注入 | `main`, `worldInfoBefore/After`, `authorsNote`, `summary` 的消息在数组中的相对索引 | **0 差异** (深比较完全相同) | 消息顺序与内容完全一致 |
| **AC-02** | 绝对深度注入层级 | `injection_depth` 与 `injection_order` 分组，角色 `system -> user -> assistant` 拼接 | **0 差异** | 注入深度与拼接内容逐字完全一致 |
| **AC-03** | 预算截断临界点 | 消息池逆序放入时，最后一条恰好能放入 / 溢出被截断的历史消息标识 | **0 差异** | 保留的历史消息列表及切片点 100% 吻合 |
| **AC-04** | 系统消息合并 (Squash) | 连续不具名 system 消息合并换行符 `\n`，`newMainChat` 等保留关键字不被合并 | **0 差异** | 合并后的 `role`, `content`, `name` 完全吻合 |
| **AC-05** | 控制分支逻辑 | `type` 为 `continue`, `impersonate`, `quiet` 时的特殊 Prompt 置底与预留 | **0 差异** | 控制提示词位置及内容完全吻合 |
| **AC-06** | 工具与多模态结构 | `tool_calls`, `tool_call_id`, `media` 附件字段保留 | **0 差异** | 结构与嵌套属性完全对齐 |
| **AC-07** | 离线执行性能 | 纯数据模型在 Node 环境下执行 100 条历史组装的耗时 | `< 5ms` | 纯内存计算无异步 I/O 阻塞 |

---

## 9. 回滚与隔离设计 (Rollback & Isolation)

1. **零代码污染保证**：
   - Phase 1 的所有实现代码与差分比对器仅存放在 `src/core/prompt/`（纯数据逻辑）与 `tests/prompt-parity/` 目录下；
   - 绝不修改现存的 `public/scripts/openai.js`、`src/endpoints/openai.js` 或任何既有生产文件。
2. **物理切断（Kill-Switch by Nature）**：
   - 因为第一阶段是严格的“非激活契约”，没有路由、没有 WS 广播、没有前端调用切流，回滚方案即为：**直接移除新增目录或废弃该分支，主干生产运行 0 风险、0 影响**。
3. **前置门禁约束**：
   - 只有在 8 大黄金夹具 100% 通过深差分（`diff === 0`），且取得用户签字确认（Accepted）后，方可启动 Phase 2（服务端逐步接管与影子双轨遥测）。
