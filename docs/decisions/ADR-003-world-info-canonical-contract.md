---
id: ADR-003
title: 服务端 World Info 语义等价性契约与分阶段接入架构
status: accepted
author: Agent (文档架构员) & User
date: 2026-10-20
acceptedDate: 2026-10-20
branch: docs/worldinfo-parity-contract
implementationBranch: feat/world-info-parity-phase1
worktree: ../SillyTavern-worldinfo-parity
---

# ADR-003: 服务端 World Info 语义等价性契约与分阶段接入架构

- **状态 (Status)**: Draft (草稿，等待用户明确批准后方可开工)
- **关联提案 (Related Proposal)**: `docs/proposals/PROPOSAL-003-world-info-parity-contract.md`
- **关联前序架构**: `docs/decisions/ADR-001-state-mirror-and-bridge-event-bus.md`, `docs/decisions/ADR-002-core-ws-ticket-authentication.md`

---

## 1. 决策背景 (Context)

在 ADR-001 中，我们将重计算下沉（World Info 正则检索、分词计算、Prompt 组装）列为 Headless Core 的核心目标。然而，在针对既有服务端原型（`src/core/world-info-engine.js`）与前端实际运行逻辑（`public/scripts/world-info.js`）的只读审计中，发现两者存在致命的语义断层：

1. **预算算法脱节**：
   - 前端依赖真实的异步 Tokenizer（`getTokenCountAsync`），严格按 Token 预算百分比进行溢出截断；
   - 服务端原型硬编码 `totalCharsUsed + content.length > budget`，将字符数直接当作 Token。这在英文与 CJK 混合长文本中会导致极端的不一致（过早丢弃设定或引发 Context Window 溢出）。
2. **插槽定位丢失**：
   - 前端支持 8 种定位类型（`before`, `after`, `ANTop`, `ANBottom`, `atDepth`, `EMTop`, `EMBottom`, `outlet`），且按规范输出给各自的插槽容器（`EMEntries`, `WIDepthEntries`, `ANBeforeEntries`, `ANAfterEntries`, `outletEntries`）；
   - 服务端原型将 AN 与 EM 盲目塞进 `worldInfoBefore`，完全丢弃了 `outletEntries`，导致依赖特定插槽的第三方插件和作者提示词彻底失效。
3. **缺少差分比对基准**：
   - 缺乏离线确定性的夹具（Fixtures）和可度量的比对套件，任何单点逻辑改动都可能引发不可预期的 Prompt 破坏。

因此，亟需确立一套权威的架构契约与分阶段接入准则。

---

## 2. 裁定方案 (Decision)

我们裁定：**不采取“一步到位替代前端”的激进做法，而是确立严格的分阶段语义等价性契约（Canonical Parity Contract）**：

### 2.1 第一阶段（Phase 1）限定范围：四项铁律
第一阶段必须且仅能落地以下四项基础工程，**严格不激活、不替代前端、不做完整扫描**：
1. **严格强类型输入契约**：服务端暴露规范的输入 Schema，完整包含 `entries`, `chatMessages`, `globalScanData`（`trigger`, `scanDepth`, `matchCharacterDepthPrompt` 等），杜绝扁平弱类型字符串拼接；
2. **真实 Token 适配器契约（Token Adapter Contract）与录制 Token 机制**：
   - 彻底废除 `content.length`；
   - **绝对不使用且不得声称任何“轻量规则估算/经验系数”能够与前端等价**。分词算法与词表高度绑定，任何启发式字符折算都是不可信的伪等价；
   - Phase 1 严格限定为**定义 `ITokenBudgetEstimator` 适配器接口规范**，并在差分测试中**使用录制的真实 Token 计数值（Recorded Token Counts）**，实现 100% 确定性离线对齐；
3. **结构化全插槽输出与 Debug Trace 合同**：
   - 服务端必须对称输出全部 8 种位置对应的结果插槽（`worldInfoBefore`, `worldInfoAfter`, `EMEntries`, `WIDepthEntries`, `ANBeforeEntries`, `ANAfterEntries`, `outletEntries`）；
   - 提供自解释的 `debugTrace`，记录每一条 entry 在主副 key、概率、预算各维度的裁决轨迹；
4. **黄金测试夹具库（Golden Fixtures）与离线差分比对器**：
   - 构建覆盖全插槽、多语言、长文本与边界条件的固定测试集；
   - 通过差分测试器对前端逻辑模拟与服务端输出进行无损 JSON 对比，达成 `diff === 0` 的数学级验证。

### 2.2 Token Adapter 与真实分词决策
- **彻底封杀规则与启发式估算**：严禁采用字符折算（如除以 4 或乘以 0.75）、正则表达式单词统计或经验系数。
- **Fail-Closed 故障闭环设计**：定义标准 `ITokenBudgetEstimator` 适配器接口。Phase 1 黄金测试集**只接受两端严格一致的真实分词适配器（如精确绑定的 BPE/SentencePiece 实现）或预录制真实 Token 计数值**。若真实分词能力缺失且无录制数据，系统必须立即抛错失败并拒绝激活，绝对不允许降级为字符统计或规则估计。

### 2.3 Outlet 与全位置插槽映射决策 (Outlet Mapping Decision)
- **拒绝插槽折叠与丢弃**：针对前端支持的 8 种定位类型（`before`, `after`, `ANTop`, `ANBottom`, `atDepth`, `EMTop`, `EMBottom`, `outlet`），服务端必须建立 1:1 对称的结构化插槽。
- **Outlet 原生第一公民支持**：对于 `position: 7 (outlet)` 的条目，服务端必须严格根据 `entry.outletName` 分组聚合为 `Record<string, string[]>`，并在无 `outletName` 时产生警告记录于 debugTrace，绝不允许将 outlet 条目错误降级倾倒至 `worldInfoBefore`。

### 2.4 Golden Fixtures 深度差分测试决策 (Golden Deep Diff)
- **全字段深层无损比对**：差分比对器必须对前端参考输出与服务端计算产物执行 Deep Strict Equal 校验，覆盖文本拼接、顺序、`EMEntries` 数组对象、`WIDepthEntries` 的 depth/role/entries 属性树、`outletEntries` 的每个键值列表以及激活条目集合 `allActivatedEntries`。
- **零误差准入**：在 Golden Fixtures 测试中，只要存在任何字段的微小差异（如换行符位置、插槽归属偏差、Token 预算多截或少截一条），即判定测试失败，严禁带有语义漂移进入下一阶段。

### 2.5 后续演进阶段门禁
- **Phase 2（深度切片、宏展开与时序）**：在 Phase 1 契约固化后，接入消息深度切片、`{{char}}`/`{{user}}` 服务端展开器与 `timedEffects`/`sticky` 状态镜像；
- **Phase 3（高级互斥与多轮递归）**：接入 group scoring 互斥仲裁、可控随机种子评估与多轮级联扫描状态机；
- **Phase 4（影子双轨与零风险灰度）**：在前端后台执行双轨运行（Shadow Run），收集差分遥测，验证在真实生产流量下无任何语义分歧后，方提供用户可配置的无感切换开关。

---

## 3. 备选方案与否决理由 (Alternatives Considered & Why Rejected)

### 备选方案 A：服务端使用字符数乘以经验倍率或轻量规则估算 Token
- **做法**：认为真实分词器环境复杂，在 Phase 1 先用 `chars * 0.75` 或简单词边界规则进行近似裁剪，声称在大部分场景下与前端表现相当。
- **否决理由**：**绝对坚决否决**。不同语言、标点与代码片段的分词比差异极大（纯英文约 4 字符/Token，中日韩常见汉字约 1~2 Token/字符）。任何启发式规则估算都会造成隐蔽但致命的上下文预算溢出或关键条目早期截断，彻底摧毁语义等价性。规则估计绝不等于前端真实逻辑，Phase 1 黄金测试只接受真实分词适配器或录制真实 Token 计数，不存在时必须失败并不激活。

### 备选方案 B：将 Outlet 及复杂插槽简化折叠进 worldInfoBefore
- **做法**：服务端只保留 `worldInfoBefore` 与 `worldInfoAfter`，将 `ANTop`, `ANBottom`, `EMTop`, `EMBottom`, `outlet` 全部平铺塞入前后插槽。
- **否决理由**：**坚决否决**。破坏了第三方插件、Author's Note 与扩展注入的插槽语义。前端大量生态插件（如内存管理、向量检索增强、插画生成等）严格依赖 `outletEntries` 获取专属上下文，插槽折叠将导致这些插件彻底失效。

### 备选方案 C：直接修改服务端逻辑并在前端 `checkWorldInfo` 中强制切流
- **做法**：一步到位将前端调用直接桥接至未成熟的服务端引擎。
- **否决理由**：**坚决否决**。目前服务端缺少 `outletEntries`、`ANEntries`、`EMEntries` 等关键容器支持，且 group scoring 和时序状态机尚未对齐，强行切流会导致创作者的角色设定与扩展能力严重受损。必须执行分阶段影子验证与用户签字确认。

### 备选方案 D：仅比对激活条目 ID 列表（Loose Diff），不比对全插槽结构与文本
- **做法**：差分测试只断言两端激活的 entry UID 集合是否一致，忽略插槽映射与拼装细节。
- **否决理由**：**坚决否决**。条目虽然被激活，但若被分发到错误的插槽（如本应进入 depth 却进入 before，本应进入 outlet 却进入 AN），大模型接收到的 Prompt 结构将发生重大位移。必须执行 Golden Deep Diff 深度校验。

---

## 4. 后果与权衡 (Consequences & Trade-offs)

### 正面收益 (Positive Impacts)
1. **语义真实对齐**：彻底杜绝“假冒预算”与“插槽截断”，为未来的无损下沉奠定唯一可靠的规范基石；
2. **审查与测试自动化**：通过离线 Golden Fixtures 与逐字段差分工具，使架构演进具备客观、可量化的验收标准；
3. **零生产风险**：Phase 1 严格处于隔离与未激活状态，主干业务逻辑不受任何扰动。

### 负面代价与应对 (Costs & Mitigations)
1. **测试用例录制成本**：构建涵盖各类边界的真实 Token 录制用例需要严密的数据采集。
   - *应对*：在 Phase 1 针对典型场景提炼 4~6 组高覆盖率的核心 Golden Fixtures，并提供辅助脚本自动化录制。
2. **多插槽结构开销**：保留完整的 8 种插槽使得输入输出对象结构相对庞大。
   - *应对*：规范采用清晰的强类型 TypeScript 接口定义，保证序列化开销在局域网/同机 IPC 中忽略不计（<0.5ms）。

---

## 5. 准入与回滚门禁 (Gateways & Rollback)

1. **Phase 1 启动门禁**：本 ADR 与 PROPOSAL-003 当前处于 `draft` 状态，严禁在用户明确批准前拉取分支改动业务代码；
2. **Phase 1 交付门禁**：
   - 严禁包含任何业务代码改动或全局激活开关；
   - 静态检查无报错；
   - 差分套件在 Golden Fixtures 下的比对结果为 0 误差；
   - 必须等待用户明确回复“验收通过/LGTM”。
