import http from 'node:http';
import express from 'express';
import WebSocket from 'ws';
import { wsBridge } from '../src/core/ws-bridge.js';
import sessionEngine from '../src/core/session-engine.js';
import coreRouter from '../src/endpoints/core.js';
import { BridgeClient } from '../public/scripts/core/bridge-client.js';

async function runTests() {
    console.log('--- Starting Core Bridge Integration Tests ---');

    const app = express();
    app.use(express.json());
    app.use('/api/core', coreRouter);

    const server = http.createServer(app);
    wsBridge.attachServer(server);

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    console.log(`[Test] Test server listening on http://127.0.0.1:${port}`);

    try {
        // Test 1: HTTP /api/core/status
        console.log('[Test 1] Testing /api/core/status...');
        const statusRes = await fetch(`http://127.0.0.1:${port}/api/core/status`);
        const statusJson = await statusRes.json();
        if (!statusJson.ok || statusJson.summary.userId !== 'default') {
            throw new Error(`Invalid status response: ${JSON.stringify(statusJson)}`);
        }
        console.log('✓ /api/core/status passed');

        // Test 2: Real WS Connection & Handshake
        console.log('[Test 2] Testing real WebSocket connection & handshake...');
        const ws = new WebSocket(`ws://127.0.0.1:${port}/api/bridge/ws`);

        const handshake = await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('Handshake timed out')), 3000);
            ws.on('message', (raw) => {
                const msg = JSON.parse(raw.toString());
                if (msg.type === 'handshake') {
                    clearTimeout(timer);
                    resolve(msg);
                }
            });
        });

        if (handshake.status !== 'connected' || handshake.userId !== 'default' || !handshake.snapshot) {
            throw new Error('Handshake failed or snapshot missing');
        }
        console.log('✓ Handshake passed with snapshot');

        // Test 3: Real WS RPC syncFullState
        console.log('[Test 3] Testing real WS RPC syncFullState...');
        const syncResult = await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('RPC timed out')), 3000);
            const rpcId = 'test-rpc-sync';
            const handler = (raw) => {
                const msg = JSON.parse(raw.toString());
                if (msg.type === 'rpc_result' && msg.id === rpcId) {
                    clearTimeout(timer);
                    ws.off('message', handler);
                    resolve(msg.result);
                }
            };
            ws.on('message', handler);
            ws.send(JSON.stringify({
                type: 'rpc',
                id: rpcId,
                method: 'syncFullState',
                params: {
                    characterId: 'char_001',
                    characterName: 'TestBot',
                    chatId: 'chat_001',
                    chat: [{ name: 'User', is_user: true, mes: 'Hello server!' }],
                    metadata: { tokens: 42, variables: { key1: 'value1' } },
                },
            }));
        });

        if (!syncResult.success) {
            throw new Error('RPC syncFullState returned unsuccessful');
        }
        const session = sessionEngine.getSession('default');
        if (session.chat.length !== 1 || session.chat[0].mes !== 'Hello server!') {
            throw new Error('Session state not synced properly');
        }
        console.log('✓ RPC syncFullState passed');

        // Test 4: Server-initiated Event Broadcast over WS
        console.log('[Test 4] Testing Server -> Client event broadcast...');
        const eventPromise = new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('Event broadcast timed out')), 3000);
            const handler = (raw) => {
                const msg = JSON.parse(raw.toString());
                if (msg.type === 'event' && msg.event === 'TOKEN_COUNT_UPDATED') {
                    clearTimeout(timer);
                    ws.off('message', handler);
                    resolve(msg.data);
                }
            };
            ws.on('message', handler);
        });

        wsBridge.broadcastEvent('default', 'TOKEN_COUNT_UPDATED', { count: 1234 });
        const eventData = await eventPromise;
        if (eventData.count !== 1234) {
            throw new Error('Event data mismatch');
        }
        console.log('✓ Event broadcast passed');

        // Test 5: Client Interception Handshake
        console.log('[Test 5] Testing Client Interception Handshake...');
        ws.on('message', (raw) => {
            const msg = JSON.parse(raw.toString());
            if (msg.type === 'intercept_req' && msg.event === 'CHAT_COMPLETION_PROMPT_READY') {
                msg.payload.intercepted = true;
                msg.payload.modifiedBy = 'Plugin-Alpha';
                ws.send(JSON.stringify({
                    type: 'intercept_ack',
                    interceptId: msg.interceptId,
                    payload: msg.payload,
                }));
            }
        });

        const interceptedPayload = await wsBridge.requestInterception(
            'default',
            'CHAT_COMPLETION_PROMPT_READY',
            { prompt: 'Original system prompt' },
            2000,
        );

        if (!interceptedPayload.intercepted || interceptedPayload.modifiedBy !== 'Plugin-Alpha') {
            throw new Error(`Interception failed, payload was: ${JSON.stringify(interceptedPayload)}`);
        }
        console.log('✓ Client Interception Handshake passed! Modified payload:', interceptedPayload);

        // Test 6: User ID resolution extension points (Query, Header, Custom)
        console.log('[Test 6] Testing User ID resolution extension points...');
        const wsUser1 = new WebSocket(`ws://127.0.0.1:${port}/api/bridge/ws?userId=user_alpha`);
        const user1Handshake = await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('User1 handshake timed out')), 3000);
            wsUser1.on('message', (raw) => {
                const msg = JSON.parse(raw.toString());
                if (msg.type === 'handshake') {
                    clearTimeout(timer);
                    resolve(msg);
                }
            });
        });
        if (user1Handshake.userId !== 'user_alpha') {
            throw new Error(`Expected userId user_alpha but got ${user1Handshake.userId}`);
        }

        wsBridge.setUserIdResolver((req) => {
            if (req.headers['x-custom-tenant']) {
                return `tenant_${req.headers['x-custom-tenant']}`;
            }
            return null;
        });

        const wsUser2 = new WebSocket(`ws://127.0.0.1:${port}/api/bridge/ws`, {
            headers: { 'x-custom-tenant': 'dept42' },
        });
        const user2Handshake = await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('User2 handshake timed out')), 3000);
            wsUser2.on('message', (raw) => {
                const msg = JSON.parse(raw.toString());
                if (msg.type === 'handshake') {
                    clearTimeout(timer);
                    resolve(msg);
                }
            });
        });
        if (user2Handshake.userId !== 'tenant_dept42') {
            throw new Error(`Expected tenant_dept42, got ${user2Handshake.userId}`);
        }

        wsBridge.setUserIdResolver(null);
        wsUser1.close();
        wsUser2.close();
        console.log('✓ User ID resolution extension points passed');

        // Test 7: P0-3 Real WS coverage of MESSAGE_EDITED, MESSAGE_DELETED, MESSAGE_RECEIVED with scalar payloads
        console.log('[Test 7] Testing real WS coverage of MESSAGE_EDITED, MESSAGE_DELETED & MESSAGE_RECEIVED...');
        const testUser = 'user_events_coverage';
        const wsSender = new WebSocket(`ws://127.0.0.1:${port}/api/bridge/ws?userId=${testUser}`);
        const wsListener = new WebSocket(`ws://127.0.0.1:${port}/api/bridge/ws?userId=${testUser}`);
        await Promise.all([
            new Promise((res) => wsSender.on('open', res)),
            new Promise((res) => wsListener.on('open', res)),
        ]);

        const eventsReceived = [];
        wsListener.on('message', (raw) => {
            const msg = JSON.parse(raw.toString());
            if (msg.type === 'event' && ['MESSAGE_RECEIVED', 'MESSAGE_EDITED', 'MESSAGE_DELETED', 'state:patch'].includes(msg.event)) {
                eventsReceived.push(msg);
            }
        });

        // 7a: RPC appendMessage over real WS
        let callId = 'c1';
        wsSender.send(JSON.stringify({
            type: 'rpc',
            id: callId,
            method: 'appendMessage',
            params: { message: { name: 'User', is_user: true, mes: 'Msg 0' } },
        }));
        await new Promise((r) => setTimeout(r, 60));

        // 7b: RPC updateMessage over real WS
        callId = 'c2';
        wsSender.send(JSON.stringify({
            type: 'rpc',
            id: callId,
            method: 'updateMessage',
            params: { index: 0, updates: { mes: 'Msg 0 Edited' } },
        }));
        await new Promise((r) => setTimeout(r, 60));

        // 7c: RPC deleteMessage over real WS
        callId = 'c3';
        wsSender.send(JSON.stringify({
            type: 'rpc',
            id: callId,
            method: 'deleteMessage',
            params: { index: 0 },
        }));
        await new Promise((r) => setTimeout(r, 60));

        const msgReceivedEvt = eventsReceived.find((e) => e.event === 'MESSAGE_RECEIVED');
        const msgEditedEvt = eventsReceived.find((e) => e.event === 'MESSAGE_EDITED');
        const msgDeletedEvt = eventsReceived.find((e) => e.event === 'MESSAGE_DELETED');

        if (!msgReceivedEvt || typeof msgReceivedEvt.data !== 'number' || msgReceivedEvt.data !== 0) {
            throw new Error(`MESSAGE_RECEIVED missing or not scalar number: ${JSON.stringify(msgReceivedEvt)}`);
        }
        if (!msgEditedEvt || typeof msgEditedEvt.data !== 'number' || msgEditedEvt.data !== 0) {
            throw new Error(`MESSAGE_EDITED missing or not scalar number: ${JSON.stringify(msgEditedEvt)}`);
        }
        if (!msgDeletedEvt || typeof msgDeletedEvt.data !== 'number' || msgDeletedEvt.data !== 0) {
            throw new Error(`MESSAGE_DELETED missing or not scalar number: ${JSON.stringify(msgDeletedEvt)}`);
        }

        wsSender.close();
        wsListener.close();
        console.log('✓ MESSAGE_EDITED, MESSAGE_DELETED & MESSAGE_RECEIVED scalar payload formats verified');

        // Test 8: P0-1 Client In-place Direct Mutation Observation & Reverse Syncing
        console.log('[Test 8] Testing client in-place mutation observation & reverse syncing (P0-1)...');
        const mirrorChat = [];
        const mirrorMeta = { variables: { counter: 1 } };
        const origArrayRef = mirrorChat;

        const mirrorClient = new BridgeClient({
            wsUrl: `ws://127.0.0.1:${port}/api/bridge/ws?userId=user_reverse_sync`,
            wsFactory: WebSocket,
            chat: mirrorChat,
            chatMetadata: mirrorMeta,
            autoConnect: true,
            observeMutations: true,
        });

        await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('mirrorClient connect timed out')), 3000);
            const interval = setInterval(() => {
                if (mirrorClient.isConnected) {
                    clearInterval(interval);
                    clearTimeout(timer);
                    resolve();
                }
            }, 20);
        });

        // Direct in-place array mutation by plugin/user: chat.push()
        mirrorChat.push({ name: 'User', is_user: true, mes: 'Direct push from client plugin' });
        if (mirrorChat !== origArrayRef) {
            throw new Error('Array reference mutated');
        }

        // Wait for network roundtrip to server
        await new Promise((r) => setTimeout(r, 100));

        const serverSession = sessionEngine.getSession('user_reverse_sync');
        if (serverSession.chat.length !== 1 || serverSession.chat[0].mes !== 'Direct push from client plugin') {
            throw new Error(`Server did not receive reverse synced push: ${JSON.stringify(serverSession.chat)}`);
        }
        console.log('✓ In-place chat.push() reverse synced over real WS');

        // Direct in-place array mutation: chat.splice()
        mirrorChat.splice(0, 1, { name: 'User', is_user: true, mes: 'Direct splice from client' });
        await new Promise((r) => setTimeout(r, 100));

        if (serverSession.chat.length !== 1 || serverSession.chat[0].mes !== 'Direct splice from client') {
            throw new Error(`Server did not receive reverse synced splice: ${JSON.stringify(serverSession.chat)}`);
        }
        console.log('✓ In-place chat.splice() reverse synced over real WS');

        // Unbind verification: after unbindState, direct mutations MUST NOT send WS sync calls
        mirrorClient.unbindState();
        mirrorChat.push({ name: 'User', is_user: true, mes: 'Post unbind local only' });
        await new Promise((r) => setTimeout(r, 60));

        if (serverSession.chat.length !== 1) {
            throw new Error('Mutation after unbindState was improperly synced to server');
        }
        mirrorClient.close();
        console.log('✓ unbindState cleanup verified with zero leak');

        // Test 9: P0-2 Version Gap detection, snapshot pull and out-of-order rejection
        console.log('[Test 9] Testing version gap recovery & out-of-order patch rejection (P0-2)...');
        const gapSession = sessionEngine.getSession('user_gap_test');
        gapSession.syncFullState({
            chat: [{ name: 'User', is_user: true, mes: 'V1 Msg' }],
            metadata: { variables: { level: 1 } },
        });

        const localChat = [{ name: 'User', is_user: true, mes: 'V1 Msg' }];
        const gapClient = new BridgeClient({
            wsUrl: `ws://127.0.0.1:${port}/api/bridge/ws?userId=user_gap_test`,
            wsFactory: WebSocket,
            chat: localChat,
            autoConnect: true,
        });

        await new Promise((resolve) => {
            const check = setInterval(() => {
                if (gapClient.isConnected) {
                    clearInterval(check);
                    resolve();
                }
            }, 20);
        });

        gapClient.stateVersion = 1;

        // Advance server state to version 3
        gapSession.appendMessage({ name: 'Assistant', is_user: false, mes: 'V2 Msg' });
        gapSession.appendMessage({ name: 'User', is_user: true, mes: 'V3 Msg' });

        // Simulate incoming out-of-order patch with version 3 (while client is at version 1)
        const patchV3 = {
            op: 'append',
            message: { name: 'User', is_user: true, mes: 'V3 Msg' },
            index: 2,
            version: 3,
        };

        const appliedImmediately = gapClient.applyPatch(patchV3);
        // It must NOT be applied out of order!
        if (appliedImmediately !== false) {
            throw new Error('Version gap patch was applied out of order!');
        }
        if (localChat.length !== 1) {
            throw new Error('Local chat was mutated out of order before snapshot resolution');
        }
        console.log('✓ Out-of-order patch execution strictly rejected');

        // Wait for pullSnapshot triggered by gap detection
        await new Promise((r) => setTimeout(r, 150));

        if (localChat.length !== 3 || gapClient.stateVersion !== 3) {
            throw new Error(`Auto recovery via pullSnapshot failed, length=${localChat.length}, version=${gapClient.stateVersion}`);
        }
        gapClient.close();
        console.log('✓ Snapshot auto-recovery on version gap passed');

        // Test 10: P0-5 Metadata Variable Deletion Semantics over WS
        console.log('[Test 10] Testing metadata variable deletion semantics (P0-5)...');
        const varSession = sessionEngine.getSession('user_vars_test');
        const varChat = [];
        const varMeta = { variables: { permanent: 'keep', temp: 'delete_me' } };
        const origVarsRef = varMeta.variables;

        const varClient = new BridgeClient({
            wsUrl: `ws://127.0.0.1:${port}/api/bridge/ws?userId=user_vars_test`,
            wsFactory: WebSocket,
            chat: varChat,
            chatMetadata: varMeta,
            autoConnect: true,
        });

        await new Promise((resolve) => {
            const check = setInterval(() => {
                if (varClient.isConnected) {
                    clearInterval(check);
                    resolve();
                }
            }, 20);
        });

        // Server updates metadata with temp = null (deletion semantic)
        const updateResult = varSession.updateMetadata({
            variables: {
                temp: null,
                permanent: 'updated_keep',
                newVar: 'added',
            },
        });
        if (!updateResult.success) throw new Error('updateMetadata failed');

        // Wait for state:patch to arrive at client
        await new Promise((r) => setTimeout(r, 80));

        // Verify server session
        if ('temp' in varSession.chatMetadata.variables) {
            throw new Error('Server did not delete variable key on null update');
        }
        if (varSession.chatMetadata.variables.permanent !== 'updated_keep') {
            throw new Error('Server variable permanent mismatch');
        }

        // Verify client in-place mirror & deletion
        if (varMeta.variables !== origVarsRef) {
            throw new Error('Variable memory reference was broken');
        }
        if ('temp' in varMeta.variables) {
            throw new Error('Client did not delete variable key on patch application');
        }
        if (varMeta.variables.permanent !== 'updated_keep' || varMeta.variables.newVar !== 'added') {
            throw new Error('Client variable updates mismatch');
        }
        varClient.close();
        console.log('✓ Metadata variable deletion semantics & reference preservation verified');

        // Test 11: P0-4 Input Validation & Bounded Sessions
        console.log('[Test 11] Testing input validation & bounded session security (P0-4)...');
        const secSession = sessionEngine.getSession('user_sec_test');

        // Out-of-bounds update
        const invalidUpdate = secSession.updateMessage(999, { mes: 'invalid' });
        if (invalidUpdate.success !== false) throw new Error('Out of bounds update did not fail gracefully');

        // Out-of-bounds delete
        const invalidDelete = secSession.deleteMessage(-1);
        if (invalidDelete.success !== false) throw new Error('Negative index delete did not fail gracefully');

        // Null message append
        const nullAppend = secSession.appendMessage(null);
        if (nullAppend.success !== false) throw new Error('Null message append did not fail gracefully');

        // Verify patch history bound
        for (let i = 0; i < 150; i++) {
            secSession.appendMessage({ name: 'User', is_user: true, mes: `Msg ${i}` });
        }
        if (secSession.patchHistory.length > 100) {
            throw new Error(`Patch history exceeded bound: ${secSession.patchHistory.length}`);
        }

        // Verify LRU session pruning bound
        for (let i = 0; i < 120; i++) {
            sessionEngine.getSession(`transient_user_${i}`);
        }
        if (sessionEngine.sessions.size > 105) {
            throw new Error(`Session cache exceeded bounded limit: ${sessionEngine.sessions.size}`);
        }
        console.log('✓ Input validation & bounded memory protections passed');

        // Cleanup
        ws.close();
        wsBridge.close();
        await new Promise((resolve) => server.close(resolve));
        console.log('\n🎉 ALL 11 NETWORK-LEVEL CORE BRIDGE & STATE MIRROR INTEGRATION TESTS PASSED! 🎉');
        process.exit(0);
    } catch (err) {
        console.error('❌ Test failed with error:', err);
        wsBridge.close();
        server.close();
        process.exit(1);
    }
}

runTests();
