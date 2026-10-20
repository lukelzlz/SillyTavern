---
id: PROPOSAL-003
title: SillyTavern 服务端 World Info 语义对齐分阶段契约规范 (Server-Side World Info Semantic Parity Contract)
status: accepted
author: Agent (文档架构员) & User
date: 2026-10-20
acceptedDate: 2026-10-20
branch: docs/worldinfo-parity-contract
implementationBranch: feat/world-info-parity-phase1
worktree: ../SillyTavern-worldinfo-parity
---

# PROPOSAL-003: SillyTavern 服务端 World Info 语义对齐分阶段契约规范

- **状态 (Status)**: Draft (草稿，等待用户明确批准后方可开工)
- **实现分支 (Implementation Branch)**: `feat/world-info-parity-phase1`
- **文档分支 (Doc Branch)**: `docs/worldinfo-parity-contract`
- **关联决策 (Related ADR)**: `docs/decisions/ADR-003-world-info-canonical-contract.md`
- **关联前序提案**: `docs/proposals/PROPOSAL-001-server-side-headless-core.md`, `docs/decisions/ADR-001-state-mirror-and-bridge-event-bus.md`, `docs/proposals/PROPOSAL-002-core-authenticated-transport.md`

---

## 1. 业务背景与现状审计发现 (Audit Findings)

在 PROPOSAL-001 与 ADR-001 中，SillyTavern 确立了“服务端有状态核心化（Server-Side Headless Core）”的演进路线，旨在解决移动端（iOS/Safari）由于复杂世界书条目递归扫描、Token 分词与正则计算引起的浏览器发热降频乃至白屏崩溃问题（见 `SESSION-HIST-001`）。

随后在 PROPOSAL-002 与 ADR-002 中，通过工单鉴权与安全 WebSocket 长连接通道，打通了受保护的 RPC 与事件总线基座。

然而，在针对当前生产代码（`public/scripts/world-info.js`）以及现有服务端世界书引擎原型（`src/core/world-info-engine.js`）的深度只读审计中，发现两者存在严重的**语义脱节与契约断裂**，若贸然上线服务端扫描，将导致严重的 Prompt 污染或生成退化：

### 核心审计缺陷 (Critical Audit Defects)
1. **假冒预算算法（Character Count Fraud）**：
   - 前端真实逻辑：`checkWorldInfo` 使用异步分词器 `getTokenCountAsync(newContent)` 计算 Token，严格匹配用户设定的模型 Token 上下文预算与预算百分比（`world_info_budget`）；
   - 服务端原型：硬编码 `totalCharsUsed + content.length > budget`，将字符数与 Token 数等同！在 CJK（中日韩字符）场景下一个汉字通常占用 1~2 Token，而英文字符 3~4 字符占用 1 Token。字符数假预算将导致服务端在英文场景下提前大量丢弃条目、在 CJK 场景下发生致命的 Context Window 溢出。
2. **插槽输出严重截断与丢失（Slot & Outlet Truncation）**：
   - 前端真实逻辑返回完整的结构化插槽对象：
     ```js
     {
       worldInfoBefore: string,
       worldInfoAfter: string,
       EMEntries: Array<{ position: number, content: string }>,
       WIDepthEntries: Array<{ depth: number, entries: string[], role: number }>,
       ANBeforeEntries: string[],
       ANAfterEntries: string[],
       outletEntries: { [outletName: string]: string[] },
       allActivatedEntries: Set<WIScanEntry>
     }
     ```
   - 服务端原型仅返回 `worldInfoBefore`, `worldInfoAfter`, `depthEntries`；将 `AN_TOP`, `AN_BOTTOM`, `EM_TOP`, `EM_BOTTOM` 全部降级塞入 `worldInfoBefore`，且完全丢弃了 `outletEntries`！
   - 前端 `public/scripts/world-info.js` 中的桥接尝试更是直接将 `EMEntries: []`, `ANBeforeEntries: []`, `outletEntries: {}` 静默置空，导致用户配置在 Author's Note 顶部/底部、Extension Prompt 顶部/底部以及 Outlet 自定义挂载点的所有世界书内容完全消失。
3. **缺少全局扫描元数据输入契约（Input Schema Blind Spot）**：
   - 服务端原型仅接收扁平字符串 `text` 与数组 `entries`，丢失了前端完整的上下文环境：`globalScanData`（包括 `trigger`, `characterDepthPrompt`, `scanDepth`, `matchCharacterDepthPrompt` 等）、`chat` 原始分段消息深度、扩展注入（`extensionPrompts`）、计时器与时序效应等。
4. **缺乏差分验证工具链（Zero Verification Harness）**：
   - 现阶段没有任何单元测试或端到端工具能够量化对比前端 JavaScript 引擎与服务端 Node.js 引擎在相同世界书和上下文下的扫描结果，语义对齐处于完全不可信的“黑盒假设”状态。

为了彻底消除上述风险，必须确立一份**规范、严格、分阶段推进的服务端 World Info 语义对齐契约（World Info Canonical Parity Contract）**。

---

## 2. 目标与非目标 (Goals & Non-Goals)

### 核心目标 (Goals)
1. **统一输入输出规范 (Canonical Contract)**：
   - 严格规范服务端 World Info 的输入与输出 Schema，完整覆盖前端现存的所有定位模式（Before, After, EM Top/Bottom, AN Top/Bottom, atDepth, Outlet）；
   - 杜绝隐式类型转换与未知字段静默丢弃。
2. **真实 Token 预算抽象 (Real Token Budget Abstraction)**：
   - 彻底废除基于 `content.length` 的粗暴字符统计；
   - 引入高度可插拔、支持异步分词的 `ITokenBudgetEstimator` 接口契约，能够对接真实的分词计算或服务端的分词微服务。
3. **输出完全可调试与差分化 (Debug Trace & Parity Diffability)**：
   - 输出中包含机器可读的 `debugTrace`，精确记录每个 Entry 的匹配状态、主副 Key 判定、预算消耗以及拒绝原因；
   - 建立离线可复现的 Golden Fixtures 数据库，支持在 Node.js 环境下对前端与服务端产物进行 100% 逐字段无损差分校验。
4. **渐进式演进与绝对安全**：
   - 划分严密的演进阶段（Phase 1 至 Phase 4），每个阶段均设置严格的门禁与回滚机制。

### 非目标 (Non-Goals)
- **第一阶段（Phase 1）绝对非目标**：
  - **不激活 (No Live Activation)**：服务端逻辑默认处于关闭态，不开放任何线上路由切换；
  - **不替代前端 (Not Replacing Client)**：前端 `checkWorldInfo` 保持原有逻辑为唯一生产真实来源（Single Source of Truth）；
  - **不做完整扫描 (Not Performing Full Production Scan)**：Phase 1 聚焦于契约骨架、Schema 验证、Token 接口抽象与测试夹具，不在此阶段强推 scanDepth、宏替换、时序状态机与 group 递归的最终闭环；
- **其他非目标**：
  - 不改变 SillyTavern 世界书的 UI 界面与交互操作；
  - 不破坏前端第三方插件对 `event_types.WORLDINFO_SCAN_DONE` 事件的监听与参数修改能力。

---

## 3. 核心用户故事 (User Stories)

### Story 1: 架构与审查员的数学级可验证性 (Phase 1 核心)
- **场景**：作为系统架构师与安全质检员，在审查服务端 World Info 计算下沉时。
- **行为**：运行自动化差分套件（`npm test`），针对各种复杂边界场景（含 Outlet、Depth 插入、AN 锚点、中英混合 Token 预算），能够直接查看 Golden Fixture 的两端对比报告。只有在比对结果 `diff === 0` 且无任何插槽丢弃时，方可允许合入。

### Story 2: 复杂角色的创作者插槽无损体验 (终态愿景)
- **场景**：角色卡创作者设计了一本包含 300 条世界书条目的庞大设定集，同时使用了 `EMTop`, `ANBottom`, `atDepth=4 (role=user)` 和特定插件专属的 `outlet="memory_injection"`。
- **行为**：服务端扫描执行后，所有非常规位置的条目均被精准放置在各自的专属输出槽中，扩展插件如期从 `outletEntries` 获取到所需数据，无任何条目被错误塞进 `worldInfoBefore`，宏变量与角色名称完全正确展开。

### Story 3: 移动端用户在长文本环境下的稳定上下文 (终态愿景)
- **场景**：用户在 iPhone 上进行长达数百轮的群聊或大型跑团，设置了 20% 的 Token 上下文预算上限。
- **行为**：服务端利用真实 Tokenizer 严格控制世界书条目占用预算，在达到上限后有序停止，既不因字符估算失误而多塞导致模型报 400 Context Length Exceeded，也不因过早截断导致关键人物设定丢失，同时手机全程保持冷机。

---

## 4. 分阶段演进路线图 (Phased Parity Roadmap)

```
┌────────────────────────────────────────────────────────────────────────┐
│ Phase 1: 规范契约、Token 抽象与差分 Golden 夹具 (当前提案阶段 - Draft)     │
│ - 严格输入 Schema 校验 (含 globalScanData)                              │
│ - 真实 Token 预算接口契约 (彻底消除 content.length)                     │
│ - 全量插槽结构化输出与 Debug Trace 合同                                │
│ - 跨端离线差分比对器与 Golden Fixture 基准库                            │
│ [门禁: 离线 Golden Fixtures 100% 结构对齐, 生产保持不激活]             │
└────────────────────────────────────────────────────────────────────────┘
                                   │
                                   ▼
┌────────────────────────────────────────────────────────────────────────┐
│ Phase 2: 深度切片、宏变量展开与时序效应 (Scan Depth & Timed Effects)   │
│ - scanDepth 消息深度切片与递归扫描缓冲区隔离                           │
│ - 宏展开统一执行契约 ({{char}}, {{user}}, {{roll}} 等)                 │
│ - timedEffects / sticky 状态镜像与 delayUntilRecursion 等级队列        │
│ [门禁: 深度切片与宏展开 Snapshot 单测通过]                             │
└────────────────────────────────────────────────────────────────────────┘
                                   │
                                   ▼
┌────────────────────────────────────────────────────────────────────────┐
│ Phase 3: 高级互斥、概率评估与多轮递归级联 (Groups, Probability & Loops)│
│ - Group 互斥与 group scoring 逻辑完整对齐                              │
│ - 概率随机数判定 (可注入 Seed 保证单测确定性)                          │
│ - 多轮递归级联状态机 (scan_state, min activations)                     │
│ [门禁: 34+ 极端边界世界书场景差分通过]                                 │
└────────────────────────────────────────────────────────────────────────┘
                                   │
                                   ▼
┌────────────────────────────────────────────────────────────────────────┐
│ Phase 4: 影子双轨运行与零风险无感切换 (Shadow Run & Cutover)           │
│ - 客户端后台静默影子比对 (Shadow Dual-Run & Diff Telemetry)            │
│ - 差异指标熔断机制 (Diff Rate > 0 自动禁用服务端模式)                   │
│ - 用户显式 Feature Flag 灰度切换                                       │
│ [门禁: 真实用户环境连续 10,000 次影子调用零语义分歧]                    │
└────────────────────────────────────────────────────────────────────────┘
```

---

## 5. 第一阶段详细契约规范 (Phase 1 Detailed Specification)

### 5.1 严格输入 Schema 契约 (`WorldInfoScanInput` 与 `WIGlobalScanData`)

在 Phase 1 中，服务端扫描输入必须具备完备且自解释的强类型约束，禁止任何隐式字段推断。完整复刻前端 `WIGlobalScanData` 与条目多源（Source）匹配配置：

```typescript
/**
 * 对应前端 WIGlobalScanData: 独立于聊天消息的全局上下文文本扫描源
 * 每个字段可由各 Entry 独立的 match* 开关控制是否并入匹配缓冲区
 */
export interface WIGlobalScanData {
    /** 触发扫描的交互类型，例如 'normal', 'continue', 'regenerate', 'quiet' 等 */
    trigger: 'normal' | 'continue' | 'regenerate' | 'quiet' | string;
    /** 用户 Persona 描述文本 (对应 entry.matchPersonaDescription) */
    personaDescription: string;
    /** 角色主体描述文本 (对应 entry.matchCharacterDescription) */
    characterDescription: string;
    /** 角色性格特征文本 (对应 entry.matchCharacterPersonality) */
    characterPersonality: string;
    /** 角色深度提示词/角色备忘 (对应 entry.matchCharacterDepthPrompt) */
    characterDepthPrompt: string;
    /** 角色预设场景设定 (对应 entry.matchScenario) */
    scenario: string;
    /** 角色创作者附注 (对应 entry.matchCreatorNotes) */
    creatorNotes: string;
}

/**
 * 扫描条目多源文本匹配控制标志 (Source Match Flags)
 */
export interface WIScanEntrySourceFlags {
    matchPersonaDescription?: boolean;
    matchCharacterDescription?: boolean;
    matchCharacterPersonality?: boolean;
    matchCharacterDepthPrompt?: boolean;
    matchScenario?: boolean;
    matchCreatorNotes?: boolean;
}

/**
 * 完整输入契约定义
 */
export interface WorldInfoScanInput {
    /** 参与本次扫描的排序条目列表 (按 order 预排) */
    entries: Array<WorldInfoEntry & WIScanEntrySourceFlags>;
    /** 原始上下文消息数组 (保留角色、时间戳与深度属性，非简单拼接字符串) */
    chatMessages: Array<{
        is_user: boolean;
        is_system?: boolean;
        name: string;
        mes: string;
        extra?: Record<string, any>;
    }>;
    /** 全局扫描配置与独立文本上下文数据 */
    globalScanData: WIGlobalScanData;
    /** 注入式扩展提示词 (如 Author's Note / Extension Prompts) */
    extensionPrompts?: Record<string, {
        value: string;
        scan: boolean;
        position?: number;
        depth?: number;
        role?: number;
    }>;
    /** 预算与计算控制选项 */
    options: {
        /** Token 预算上限 (必须为正整数或 0=不限) */
        budget: number;
        /** 是否忽略预算越界警告 */
        overflowAlert?: boolean;
        /** 最大递归迭代深度 (Phase 1 校验传参，执行受控) */
        maxRecursionSteps: number;
        /** 全局整词匹配默认值 */
        matchWholeWords: boolean;
        /** 是否仅返回分析结果不触发状态突变 */
        isDryRun?: boolean;
    };
}
```

### 5.2 真实 Token 预算适配层契约与绝对等价性原则

**核心铁律与禁令**：
1. **彻底绝罚任何规则/启发式/字符估算**：严禁在服务端代码与文档中出现 `content.length`、`charsUsed`、`length / 4`、`chars * 0.75` 或任何静态倍率估算逻辑。任何形式的启发式估算在跨语言（英文 vs 中日韩 CJK vs Emoji）场景下均存在巨大离散误差，破坏语义等价性；
2. **Phase 1 验证唯一接受标准**：Phase 1 黄金夹具（Golden Fixtures）与差分测试**仅且只能接受两端严格相同的真实 Tokenizer Adapter，或预先录制的精确真实 Token 计数（Recorded Token Counts）**；
3. **不存在则失败阻断 (Fail-Closed)**：若运行环境中不存在与前端完全一致的真实 Tokenizer Adapter，且未提供录制的 Token 映射表，**扫描引擎必须直接抛出异常判定失败并阻断运行，绝对不得降级为规则估算，绝对不得激活服务端模式**。

```typescript
export interface ITokenBudgetEstimator {
    /**
     * 计算单段或多段文本的真实 Token 数量
     * 严禁依赖任何静态字符比例或规则估算；实现必须接入两端严格一致的真实 Tokenizer 或预录制精准计数。
     * 若真实分词器缺失且无录制计数，直接抛出 TokenizerUnavailableError。
     * @param text 待测文本
     * @returns Promise<number> 实际 Token 数
     */
    countTokens(text: string): Promise<number>;

    /**
     * 批量或增量评估预算是否溢出
     * @param currentAccumulatedText 已激活文本总和
     * @param candidateAddition 即将追加的候选文本
     * @param budgetLimit 预算上限
     * @returns Promise<{ overflow: boolean; projectedTokens: number }>
     */
    checkOverflow(
        currentAccumulatedText: string,
        candidateAddition: string,
        budgetLimit: number
    ): Promise<{ overflow: boolean; projectedTokens: number }>;
}
```

### 5.3 全量结构化输出与 Debug Trace 契约 (`WorldInfoScanOutput`)

服务端必须返回与前端插槽完全对应的对称数据结构，严禁将未识别位置丢弃或错误拼入 `worldInfoBefore`：

```typescript
export interface WorldInfoScanOutput {
    /** 基础插入插槽 */
    worldInfoBefore: string;
    worldInfoAfter: string;

    /** 扩展提示词 (Extension Prompt) 插槽: Top & Bottom */
    EMEntries: Array<{
        position: 0 | 1; // 0: before (Top), 1: after (Bottom)
        content: string;
    }>;

    /** 深度插入插槽 */
    WIDepthEntries: Array<{
        depth: number;
        role: number; // 0: System, 1: User, 2: Assistant
        entries: string[];
    }>;

    /** Author's Note 插槽 */
    ANBeforeEntries: string[];
    ANAfterEntries: string[];

    /** 自定义 Outlet 插槽集合 */
    outletEntries: Record<string, string[]>;

    /** 激活条目 UID 集合 (用于客户端高亮与元数据回传) */
    activatedEntryUids: string[];

    /** 结构化调试追踪报告 (用于差分测试与排错诊断) */
    debugTrace: {
        totalEvaluated: number;
        totalActivated: number;
        tokenBudget: {
            limit: number;
            usedTokens: number;
            overflowed: boolean;
        };
        evaluationSteps: Array<{
            uid: string | number;
            comment?: string;
            passedPrimary: boolean;
            passedSecondary?: boolean;
            passedProbability?: boolean;
            passedBudget: boolean;
            rejectionReason?: 'DISABLED' | 'PRIMARY_NOT_MATCHED' | 'SECONDARY_FILTERED' | 'BUDGET_OVERFLOW' | 'PROBABILITY_FAILED' | 'RECURSION_EXCLUDED';
            resolvedPosition: string;
            estimatedTokens: number;
        }>;
        durationMs: number;
    };
}
```

### 5.4 Golden Fixtures 规范与差分比对器

Phase 1 的核心交付物为**离线可运行的差分比对套件**：
1. **测试夹具存储**：位于 `tests/fixtures/world-info/` 目录，采用纯 JSON 或 YAML 固化真实测试用例：
   - `01-basic-primary-secondary.json`: 验证基础主副 Key 逻辑与整词匹配；
   - `02-all-positions-coverage.json`: 包含覆盖全部 8 种位置（Before, After, ANTop, ANBottom, atDepth, EMTop, EMBottom, Outlet）的组合条目；
   - `03-cjk-token-budget.json`: 验证长汉字、特殊标点与 Emoji 下真实 Token 预算的截断正确性；
   - `04-empty-and-disabled-resilience.json`: 空内容、禁用条目、非法深度等脏数据边界。
2. **差分器行为 (`ParityDiffRunner`)**：
   - 载入同一份 Fixture 输入；
   - 一侧驱动前端纯逻辑模拟或无头运行时（提取 `checkWorldInfo` 纯净算法）；
   - 另一侧驱动服务端的 `CanonicalWorldInfoEngine`；
   - 比较器深入检查两端的：
     - `worldInfoBefore` 逐字一致；
     - `worldInfoAfter` 逐字一致；
     - `EMEntries` 数组长度、位置与内容完全一致；
     - `ANBeforeEntries` / `ANAfterEntries` 逐项一致；
     - `WIDepthEntries` 的 `depth`, `role` 与 `entries` 完全一致；
     - `outletEntries` 的 Key 集合及内容列表完全一致；
     - `activatedEntryUids` 集合相等。
   - 若发现任何细微不一致，直接在控制台输出统一的 JSON Patch 差异树。

---

## 6. 回滚与安全策略 (Rollback & Fail-Safe Strategy)

1. **零生产入侵性**：
   - Phase 1 的所有代码均置于隔离模块或测试套件中（如 `src/core/world-info/` 与 `tests/world-info-parity/`）；
   - **绝不在生产路由上开启动态切换，绝不删除或改动前端 `checkWorldInfo` 的主线逻辑**。
2. **硬回滚开关 (Kill Switch)**：
   - 即使未来进入灰度阶段，配置项 `core.worldInfo.enabled` 默认必须为 `false`；
   - 客户端如果在调用服务端扫描时发生超时（>1500ms）或抛出任何异常，无条件静默回退至原生前端客户端扫描，并在控制台记录 `[WI-Fallback]` 警告日志，坚决不中断用户的对话发送。
3. **内存与资源保护**：
   - 服务端单次扫描设置严格的执行超时与条目上限，防范恶意构造的超长灾难性回溯正则表达式（ReDoS 攻击）。

---

## 7. 每阶段验收门禁标准 (Phase Acceptance Gates)

为恪守文档驱动开发的严肃性，各阶段之间设立不可逾越的验收门禁：

| 阶段 | 交付物 | 验收门禁标准 (Acceptance Gate) | 状态 |
| :--- | :--- | :--- | :--- |
| **Phase 1** | Schema 契约、Token 抽象接口、全量插槽输出模型、Golden Fixtures 库、差分单测 | 1. 静态 Lint 100% 通过；<br>2. 差分测试套件针对全部 Golden Fixtures 比对为 0 误差；<br>3. 验证端到端代码无任何 `content.length` 假预算；<br>4. 生产配置与前端运行时保持 100% 原始未激活态；<br>5. 用户审查并回复“验收通过/LGTM”。 | **Draft (待开工)** |
| **Phase 2** | `scanDepth` 切片算法、宏展开器、`timedEffects` 时序镜像 | 1. 深度切片覆盖 0~MAX_DEPTH 且与前端切片一致；<br>2. 宏展开与上下文变量同步验证通过；<br>3. 时序测试夹具差分通过。 | Planned |
| **Phase 3** | Group 互斥与 group scoring 引擎、概率测试随机种子抽象、多轮递归状态机 | 1. 递归死循环防御与步数硬截断验证通过；<br>2. 分组排他性测试 100% 差分对齐；<br>3. 包含概率判定的 Deterministic 模拟测试通过。 | Planned |
| **Phase 4** | 影子双轨运行器、遥测监控、前端灰度开关 | 1. 影子比对在 10,000 次真实生成中差异率为 0；<br>2. 注入模拟故障时前端 0ms 无感平滑降级；<br>3. 用户最终实机确认。 | Planned |

---

## 8. 总结与授权请求 (Sign-Off Request)

PROPOSAL-003 确立了 SillyTavern World Info 从前端向服务端迁移的**语义等价性契约基石**。第一阶段严格限定在“建契约、抽 Token、全插槽、出夹具”，不激活、不替代前端、不做完整扫描，从根源上杜绝了隐蔽的 Prompt 污染风险。

**本提案当前状态为 `draft`，必须等待用户明确确认回复（如“批准开工/LGTM”）后，方可创建工作区并启动 Phase 1 的具体编码。**
