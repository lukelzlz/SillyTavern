---
id: ADR-004
title: Prompt 组装等价性纯数据契约与离线黄金差分架构
status: accepted
author: Agent (文档架构员) & User
date: 2026-10-20
acceptedDate: 2026-10-20
branch: docs/prompt-parity-contract
implementationBranch: feat/prompt-parity-phase1
worktree: ../SillyTavern-prompt-parity
relatedProposals:
  - docs/proposals/PROPOSAL-004-prompt-parity-golden-contract.md
  - docs/proposals/PROPOSAL-003-world-info-parity-contract.md
  - docs/proposals/PROPOSAL-001-server-side-headless-core.md
---

# ADR-004: Prompt 组装等价性纯数据契约与离线黄金差分架构

## 1. 决策背景 (Context)

在将 SillyTavern 提示词构建（Prompt Assembly）下沉至服务端的演进过程中，前端 `public/scripts/openai.js` 与 `prompt-manager.js` 积累了大量历史边界逻辑（包含 10 余个生命周期阶段：相对插入拓扑保序、深度倒序回溯、带角色/名称与排除清单的系统消息合并、成对工具调用原子预算裁切、动态反向滑动窗口回填、多模态 Token 方言映射、以及插件 `CHAT_COMPLETION_PROMPT_READY` 事件原地修改等）。

当前服务端的 `src/core/prompt-engine.js` 仅覆盖不足 15% 的边缘规则，缺乏真实分词器适配能力，并存在使用字符长度估算 Token 的严重缺陷。若直接在服务端切流生成或挂载 API，将导致不可挽回的 Prompt 漂移、越狱防护破损、工具调用崩盘与插件生态失效。

---

## 2. 裁定方案 (Decision)

### 2.1 阶段一纯数据模型与非激活架构 (Strictly Non-Activating Pure Data Pipeline)
- **绝对非激活铁律**：阶段一（Phase 1）仅在 `src/core/prompt/` 下实现纯数据结构与装配流水线，**严禁**挂载任何 HTTP 路由、**严禁**接入 WebSocket 事件总线、**严禁**修改前端 `public/scripts/openai.js` 的既有执行流程。前端仍保持唯一权威执行源（SSOT）。
- **零网络/零模型依赖**：阶段一装配计算属于确定性同步/微任务纯函数，不直连上游大模型 Provider，不发起外部网络请求。
- **十大标准装配生命周期阶段 (Ten Canonical Pipeline Stages)**：服务端装配算法必须 1:1 对齐前端装配阶段：
  1. 预算初始化与可用上下文计算 (Budget Initialization)
  2. 基础 Prompt 预处理与模型格式化 (Base Prompts Pre-Formatting)
  3. 底部引导与特殊控制提示词预算预留 (Priming & Control Prompts Reservation)
  4. 系统/相对提示词拓扑注入 (Relative Injection to Main & System Prompts Placement)
  5. 工具调用定义与模式配额预留 (Tool Calling Definition & Schema Token Reservation)
  6. 续写与预填控制处理 (Continue Prefill / Nudge Prompt Handling)
  7. 绝对深度与优先级逆序分层合并 (Absolute Depth & Order Layered Injection)
  8. 对话历史与范例反向滑动窗口裁剪 (Dialogue Examples & Chat History Reverse Sliding Window Truncation)
  9. 系统消息安全合并 (Squash System Messages with Name & Whitelist Safeguards)
  10. 插件就地修改钩子触发与提供商转换 (Plugin Ready Hook Emission & Provider-Specific Dialect Transformation)

### 2.2 双轨分词器适配器 (Dual-Track Tokenizer Adapter)
- **彻底封杀字符/启发式估算**：严禁采用 `content.length`、字符乘除系数或正则表达式单词统计作为预算裁切依据。
- **Fail-Closed 离线差分机制**：
  - 离线比对模式（Offline Diff Mode）：必须严格注入测试夹具中由真实生产前端录制的 `recordedTokenCount`；
  - 生产适配器模式（Production Mode）：未来仅接受与模型 1:1 严格绑定的真实 Tokenizer 实例；若分词器缺失且无录制计数，系统立即抛出显式异常拒绝装配，杜绝静默预算越界。

### 2.3 黄金夹具离线深层结构差分体系 (Golden Fixtures & Deep Structural Differential Testing)
- **八大黄金差分断言体系 (8 Golden Differential Assertions)**：差分断言器必须对两端计算产物执行零误差全字段校验：
  1. 消息序列长度与裁剪截断点断言 (Message Count & Truncation Invariant)
  2. 角色枚举与时序对齐断言 (Role Sequence & Alignment)
  3. 文本内容与哈希恒定断言 (Content Text & Hash Invariant)
  4. 相对注入与绝对深度槽位拓扑断言 (Relative & Absolute Depth Slot Topological Invariant)
  5. 系统消息合并与白名单排除断言 (Squashed System Messages & Exclusion Whitelist)
  6. 成对工具调用与思考签名完整性断言 (Tool Call Pairs & Interleaved Reasoning Invariant)
  7. 多模态附件内联与几何排版断言 (Multimodal Inline Media & Layout Structure)
  8. Token 预算分配与元数据审计对齐断言 (Token Budget Accounting & Trace Metadata Parity)
- **八大测试场景夹具 (GF-PROMPT-01~08)**：全面覆盖标准对话、相对注入、绝对深度、极限预算超限裁剪、系统消息合并、工具调用/思考签名、分支控制流与多模态方言。

### 2.4 插件 CHAT_COMPLETION_PROMPT_READY 原地修改语义保护
- **真理源纯净性约定**：Phase 1 的 Golden Fixture 必须录制在触发该事件前/纯净装配完成的 `chat` 数组，作为装配算法对齐的纯等价性真理源。
- **强可变性与回写保证**：根据 PROPOSAL-001 与 ADR-001 规范，`CHAT_COMPLETION_PROMPT_READY` 赋予第三方插件修改 `chat` 数组的入参引用是强可变的（Mutable & In-Place）。任何未来的服务端装配必须保留“推回前端触发修改 -> 接收就地修改后的 `chat` 数组 -> 校验后发送”的完整拦截回写语义，严禁私自绕过或降级为只读副本。

---

## 3. 备选方案与否决理由 (Alternatives Considered & Why Rejected)

### 备选方案 A：直接复刻前端代码并强制切流
- **否决理由**：前端代码高度耦合浏览器全局状态（`chat`、`characters`、DOM 节点、`eventSource`），强行移植不仅工作量巨大，且极难调试细微差异，极易导致生产崩溃。

### 备选方案 B：在 Phase 1 采用启发式字符估算（如 1 字符 ≈ 0.75 Token）
- **否决理由**：中英混合、代码片段、Emoji 与多模态附件的 Token 密度差异极大（可达 300% 误差），字符估算必然导致聊天历史过度裁剪或向上游 Provider 发送超出上下文窗口的请求。

### 备选方案 C：在无差分验证下直接桥接服务生成代理
- **否决理由**：缺乏量化差分基准，任何细微的换行符或插槽错位都会导致大模型推理表现恶化与插件上下文错乱。

---

## 4. 后果与权衡 (Consequences & Trade-offs)

### 正面收益
1. **数学级确定性**：建立客观、无歧义的 Golden Fixture 差分门禁，保证服务端提示词装配与前端 100% 字节级/结构级等价。
2. **零生产风险**：Phase 1 保持纯数据模型与非激活态，不影响现有用户正常聊天与扩展功能。
3. **长期可维护性**：模块解耦为输入规范、核心装配器、Token 适配器与结构校验器，符合现代工程架构规范。

### 负面代价
1. 前期需要收集并录制完备的前端真实装配样本（Golden Fixtures）。
2. 在 Phase 2/Phase 3 影子比对完成前，无法立即享受服务端组装提示词的性能加速。
