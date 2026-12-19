import {
    WorldInfoEngine,
    WI_LOGIC,
    WI_POSITION,
    WI_ANCHOR_POSITION,
    normalizePosition,
} from '../src/core/world-info-engine.js';

async function runWorldInfoTests() {
    console.log('--- Starting World Info Server Engine Tests ---');

    // Test 1: Primary Keyword Matching
    console.log('[Test 1] Primary Keyword Matching...');
    const entries1 = [
        { uid: 1, key: ['Tavern', 'Inn'], content: 'A bustling tavern with adventurers.', position: WI_POSITION.BEFORE_CHAR },
        { uid: 2, key: ['Castle'], content: 'A grand royal castle.', position: WI_POSITION.BEFORE_CHAR },
    ];
    const res1 = WorldInfoEngine.scan({ entries: entries1, text: 'The party entered the local tavern to rest.' });
    if (res1.activatedCount !== 1 || !res1.worldInfoBefore.includes('bustling tavern')) {
        throw new Error(`Test 1 Failed: ${JSON.stringify(res1)}`);
    }
    console.log('✓ Test 1 Passed: Primary keyword activated correctly');

    // Test 2: Regex Matching
    console.log('[Test 2] Regex Matching in keys...');
    const entries2 = [
        { uid: 3, key: ['/potion\\s+of\\s+healing/i'], content: 'Restores 2d4+2 hit points.', position: WI_POSITION.AFTER_CHAR },
    ];
    const res2 = WorldInfoEngine.scan({ entries: entries2, text: 'He drank a Potion of Healing quickly.' });
    if (res2.activatedCount !== 1 || !res2.worldInfoAfter.includes('Restores 2d4+2')) {
        throw new Error(`Test 2 Failed: ${JSON.stringify(res2)}`);
    }
    console.log('✓ Test 2 Passed: Regex pattern matched');

    // Test 3: Selective Logic (AND_ALL vs NOT_ANY)
    console.log('[Test 3] Selective Logic...');
    const entries3 = [
        {
            uid: 4,
            key: ['Dragon'],
            selective: true,
            selectiveLogic: WI_LOGIC.AND_ALL,
            keysecondary: ['Red', 'Fire'],
            content: 'Ancient Red Dragon breathing fire.',
            position: WI_POSITION.BEFORE_CHAR,
        },
        {
            uid: 5,
            key: ['Goblin'],
            selective: true,
            selectiveLogic: WI_LOGIC.NOT_ANY,
            keysecondary: ['King', 'Boss'],
            content: 'A generic low-level goblin minion.',
            position: WI_POSITION.BEFORE_CHAR,
        },
    ];

    // Case 3a: Dragon + Red + Fire -> Match
    const res3a = WorldInfoEngine.scan({ entries: entries3, text: 'A giant Red Dragon breathing Fire emerged!' });
    if (res3a.activatedCount !== 1 || !res3a.worldInfoBefore.includes('Ancient Red Dragon')) {
        throw new Error(`Test 3a Failed: ${JSON.stringify(res3a)}`);
    }

    // Case 3b: Dragon + Red (missing Fire) -> Should NOT match
    const res3b = WorldInfoEngine.scan({ entries: entries3, text: 'A giant Red Dragon emerged!' });
    if (res3b.activatedCount !== 0) {
        throw new Error(`Test 3b Failed: Expected 0 matches, got ${res3b.activatedCount}`);
    }

    // Case 3c: Goblin (no King) -> Match
    const res3c = WorldInfoEngine.scan({ entries: entries3, text: 'A small goblin scouts ahead.' });
    if (res3c.activatedCount !== 1 || !res3c.worldInfoBefore.includes('generic low-level goblin')) {
        throw new Error(`Test 3c Failed: ${JSON.stringify(res3c)}`);
    }

    // Case 3d: Goblin + King -> Should NOT match (NOT_ANY logic)
    const res3d = WorldInfoEngine.scan({ entries: entries3, text: 'All hail the Goblin King!' });
    if (res3d.activatedCount !== 0) {
        throw new Error(`Test 3d Failed: Expected 0 matches for Goblin King, got ${res3d.activatedCount}`);
    }
    console.log('✓ Test 3 Passed: Selective logic (AND_ALL & NOT_ANY) verified');

    // Test 4: Constant Entries
    console.log('[Test 4] Constant Entries...');
    const entries4 = [
        { uid: 6, constant: true, content: 'Universal World Law: Magic exists.', position: WI_POSITION.BEFORE_CHAR },
        { uid: 7, key: ['Alien'], content: 'Extraterrestrial life.', position: WI_POSITION.BEFORE_CHAR },
    ];
    const res4 = WorldInfoEngine.scan({ entries: entries4, text: 'Just walking in the park.' });
    if (res4.activatedCount !== 1 || !res4.worldInfoBefore.includes('Universal World Law')) {
        throw new Error('Test 4 Failed: Constant entry didn\'t activate');
    }
    console.log('✓ Test 4 Passed: Constant entry activated unconditionally');

    // Test 5: Recursive Cascade Activation
    console.log('[Test 5] Recursive Cascade Matching...');
    const entries5 = [
        {
            uid: 8,
            key: ['Artifact'],
            content: 'The ancient Artifact was created by the Order of Shadows.',
            position: WI_POSITION.BEFORE_CHAR,
            order: 10,
        },
        {
            uid: 9,
            key: ['Order of Shadows'],
            content: 'The Order of Shadows is a secretive guild of assassins.',
            position: WI_POSITION.BEFORE_CHAR,
            order: 20,
        },
    ];
    const res5 = WorldInfoEngine.scan({
        entries: entries5,
        text: 'He found a mystical Artifact.',
        options: { maxRecursionSteps: 2 },
    });
    if (res5.activatedCount !== 2 || res5.stats.passes < 2) {
        throw new Error(`Test 5 Failed: Recursive activation failed: ${JSON.stringify(res5)}`);
    }
    console.log(`✓ Test 5 Passed: Recursive cascade triggered (passes: ${res5.stats.passes}, activated: ${res5.activatedCount})`);

    // Test 6: 8 Canonical Position Dispatch & Normalization (ANBefore, ANAfter, EM, Outlet strict check)
    console.log('[Test 6] 8 Canonical Position Dispatch & Object Shapes...');
    const entries6 = [
        { uid: 'p0', key: ['test'], content: 'Pos0 Before', position: WI_POSITION.BEFORE, order: 10 },
        { uid: 'p1', key: ['test'], content: 'Pos1 After', position: 'after_char', order: 20 },
        { uid: 'p2', key: ['test'], content: 'Pos2 ANTop', position: 'ANTop', order: 30 },
        { uid: 'p3', key: ['test'], content: 'Pos3 ANBottom', position: WI_POSITION.AN_BOTTOM, order: 40 },
        { uid: 'p4', key: ['test'], content: 'Pos4 AtDepth', position: 'at_depth', depth: 2, role: 0, order: 50 },
        { uid: 'p5', key: ['test'], content: 'Pos5 EMTop', position: 'EMTop', order: 60 },
        { uid: 'p6', key: ['test'], content: 'Pos6 EMBottom', position: WI_POSITION.EM_BOTTOM, order: 70 },
        { uid: 'p7', key: ['test'], content: 'Pos7 Outlet', position: 'outlet', outletName: 'custom_slot', order: 80 },
    ];
    const res6 = WorldInfoEngine.scan({ entries: entries6, text: 'This is a test prompt' });

    // Strict assertions on names & types
    if (res6.worldInfoBefore !== 'Pos0 Before' || !Array.isArray(res6.WIBeforeEntries) || res6.WIBeforeEntries[0] !== 'Pos0 Before') {
        throw new Error(`Test 6 Failed: Position BEFORE incorrect: ${JSON.stringify(res6)}`);
    }
    if (res6.worldInfoAfter !== 'Pos1 After' || !Array.isArray(res6.WIAfterEntries) || res6.WIAfterEntries[0] !== 'Pos1 After') {
        throw new Error('Test 6 Failed: Position AFTER incorrect');
    }
    // ANBefore / ANAfter must be Array<string>
    if (!Array.isArray(res6.ANBeforeEntries) || res6.ANBeforeEntries.length !== 1 || res6.ANBeforeEntries[0] !== 'Pos2 ANTop') {
        throw new Error(`Test 6 Failed: ANBeforeEntries must be string[], got: ${JSON.stringify(res6.ANBeforeEntries)}`);
    }
    if (!Array.isArray(res6.ANAfterEntries) || res6.ANAfterEntries.length !== 1 || res6.ANAfterEntries[0] !== 'Pos3 ANBottom') {
        throw new Error(`Test 6 Failed: ANAfterEntries must be string[], got: ${JSON.stringify(res6.ANAfterEntries)}`);
    }
    // EMEntries must be Array<{ position: 0|1, content: string }>
    if (!Array.isArray(res6.EMEntries) || res6.EMEntries.length !== 2) {
        throw new Error(`Test 6 Failed: EMEntries must be Array with length 2, got: ${JSON.stringify(res6.EMEntries)}`);
    }
    if (res6.EMEntries[0].position !== WI_ANCHOR_POSITION.BEFORE || res6.EMEntries[0].content !== 'Pos5 EMTop') {
        throw new Error(`Test 6 Failed: EMTop shape mismatch: ${JSON.stringify(res6.EMEntries[0])}`);
    }
    if (res6.EMEntries[1].position !== WI_ANCHOR_POSITION.AFTER || res6.EMEntries[1].content !== 'Pos6 EMBottom') {
        throw new Error(`Test 6 Failed: EMBottom shape mismatch: ${JSON.stringify(res6.EMEntries[1])}`);
    }
    // outletEntries must be Record<string, string[]>
    if (!res6.outletEntries || typeof res6.outletEntries !== 'object' || !Array.isArray(res6.outletEntries.custom_slot)) {
        throw new Error(`Test 6 Failed: outletEntries must be Record<string, string[]>, got: ${JSON.stringify(res6.outletEntries)}`);
    }
    if (res6.outletEntries.custom_slot[0] !== 'Pos7 Outlet') {
        throw new Error(`Test 6 Failed: outlet content incorrect: ${JSON.stringify(res6.outletEntries.custom_slot)}`);
    }
    // Normalization check
    if (normalizePosition('outLet') !== WI_POSITION.OUTLET || normalizePosition(99) !== WI_POSITION.BEFORE) {
        throw new Error('Test 6 Failed: normalizePosition function failed');
    }
    console.log('✓ Test 6 Passed: 8 Canonical positions dispatched and object shapes strictly verified');

    // Test 7: Frontend-compatible WIDepthEntries Aggregation
    console.log('[Test 7] Frontend-compatible WIDepthEntries Aggregation...');
    const entries7 = [
        { uid: 'd1', key: ['magic'], content: 'Deep Magic A', position: WI_POSITION.AT_DEPTH, depth: 3, role: 0, order: 10 },
        { uid: 'd2', key: ['magic'], content: 'Deep Magic B', position: WI_POSITION.AT_DEPTH, depth: 3, role: 0, order: 20 },
        { uid: 'd3', key: ['magic'], content: 'Deep User C', position: WI_POSITION.AT_DEPTH, depth: 3, role: 1, order: 15 },
        { uid: 'd4', key: ['magic'], content: 'Deep System D', position: WI_POSITION.AT_DEPTH, depth: 5, role: 0, order: 5 },
    ];
    const res7 = WorldInfoEngine.scan({ entries: entries7, text: 'A world full of magic.' });

    // Should group into 3 aggregates: (depth 3, role 0), (depth 3, role 1), (depth 5, role 0)
    if (res7.WIDepthEntries.length !== 3) {
        throw new Error(`Test 7 Failed: Expected 3 aggregated depth objects, got ${res7.WIDepthEntries.length}`);
    }
    const depth3Role0 = res7.WIDepthEntries.find(d => d.depth === 3 && d.role === 0);
    if (!depth3Role0 || depth3Role0.entries.length !== 2 || depth3Role0.entries[0] !== 'Deep Magic A' || depth3Role0.entries[1] !== 'Deep Magic B') {
        throw new Error(`Test 7 Failed: WIDepthEntries aggregation mismatch: ${JSON.stringify(depth3Role0)}`);
    }
    // Backward-compatibility flat depthEntries verification
    if (res7.depthEntries.length !== 4 || res7.depthEntries[0].order !== 5) {
        throw new Error(`Test 7 Failed: Backward-compatible flat depthEntries mismatch: ${JSON.stringify(res7.depthEntries)}`);
    }
    console.log('✓ Test 7 Passed: WIDepthEntries aggregated by depth+role, maintaining order');

    // Test 8: Real tokenBudget Callback (No Fake Character Counting)
    console.log('[Test 8] TokenBudget Callback Interface & Non-fake Tokens...');
    const customTokenizer = (text) => {
        const words = text.trim().split(/\s+/).filter(Boolean);
        return words.length; // 1 token per word
    };

    const entries8 = [
        // 5 words = 5 tokens, but 50 characters
        { uid: 'tok1', key: ['budget'], content: 'word1 word2 word3 word4 word5', position: WI_POSITION.BEFORE, order: 1 },
        // 10 words = 10 tokens, but only 20 characters
        { uid: 'tok2', key: ['budget'], content: 'a b c d e f g h i j', position: WI_POSITION.BEFORE, order: 2 },
    ];

    // Budget of 8 tokens: tok1 (5 tokens) fits. tok2 (10 tokens) exceeds 8 (5 + 10 = 15 > 8), so tok2 must be skipped!
    const res8 = WorldInfoEngine.scan({
        entries: entries8,
        text: 'Checking budget limits',
        options: {
            tokenBudget: 8,
            countTokens: customTokenizer,
        },
    });

    if (res8.totalTokensUsed !== 5) {
        throw new Error(`Test 8 Failed: Expected totalTokensUsed=5, got ${res8.totalTokensUsed}`);
    }
    if (!res8.worldInfoBefore.includes('word1') || res8.worldInfoBefore.includes('a b c')) {
        throw new Error(`Test 8 Failed: Token budget not enforced correctly: ${res8.worldInfoBefore}`);
    }
    if (!res8.tokenBudgetOverflowed) {
        throw new Error('Test 8 Failed: Expected tokenBudgetOverflowed=true');
    }
    console.log('✓ Test 8 Passed: Token budget strictly governed by countTokens callback, not char length');

    // Test 9: ignoreBudget Semantics & Anti-False-Positive Assertions
    console.log('[Test 9] ignoreBudget Semantics & Anti-False-Positive Assertions...');
    const entries9 = [
        // Entry 1: 5 tokens. Budget is 6 tokens. Fits!
        { uid: 'ig1', key: ['hero'], content: 'one two three four five', position: WI_POSITION.BEFORE, order: 1 },
        // Entry 2: 5 tokens. Ordinary entry, exceeds remaining budget (5 + 5 = 10 > 6) -> Must be EXCLUDED!
        { uid: 'ig2', key: ['hero'], content: 'six seven eight nine ten', position: WI_POSITION.BEFORE, order: 2, ignoreBudget: false },
        // Entry 3: 5 tokens, BUT ignoreBudget: true -> Must be INCLUDED despite overflow!
        { uid: 'ig3', key: ['hero'], content: 'ignore budget essential lore', position: WI_POSITION.BEFORE, order: 3, ignoreBudget: true },
        // Entry 4: ordinary entry after ignoreBudget -> Still EXCLUDED!
        { uid: 'ig4', key: ['hero'], content: 'another normal lore entry', position: WI_POSITION.BEFORE, order: 4, ignoreBudget: false },
    ];

    const res9 = WorldInfoEngine.scan({
        entries: entries9,
        text: 'A legendary hero appeared.',
        options: {
            budget: 6,
            countTokens: (text) => text.trim().split(/\s+/).length,
        },
    });

    // Content verification
    if (!res9.worldInfoBefore.includes('one two') || !res9.worldInfoBefore.includes('ignore budget')) {
        throw new Error(`Test 9 Failed: Entry 1 or Entry 3 (ignoreBudget) missing: ${res9.worldInfoBefore}`);
    }
    if (res9.worldInfoBefore.includes('six seven') || res9.worldInfoBefore.includes('another normal')) {
        throw new Error(`Test 9 Failed: Ordinary entries that exceeded budget were erroneously included: ${res9.worldInfoBefore}`);
    }
    if (!res9.tokenBudgetOverflowed) {
        throw new Error('Test 9 Failed: Expected tokenBudgetOverflowed to be true');
    }

    // --- Strict Anti-False-Positive Assertions ---
    // 1. All matched vs actually included entries distinction:
    if (res9.matchedCount !== 4 || res9.matchedEntries.length !== 4) {
        throw new Error(`Test 9 Failed: matchedCount should be 4, got ${res9.matchedCount}`);
    }
    if (res9.includedCount !== 2 || res9.includedEntries.length !== 2) {
        throw new Error(`Test 9 Failed: includedCount should be 2, got ${res9.includedCount}`);
    }
    // 2. Front-end contract alignment: activatedEntries must strictly equal includedEntries
    if (res9.activatedCount !== 2 || res9.activatedEntries.length !== 2) {
        throw new Error(`Test 9 Failed [False Positive]: activatedCount (${res9.activatedCount}) does not match includedCount (2)`);
    }
    if (res9.activatedEntries.some(e => e.uid === 'ig2' || e.uid === 'ig4')) {
        throw new Error('Test 9 Failed [False Positive]: activatedEntries contains excluded entry ig2 or ig4!');
    }
    // 3. Excluded entries tracking
    if (res9.excludedCount !== 2 || res9.excludedEntries.length !== 2) {
        throw new Error(`Test 9 Failed: excludedCount should be 2, got ${res9.excludedCount}`);
    }
    const excludedUids = res9.excludedEntries.map(e => e.uid);
    if (!excludedUids.includes('ig2') || !excludedUids.includes('ig4')) {
        throw new Error(`Test 9 Failed: excludedEntries does not contain ig2 and ig4: ${JSON.stringify(excludedUids)}`);
    }
    console.log('✓ Test 9 Passed: ignoreBudget semantics and false-positive prevention assertions verified');

    // Test 10: Explicit Macro Replacer & Explicit scanDepth Interface
    console.log('[Test 10] Explicit Macro & scanDepth Interface...');
    const entries10 = [
        { uid: 'm1', key: ['sword'], content: 'Legendary sword of {{char}} held by {{user}}.', position: WI_POSITION.BEFORE },
        { uid: 'm2', key: ['old_secret'], content: 'Forgotten historical fact.', position: WI_POSITION.BEFORE },
    ];

    const chatHistory = [
        { mes: 'A very old message mentioning old_secret' },
        { mes: 'Recent turn 1: Looking around' },
        { mes: 'Recent turn 2: Found a glowing sword!' },
    ];

    // scanDepth = 2: Only the last 2 messages are scanned. 'old_secret' in message 0 should NOT trigger!
    const res10 = WorldInfoEngine.scan({
        entries: entries10,
        chat: chatHistory,
        options: {
            scanDepth: 2,
            macros: {
                '{{char}}': 'Seraphina',
                '{{user}}': 'Traveler',
            },
        },
    });

    if (res10.activatedCount !== 1) {
        throw new Error(`Test 10 Failed: Expected 1 activated entry, got ${res10.activatedCount}`);
    }
    if (!res10.worldInfoBefore.includes('Legendary sword of Seraphina held by Traveler.')) {
        throw new Error(`Test 10 Failed: Explicit macros were not replaced: ${res10.worldInfoBefore}`);
    }
    console.log('✓ Test 10 Passed: Explicit macro replacement and explicit scanDepth verified');

    // Test 11: Asynchronous Tokenizer Callback & Zero-Match Promise Guarantee
    console.log('[Test 11] Asynchronous Tokenizer Callback & Zero-Match Promise Guarantee...');
    const asyncTokenizer = async (text) => {
        await new Promise(r => setTimeout(r, 2));
        return text.split(/\s+/).length;
    };

    // Subtest 11a: Normal async scan with activations
    const res11Promise = WorldInfoEngine.scan({
        entries: entries8,
        text: 'Checking async budget limits',
        options: {
            tokenBudget: 8,
            countTokens: asyncTokenizer,
        },
    });
    // Must return a Promise immediately
    if (!(res11Promise instanceof Promise) && typeof res11Promise?.then !== 'function') {
        throw new Error('Test 11a Failed: scan did not return a Promise when options.countTokens is async');
    }
    const res11 = await res11Promise;
    if (res11.totalTokensUsed !== 5 || !res11.worldInfoBefore.includes('word1')) {
        throw new Error(`Test 11a Failed: Async scan result incorrect: ${JSON.stringify(res11)}`);
    }

    // Subtest 11b: Zero-match scenario WITH async countTokens -> MUST STILL RETURN PROMISE!
    const zeroMatchPromise = WorldInfoEngine.scan({
        entries: [
            { uid: 'never_match', key: ['nonexistent_key_xyz'], content: 'Should not match', position: WI_POSITION.BEFORE },
        ],
        text: 'Completely unrelated text.',
        options: {
            budget: 10,
            countTokens: asyncTokenizer,
        },
    });
    if (!(zeroMatchPromise instanceof Promise) && typeof zeroMatchPromise?.then !== 'function') {
        throw new Error('Test 11b Failed: scan with 0 matches MUST ALWAYS return a Promise when countTokens is async');
    }
    const zeroMatchRes = await zeroMatchPromise;
    if (zeroMatchRes.activatedCount !== 0 || zeroMatchRes.matchedCount !== 0) {
        throw new Error(`Test 11b Failed: Zero-match expected 0 activated, got ${zeroMatchRes.activatedCount}`);
    }

    // Subtest 11c: Empty entries array WITH async countTokens -> MUST STILL RETURN PROMISE!
    const emptyEntriesPromise = WorldInfoEngine.scan({
        entries: [],
        text: 'Some text',
        options: {
            countTokens: asyncTokenizer,
        },
    });
    if (!(emptyEntriesPromise instanceof Promise) && typeof emptyEntriesPromise?.then !== 'function') {
        throw new Error('Test 11c Failed: scan with empty entries array MUST ALWAYS return a Promise when countTokens is async');
    }
    const emptyRes = await emptyEntriesPromise;
    if (emptyRes.activatedCount !== 0 || emptyRes.worldInfoBefore !== '') {
        throw new Error('Test 11c Failed: Empty entries scan result unexpected');
    }

    console.log('✓ Test 11 Passed: Async countTokens callback stably returns Promise in all cases (including zero-match)');

    console.log('\n🎉 ALL 11 WORLD INFO TESTS PASSED WITH STRICT CONTRACT CHECKS! 🎉');
}

runWorldInfoTests();
