/**
 * World Info Selective Logic Enums
 */
export const WI_LOGIC = Object.freeze({
    AND_ANY: 0,
    NOT_ALL: 1,
    NOT_ANY: 2,
    AND_ALL: 3,
});

/**
 * World Info Position Enums (8 canonical positions matching SillyTavern frontend)
 */
export const WI_POSITION = Object.freeze({
    BEFORE: 0,
    BEFORE_CHAR: 0,
    AFTER: 1,
    AFTER_CHAR: 1,
    AN_TOP: 2,
    AN_BOTTOM: 3,
    AT_DEPTH: 4,
    EM_TOP: 5,
    EM_BOTTOM: 6,
    OUTLET: 7,
});

/**
 * World Info Anchor Position Enums for EM Entries (matching SillyTavern wi_anchor_position)
 */
export const WI_ANCHOR_POSITION = Object.freeze({
    BEFORE: 0,
    AFTER: 1,
});

/**
 * Normalize input position value (numeric or string enum alias) to numeric canonical WI_POSITION.
 * @param {number|string} position
 * @returns {number}
 */
export function normalizePosition(position) {
    if (typeof position === 'number') {
        if (position >= 0 && position <= 7) return position;
        return WI_POSITION.BEFORE_CHAR;
    }
    if (typeof position === 'string') {
        const p = position.toLowerCase().trim();
        switch (p) {
            case 'before':
            case 'before_char':
            case 'beforechar':
                return WI_POSITION.BEFORE_CHAR;
            case 'after':
            case 'after_char':
            case 'afterchar':
                return WI_POSITION.AFTER_CHAR;
            case 'an_top':
            case 'antop':
                return WI_POSITION.AN_TOP;
            case 'an_bottom':
            case 'anbottom':
                return WI_POSITION.AN_BOTTOM;
            case 'at_depth':
            case 'atdepth':
                return WI_POSITION.AT_DEPTH;
            case 'em_top':
            case 'emtop':
                return WI_POSITION.EM_TOP;
            case 'em_bottom':
            case 'embottom':
                return WI_POSITION.EM_BOTTOM;
            case 'outlet':
                return WI_POSITION.OUTLET;
            default:
                return WI_POSITION.BEFORE_CHAR;
        }
    }
    return WI_POSITION.BEFORE_CHAR;
}

function escapeRegex(string) {
    return string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function parseRegexFromString(str) {
    if (typeof str !== 'string') return null;
    const match = str.match(/^\/(.+)\/([a-z]*)$/i);
    if (!match) return null;
    try {
        return new RegExp(match[1], match[2]);
    } catch {
        return null;
    }
}

/**
 * Default lightweight token estimator when no external tokenizer callback is provided.
 * Segments CJK characters, punctuation, and sub-word units (~4 chars/token).
 * @param {string} text
 * @returns {number}
 */
function defaultEstimateTokens(text) {
    if (!text || typeof text !== 'string') return 0;
    const matches = text.match(/[\p{L}\p{N}]+|[^\s\p{L}\p{N}]/gu);
    if (!matches) return 0;
    let count = 0;
    for (const token of matches) {
        count += Math.max(1, Math.ceil(token.length / 4));
    }
    return count;
}

/**
 * Check if a token counting callback is an async function or returns a promise probe.
 * @param {Function} [fn]
 * @returns {boolean}
 */
function isAsyncTokenizerCallback(fn) {
    if (typeof fn !== 'function') return false;
    if (fn.constructor?.name === 'AsyncFunction' || fn[Symbol.toStringTag] === 'AsyncFunction') {
        return true;
    }
    try {
        const probe = fn('', {});
        if (probe && typeof probe.then === 'function') {
            if (typeof probe.catch === 'function') {
                probe.catch(() => {});
            }
            return true;
        }
    } catch {
        // probe execution error, fallback to synchronous assumption
    }
    return false;
}

/**
 * Extract text from chat array respecting scanDepth.
 * @param {Array<string|object>} chat
 * @param {number} [scanDepth]
 * @returns {string}
 */
function extractChatScanText(chat, scanDepth) {
    if (!Array.isArray(chat) || chat.length === 0) return '';
    let messages = chat;
    if (typeof scanDepth === 'number' && scanDepth > 0) {
        messages = chat.slice(-scanDepth);
    }
    return messages
        .map(m => {
            if (typeof m === 'string') return m;
            if (m && typeof m === 'object') {
                return m.mes ?? m.content ?? m.text ?? '';
            }
            return '';
        })
        .filter(Boolean)
        .join('\n');
}

/**
 * High-performance server-side World Info scanning & matching engine.
 */
export class WorldInfoEngine {
    /**
     * Match a key against the scan text.
     * @param {string} haystack
     * @param {string} needle
     * @param {object} entry
     * @param {boolean} defaultMatchWholeWords
     * @returns {boolean}
     */
    static matchKey(haystack, needle, entry = {}, defaultMatchWholeWords = false) {
        if (!needle || !haystack) return false;

        const regex = parseRegexFromString(needle);
        if (regex) {
            return regex.test(haystack);
        }

        const caseSensitive = entry.caseSensitive ?? false;
        const matchWholeWords = entry.matchWholeWords ?? defaultMatchWholeWords;

        const searchHaystack = caseSensitive ? haystack : haystack.toLowerCase();
        const searchNeedle = caseSensitive ? needle : needle.toLowerCase();

        if (matchWholeWords) {
            const words = searchNeedle.split(/\s+/);
            if (words.length > 1) {
                return searchHaystack.includes(searchNeedle);
            }
            const boundaryRegex = new RegExp(`(?:^|\\W)(${escapeRegex(searchNeedle)})(?:$|\\W)`);
            return boundaryRegex.test(searchHaystack);
        }

        return searchHaystack.includes(searchNeedle);
    }

    /**
     * Test whether an entry should activate against the given text.
     * @param {object} entry
     * @param {string} text
     * @param {boolean} defaultMatchWholeWords
     * @returns {boolean}
     */
    static testEntry(entry, text, defaultMatchWholeWords = false) {
        if (entry.disable) return false;
        if (entry.constant) return true;

        const primaryKeys = Array.isArray(entry.key) ? entry.key : [];
        if (primaryKeys.length === 0) return false;

        // 1. Primary keys check (any match)
        const primaryMatched = primaryKeys.some(k => this.matchKey(text, String(k).trim(), entry, defaultMatchWholeWords));
        if (!primaryMatched) return false;

        // 2. Secondary keys check (selective filter)
        const secondaryKeys = Array.isArray(entry.keysecondary)
            ? entry.keysecondary
            : (Array.isArray(entry.secondary_keys) ? entry.secondary_keys : []);

        if (!entry.selective || secondaryKeys.length === 0) {
            return true;
        }

        const logic = entry.selectiveLogic ?? WI_LOGIC.AND_ANY;
        let anyMatch = false;
        let allMatch = true;

        for (const secKey of secondaryKeys) {
            const matched = this.matchKey(text, String(secKey).trim(), entry, defaultMatchWholeWords);
            if (matched) anyMatch = true;
            if (!matched) allMatch = false;

            if (logic === WI_LOGIC.AND_ANY && matched) return true;
            if (logic === WI_LOGIC.NOT_ALL && !matched) return true;
        }

        if (logic === WI_LOGIC.NOT_ANY) return !anyMatch;
        if (logic === WI_LOGIC.AND_ALL) return allMatch;

        return anyMatch;
    }

    /**
     * Scan entries against chat text with recursive cascade support, 8-position dispatch,
     * tokenBudget callback interface, ignoreBudget semantics, and frontend-compatible WIDepthEntries.
     *
     * @param {object} params
     * @param {object[]} params.entries Array of World Info entries
     * @param {string} [params.text] Primary chat text buffer
     * @param {Array<string|object>} [params.chat] Optional chat message history
     * @param {object} [params.options]
     * @param {number} [params.options.maxRecursionSteps=3]
     * @param {number} [params.options.budget=0] Token budget (0 for unlimited)
     * @param {number} [params.options.tokenBudget=0] Alias for budget
     * @param {Function} [params.options.countTokens] Token counter callback `(text, entry) => number|Promise<number>`
     * @param {object} [params.options.tokenizer] Tokenizer object with `encode(text)` method
     * @param {Function} [params.options.substituteMacros] Explicit macro replacer `(content, entry) => string`
     * @param {Record<string, string>} [params.options.macros] Explicit macro dictionary
     * @param {number} [params.options.scanDepth] Explicit message scan depth when `chat` is passed
     * @param {boolean} [params.options.matchWholeWords=false]
     * @param {string} [params.options.trigger='normal']
     * @returns {object|Promise<object>}
     */
    static scan(params = {}) {
        const { entries = [], text = '', chat = null, options = {} } = params;
        const startTime = Date.now();
        const maxRecursionSteps = options.maxRecursionSteps ?? 3;
        const budget = options.tokenBudget ?? options.budget ?? 0;
        const matchWholeWords = options.matchWholeWords ?? false;
        const trigger = options.trigger || 'normal';

        // Resolve token counting callback and detect async guarantee
        let countTokensFn = null;
        let hasCustomTokenizer = false;
        if (typeof options.countTokens === 'function') {
            countTokensFn = options.countTokens;
            hasCustomTokenizer = true;
        } else if (options.tokenizer && typeof options.tokenizer.encode === 'function') {
            countTokensFn = (t) => options.tokenizer.encode(t).length;
            hasCustomTokenizer = true;
        } else {
            countTokensFn = defaultEstimateTokens;
        }

        const isAsyncTokenizer = isAsyncTokenizerCallback(options.countTokens);

        // Build scan text buffer from text and/or explicit chat history
        let currentScanText = text || '';
        if (Array.isArray(chat) && chat.length > 0) {
            const chatText = extractChatScanText(chat, options.scanDepth);
            if (chatText) {
                currentScanText = currentScanText ? `${currentScanText}\n${chatText}` : chatText;
            }
        }

        /** @type {Map<string, object>} */
        const activatedEntriesMap = new Map();
        let pass = 0;

        // Filter out entries whose triggers don't match (if triggers configured)
        const eligibleEntries = entries.filter(e => {
            if (Array.isArray(e.triggers) && e.triggers.length > 0) {
                return e.triggers.includes(trigger);
            }
            return true;
        });

        // Loop passes for recursive activation
        while (pass <= maxRecursionSteps) {
            pass++;
            let newlyActivated = 0;
            let recursionBuffer = '';

            for (const entry of eligibleEntries) {
                const entryId = `${entry.world || 'wi'}_${entry.uid ?? entry.id ?? Math.random()}`;
                if (activatedEntriesMap.has(entryId)) continue;

                // Check exclusion for recursion
                if (pass > 1 && entry.excludeRecursion) continue;

                if (this.testEntry(entry, currentScanText, matchWholeWords)) {
                    activatedEntriesMap.set(entryId, entry);
                    newlyActivated++;

                    if (!entry.preventRecursion && entry.content) {
                        let contentForRecursion = entry.content;
                        if (typeof options.substituteMacros === 'function') {
                            contentForRecursion = options.substituteMacros(contentForRecursion, entry);
                        } else if (options.macros && typeof options.macros === 'object') {
                            for (const [k, v] of Object.entries(options.macros)) {
                                contentForRecursion = contentForRecursion.replaceAll(k, v);
                            }
                        }
                        recursionBuffer += `\n${contentForRecursion}`;
                    }
                }
            }

            if (newlyActivated === 0 || !recursionBuffer) {
                break;
            }

            currentScanText += recursionBuffer;
        }

        // Matched entries in ascending order (order: 1 to 999)
        const matchedEntries = Array.from(activatedEntriesMap.values()).sort((a, b) => {
            const orderA = a.order ?? 100;
            const orderB = b.order ?? 100;
            return orderA - orderB;
        });

        // Helper to assemble and format final result object
        const formatResult = (processedData) => {
            const {
                WIBeforeEntries,
                WIAfterEntries,
                ANBeforeEntries,
                ANAfterEntries,
                WIDepthEntries,
                EMEntries,
                outletEntries,
                depthEntries,
                includedEntries,
                excludedEntries,
                totalCharsUsed,
                currentTokensUsed,
                tokenBudgetOverflowed,
            } = processedData;

            return {
                // Strict frontend alignment: activatedEntries reflects included entries to eliminate false-positives
                activatedCount: includedEntries.length,
                activatedEntries: includedEntries,

                // Explicit dual-naming for crystal-clear clarity:
                includedCount: includedEntries.length,
                includedEntries: includedEntries,
                matchedCount: matchedEntries.length,
                matchedEntries: matchedEntries,
                excludedCount: excludedEntries.length,
                excludedEntries: excludedEntries,

                // 8 Canonical Positions Output
                worldInfoBefore: WIBeforeEntries.join('\n'),
                worldInfoAfter: WIAfterEntries.join('\n'),
                WIBeforeEntries,
                WIAfterEntries,
                ANBeforeEntries,
                ANAfterEntries,
                WIDepthEntries,
                EMEntries,
                outletEntries,

                // Backward-compatibility and convenience aliases
                anBefore: ANBeforeEntries,
                anAfter: ANAfterEntries,
                worldInfoExamples: EMEntries,
                worldInfoDepth: WIDepthEntries,
                depthEntries,

                totalCharsUsed,
                totalTokensUsed: currentTokensUsed,
                tokenBudgetOverflowed,
                stats: {
                    totalScanned: eligibleEntries.length,
                    passes: pass,
                    durationMs: Date.now() - startTime,
                    tokenCountMode: hasCustomTokenizer ? 'callback' : (budget > 0 ? 'estimated' : 'unlimited'),
                },
            };
        };

        // Core assembly accumulator
        const createAssembler = () => {
            const WIBeforeEntries = [];
            const WIAfterEntries = [];
            const ANBeforeEntries = [];
            const ANAfterEntries = [];
            const WIDepthEntries = [];
            const EMEntries = [];
            const outletEntries = {};
            const depthEntries = [];
            const includedEntries = [];
            const excludedEntries = [];

            let currentTokensUsed = 0;
            let tokenBudgetOverflowed = false;
            let totalCharsUsed = 0;

            const processEntry = (entry, tokenCount) => {
                let content = entry.content || '';
                if (typeof options.substituteMacros === 'function') {
                    content = options.substituteMacros(content, entry);
                } else if (options.macros && typeof options.macros === 'object') {
                    for (const [k, v] of Object.entries(options.macros)) {
                        content = content.replaceAll(k, v);
                    }
                }

                const isIgnoreBudget = Boolean(entry.ignoreBudget);
                const tokens = typeof tokenCount === 'number' && !isNaN(tokenCount) ? tokenCount : 0;

                // Budget enforcement:
                // Non-ignoreBudget entries are skipped if budget has overflowed or will overflow.
                // Entries with ignoreBudget: true bypass budget limits entirely.
                if (budget > 0 && !isIgnoreBudget) {
                    if (tokenBudgetOverflowed || (currentTokensUsed + tokens > budget)) {
                        tokenBudgetOverflowed = true;
                        excludedEntries.push(entry);
                        return;
                    }
                }

                includedEntries.push(entry);

                if (!isIgnoreBudget) {
                    currentTokensUsed += tokens;
                }
                totalCharsUsed += content.length;

                const pos = normalizePosition(entry.position);
                switch (pos) {
                    case WI_POSITION.BEFORE_CHAR:
                        WIBeforeEntries.push(content);
                        break;
                    case WI_POSITION.AFTER_CHAR:
                        WIAfterEntries.push(content);
                        break;
                    case WI_POSITION.AN_TOP:
                        ANBeforeEntries.push(content);
                        break;
                    case WI_POSITION.AN_BOTTOM:
                        ANAfterEntries.push(content);
                        break;
                    case WI_POSITION.AT_DEPTH: {
                        const depth = entry.depth ?? 4;
                        const role = entry.role ?? 0;
                        const existing = WIDepthEntries.find(d => d.depth === depth && d.role === role);
                        if (existing) {
                            existing.entries.push(content);
                        } else {
                            WIDepthEntries.push({
                                depth,
                                role,
                                entries: [content],
                            });
                        }
                        // Backward compatibility flat format
                        depthEntries.push({
                            depth,
                            role,
                            content,
                            order: entry.order ?? 100,
                        });
                        break;
                    }
                    case WI_POSITION.EM_TOP:
                        EMEntries.push({
                            position: WI_ANCHOR_POSITION.BEFORE,
                            content,
                        });
                        break;
                    case WI_POSITION.EM_BOTTOM:
                        EMEntries.push({
                            position: WI_ANCHOR_POSITION.AFTER,
                            content,
                        });
                        break;
                    case WI_POSITION.OUTLET: {
                        const outletName = entry.outletName;
                        if (outletName) {
                            if (!outletEntries[outletName]) {
                                outletEntries[outletName] = [];
                            }
                            outletEntries[outletName].push(content);
                        }
                        break;
                    }
                    default:
                        WIBeforeEntries.push(content);
                        break;
                }
            };

            return {
                WIBeforeEntries,
                WIAfterEntries,
                ANBeforeEntries,
                ANAfterEntries,
                WIDepthEntries,
                EMEntries,
                outletEntries,
                depthEntries,
                includedEntries,
                excludedEntries,
                get currentTokensUsed() { return currentTokensUsed; },
                get totalCharsUsed() { return totalCharsUsed; },
                get tokenBudgetOverflowed() { return tokenBudgetOverflowed; },
                processEntry,
            };
        };

        // Guarantee 1: If countTokens is async, scan MUST ALWAYS return a Promise (even for 0 matches)
        if (isAsyncTokenizer) {
            return (async () => {
                const assembler = createAssembler();
                for (const entry of matchedEntries) {
                    let content = entry.content || '';
                    if (typeof options.substituteMacros === 'function') {
                        content = options.substituteMacros(content, entry);
                    } else if (options.macros && typeof options.macros === 'object') {
                        for (const [k, v] of Object.entries(options.macros)) {
                            content = content.replaceAll(k, v);
                        }
                    }
                    const tokens = await countTokensFn(content, entry);
                    assembler.processEntry(entry, tokens);
                }
                return formatResult(assembler);
            })();
        }

        // Synchronous pipeline (returns standard object)
        const assembler = createAssembler();
        for (const entry of matchedEntries) {
            let content = entry.content || '';
            if (typeof options.substituteMacros === 'function') {
                content = options.substituteMacros(content, entry);
            } else if (options.macros && typeof options.macros === 'object') {
                for (const [k, v] of Object.entries(options.macros)) {
                    content = content.replaceAll(k, v);
                }
            }
            const tokens = countTokensFn(content, entry);
            assembler.processEntry(entry, tokens);
        }

        return formatResult(assembler);
    }

    /**
     * Explicit asynchronous scan method.
     * @param {object} params
     * @returns {Promise<object>}
     */
    static async scanAsync(params = {}) {
        return Promise.resolve(this.scan(params));
    }
}

export default WorldInfoEngine;
