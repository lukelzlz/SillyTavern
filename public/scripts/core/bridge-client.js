/**
 * BridgeClient handles WebSocket connection to the server Headless Core,
 * bridging server-side state, events, and intercept handshakes.
 */

let scriptEventSource = null;
if (typeof window !== 'undefined') {
    try {
        const scriptMod = await import('../../script.js');
        scriptEventSource = scriptMod.eventSource;
    } catch {
        scriptEventSource = window.eventSource || null;
    }
}

export class BridgeClient {
    /**
     * @param {object} [options]
     * @param {string} [options.userId]
     * @param {string} [options.wsUrl]
     * @param {any} [options.wsFactory]
     * @param {any} [options.eventSource]
     * @param {any[]} [options.chat]
     * @param {Record<string, unknown>} [options.chatMetadata]
     * @param {boolean} [options.autoConnect=true]
     * @param {boolean} [options.observeMutations=true]
     */
    constructor(options = {}) {
        this.options = options;
        this.userId = options.userId || null;
        this.wsUrl = options.wsUrl || null;
        this.wsFactory = options.wsFactory || (typeof WebSocket !== 'undefined' ? WebSocket : null);
        this.customEventSource = options.eventSource || null;
        this.observeMutations = options.observeMutations !== false;

        /** @type {any[]} Local in-place chat array mirror */
        this.chat = options.chat || (typeof window !== 'undefined' && Array.isArray(window.chat) ? window.chat : []);
        /** @type {Record<string, unknown>} Local in-place metadata object mirror */
        this.chatMetadata = options.chatMetadata || (typeof window !== 'undefined' && window.chat_metadata ? window.chat_metadata : { variables: {} });
        if (!this.chatMetadata.variables) {
            this.chatMetadata.variables = {};
        }

        /** @type {number} Monotonic state version */
        this.stateVersion = 0;

        /** @type {boolean} Flag to prevent mutation feedback loop during remote patch application */
        this.isApplyingRemote = false;

        /** @type {boolean} Flag to prevent concurrent snapshot pulls */
        this.isPullingSnapshot = false;

        /** @type {object[]} Pending out-of-order patches queued during version gap recovery */
        this.pendingPatches = [];

        /** @type {(() => void)|null} Cleanup handler for mutation observation hooks */
        this.unbindChatHook = null;

        /** @type {WebSocket|null} */
        this.ws = null;
        this.isConnected = false;
        this.reconnectAttempts = 0;
        this.reconnectTimer = null;

        /** @type {Map<string, { resolve: Function, reject: Function, timer: NodeJS.Timeout }>} */
        this.pendingRpc = new Map();

        // Bind initial state container with mutation observation
        if (this.chat) {
            this.bindState({ chat: this.chat, chatMetadata: this.chatMetadata });
        }

        if (options.autoConnect !== false && (typeof window !== 'undefined' || options.wsUrl)) {
            this.init();
        }
    }

    init() {
        this.connect();
    }

    getEventSource() {
        return this.customEventSource || scriptEventSource || (typeof window !== 'undefined' ? window.eventSource : null);
    }

    /**
     * Unbind active mutation observation hooks to prevent memory leaks.
     */
    unbindState() {
        if (typeof this.unbindChatHook === 'function') {
            this.unbindChatHook();
            this.unbindChatHook = null;
        }
    }

    /**
     * Explicitly bind or re-bind state containers to maintain constant memory references
     * and hook array mutation methods for reverse syncing without polling.
     * @param {object} containers
     * @param {any[]} [containers.chat]
     * @param {Record<string, unknown>} [containers.chatMetadata]
     */
    bindState({ chat, chatMetadata } = {}) {
        this.unbindState();

        if (Array.isArray(chat)) {
            this.chat = chat;
        }
        if (chatMetadata && typeof chatMetadata === 'object') {
            this.chatMetadata = chatMetadata;
            if (!this.chatMetadata.variables) {
                this.chatMetadata.variables = {};
            }
        }

        if (this.observeMutations && Array.isArray(this.chat)) {
            const target = this.chat;
            const origPush = target.push;
            const origSplice = target.splice;
            const origPop = target.pop;
            const origShift = target.shift;
            const origUnshift = target.unshift;

            target.push = (...items) => {
                const ret = origPush.apply(target, items);
                if (!this.isApplyingRemote && this.isConnected) {
                    for (const item of items) {
                        this.appendMessage(item).catch((err) => console.error('[Core Bridge] push sync error:', err));
                    }
                }
                return ret;
            };

            target.splice = (start, deleteCount, ...items) => {
                const ret = origSplice.apply(target, [start, deleteCount, ...items]);
                if (!this.isApplyingRemote && this.isConnected) {
                    this.spliceChat(start, deleteCount, items).catch((err) => console.error('[Core Bridge] splice sync error:', err));
                }
                return ret;
            };

            target.pop = () => {
                const delIndex = target.length - 1;
                const ret = origPop.apply(target);
                if (!this.isApplyingRemote && this.isConnected && delIndex >= 0) {
                    this.deleteMessage(delIndex).catch((err) => console.error('[Core Bridge] pop sync error:', err));
                }
                return ret;
            };

            target.shift = () => {
                const ret = origShift.apply(target);
                if (!this.isApplyingRemote && this.isConnected) {
                    this.deleteMessage(0).catch((err) => console.error('[Core Bridge] shift sync error:', err));
                }
                return ret;
            };

            target.unshift = (...items) => {
                const ret = origUnshift.apply(target, items);
                if (!this.isApplyingRemote && this.isConnected) {
                    this.spliceChat(0, 0, items).catch((err) => console.error('[Core Bridge] unshift sync error:', err));
                }
                return ret;
            };

            this.unbindChatHook = () => {
                delete target.push;
                delete target.splice;
                delete target.pop;
                delete target.shift;
                delete target.unshift;
            };
        }
    }

    /**
     * In-place apply a full snapshot received from server without breaking object references.
     * @param {object} snapshot
     * @returns {boolean}
     */
    applySnapshot(snapshot) {
        if (!snapshot || typeof snapshot !== 'object') return false;

        this.isApplyingRemote = true;
        try {
            // 1. In-place sync chat array
            if (this.chat && Array.isArray(snapshot.chat)) {
                this.chat.length = 0;
                this.chat.push(...snapshot.chat);
            }

            // 2. In-place sync metadata object (preserve variables object reference and support deletion semantics)
            if (this.chatMetadata && snapshot.chatMetadata && typeof snapshot.chatMetadata === 'object') {
                const incomingVars = snapshot.chatMetadata.variables && typeof snapshot.chatMetadata.variables === 'object'
                    ? snapshot.chatMetadata.variables
                    : {};

                this.chatMetadata.variables = this.chatMetadata.variables || {};

                // In-place mutate variables object without replacing reference or setting undefined
                for (const key of Object.keys(this.chatMetadata.variables)) {
                    if (!(key in incomingVars)) {
                        delete this.chatMetadata.variables[key];
                    }
                }
                Object.assign(this.chatMetadata.variables, incomingVars);

                const remaining = { ...snapshot.chatMetadata };
                delete remaining.variables;
                for (const key of Object.keys(this.chatMetadata)) {
                    if (key !== 'variables' && !(key in remaining)) {
                        delete this.chatMetadata[key];
                    }
                }
                Object.assign(this.chatMetadata, remaining);
            }

            const ver = snapshot.stateVersion ?? snapshot.version;
            if (typeof ver === 'number') {
                this.stateVersion = ver;
            }

            // Drop any queued patches that are older than or equal to current snapshot version
            this.pendingPatches = this.pendingPatches.filter((p) => p.version > this.stateVersion);

            // Drain any pending patches that sequentially follow this snapshot
            this.#drainPendingPatches();
        } finally {
            this.isApplyingRemote = false;
        }

        return true;
    }

    /**
     * In-place apply an incremental state patch from server.
     * Strictly enforces ordered application and triggers pullSnapshot on version gap.
     * @param {object} patch
     * @returns {boolean}
     */
    applyPatch(patch) {
        if (!patch || typeof patch !== 'object') return false;
        const { op, version } = patch;

        if (typeof version === 'number') {
            // Drop duplicate or stale patch
            if (this.stateVersion > 0 && version <= this.stateVersion) {
                return false;
            }

            // Version gap detected: DO NOT execute out of order!
            if (this.stateVersion > 0 && version > this.stateVersion + 1) {
                console.warn(`[Core Bridge] Version gap detected (${this.stateVersion} -> ${version}), buffering patch and pulling snapshot`);
                if (!this.pendingPatches.some((p) => p.version === version)) {
                    this.pendingPatches.push(patch);
                    this.pendingPatches.sort((a, b) => a.version - b.version);
                }
                if (!this.isPullingSnapshot) {
                    this.isPullingSnapshot = true;
                    this.pullSnapshot().finally(() => {
                        this.isPullingSnapshot = false;
                    });
                }
                return false;
            }
        }

        this.isApplyingRemote = true;
        try {
            switch (op) {
                case 'append': {
                    if (this.chat && patch.message) {
                        this.chat.push(patch.message);
                    }
                    break;
                }
                case 'update': {
                    const idx = patch.index;
                    if (this.chat && idx >= 0 && idx < this.chat.length) {
                        if (patch.updates) {
                            Object.assign(this.chat[idx], patch.updates);
                        } else if (patch.message) {
                            this.chat[idx] = patch.message;
                        }
                    }
                    break;
                }
                case 'delete': {
                    const idx = patch.index;
                    if (this.chat && idx >= 0 && idx < this.chat.length) {
                        this.chat.splice(idx, 1);
                    }
                    break;
                }
                case 'splice': {
                    if (this.chat) {
                        const start = patch.start ?? 0;
                        const deleteCount = patch.deleteCount ?? 0;
                        const items = Array.isArray(patch.items) ? patch.items : [];
                        this.chat.splice(start, deleteCount, ...items);
                    }
                    break;
                }
                case 'setMetadata': {
                    if (this.chatMetadata && patch.updates && typeof patch.updates === 'object') {
                        if (patch.updates.variables && typeof patch.updates.variables === 'object') {
                            this.chatMetadata.variables = this.chatMetadata.variables || {};
                            for (const [k, v] of Object.entries(patch.updates.variables)) {
                                if (v === null || v === undefined) {
                                    delete this.chatMetadata.variables[k];
                                } else {
                                    this.chatMetadata.variables[k] = v;
                                }
                            }
                            const rest = { ...patch.updates };
                            delete rest.variables;
                            Object.assign(this.chatMetadata, rest);
                        } else {
                            Object.assign(this.chatMetadata, patch.updates);
                        }
                    }
                    break;
                }
                case 'snapshot': {
                    this.applySnapshot(patch.snapshot || patch);
                    break;
                }
                default:
                    console.warn('[Core Bridge] Unknown patch op:', op);
                    return false;
            }

            if (typeof version === 'number') {
                this.stateVersion = version;
            }

            this.#drainPendingPatches();
        } finally {
            this.isApplyingRemote = false;
        }

        return true;
    }

    /**
     * Drain buffered contiguous patches following stateVersion.
     */
    #drainPendingPatches() {
        while (this.pendingPatches.length > 0 && this.pendingPatches[0].version <= this.stateVersion) {
            this.pendingPatches.shift();
        }

        while (this.pendingPatches.length > 0 && this.pendingPatches[0].version === this.stateVersion + 1) {
            const nextPatch = this.pendingPatches.shift();
            this.applyPatch(nextPatch);
        }
    }

    getWsUrl() {
        if (this.wsUrl) return this.wsUrl;
        if (typeof window !== 'undefined' && window.location) {
            const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
            const host = window.location.host;
            const query = this.userId ? `?userId=${encodeURIComponent(this.userId)}` : '';
            return `${protocol}//${host}/api/bridge/ws${query}`;
        }
        return 'ws://localhost:8000/api/bridge/ws';
    }

    connect() {
        const WsClass = this.wsFactory || (typeof WebSocket !== 'undefined' ? WebSocket : null);
        if (!WsClass) {
            console.warn('[Core Bridge] No WebSocket implementation available');
            return;
        }

        if (this.ws && (this.ws.readyState === WsClass.OPEN || this.ws.readyState === WsClass.CONNECTING)) {
            return;
        }

        try {
            const url = this.getWsUrl();
            this.ws = new WsClass(url);

            this.ws.onopen = () => {
                console.log('[Core Bridge] Connected to SillyTavern Headless Core');
                this.isConnected = true;
                this.reconnectAttempts = 0;
            };

            this.ws.onmessage = (event) => {
                this.handleMessage(event.data);
            };

            this.ws.onclose = () => {
                this.isConnected = false;
                this.scheduleReconnect();
            };

            this.ws.onerror = (err) => {
                console.warn('[Core Bridge] WebSocket error:', err);
                if (this.ws && typeof this.ws.close === 'function') {
                    this.ws.close();
                }
            };
        } catch (e) {
            console.error('[Core Bridge] Connection failed:', e);
            this.scheduleReconnect();
        }
    }

    scheduleReconnect() {
        if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
        const delay = Math.min(1000 * Math.pow(1.5, this.reconnectAttempts), 15000);
        this.reconnectAttempts++;
        this.reconnectTimer = setTimeout(() => {
            console.log(`[Core Bridge] Reconnecting (attempt ${this.reconnectAttempts})...`);
            this.connect();
        }, delay);
    }

    async handleMessage(rawData) {
        try {
            const msg = JSON.parse(rawData);

            // 1. RPC Response
            if (msg.type === 'rpc_result') {
                const pending = this.pendingRpc.get(msg.id);
                if (pending) {
                    clearTimeout(pending.timer);
                    this.pendingRpc.delete(msg.id);
                    if (msg.error) {
                        pending.reject(new Error(msg.error));
                    } else {
                        pending.resolve(msg.result);
                    }
                }
                return;
            }

            // 2. Direct State Patch Broadcast
            if (msg.type === 'state:patch') {
                this.applyPatch(msg.patch || msg.data || msg);
                return;
            }

            // 3. Direct State Snapshot Broadcast
            if (msg.type === 'state:snapshot') {
                this.applySnapshot(msg.snapshot || msg.data || msg);
                return;
            }

            // 4. Event broadcast from server -> transparently apply state mirror and trigger local eventSource
            if (msg.type === 'event') {
                const { event, data } = msg;

                if (event === 'state:patch') {
                    this.applyPatch(data);
                } else if (event === 'state:snapshot') {
                    this.applySnapshot(data?.snapshot || data);
                }

                const es = this.getEventSource();
                if (es && typeof es.emit === 'function') {
                    await es.emit(event, data);
                }
                return;
            }

            // 5. Interception Request (e.g. CHAT_COMPLETION_PROMPT_READY)
            if (msg.type === 'intercept_req') {
                const { interceptId, event, payload } = msg;
                try {
                    const es = this.getEventSource();
                    if (es && typeof es.emit === 'function') {
                        // Pass payload to client plugins to examine/mutate
                        await es.emit(event, payload);
                    }
                } catch (e) {
                    console.error(`[Core Bridge] Interception hook error for ${event}:`, e);
                } finally {
                    // Acknowledge back to server with the (potentially modified) payload
                    this.send({
                        type: 'intercept_ack',
                        interceptId,
                        payload,
                    });
                }
                return;
            }

            // 6. Initial handshake
            if (msg.type === 'handshake') {
                if (msg.userId) this.userId = msg.userId;
                if (msg.snapshot && (msg.snapshot.stateVersion > 0 || (Array.isArray(msg.snapshot.chat) && msg.snapshot.chat.length > 0))) {
                    this.applySnapshot(msg.snapshot);
                }
                console.log('[Core Bridge] Handshake complete:', msg.summary);
            }
        } catch (e) {
            console.error('[Core Bridge] Error parsing message:', e);
        }
    }

    send(data) {
        const WsClass = this.wsFactory || (typeof WebSocket !== 'undefined' ? WebSocket : null);
        const openState = WsClass ? WsClass.OPEN : 1;
        if (this.ws && this.ws.readyState === openState) {
            this.ws.send(JSON.stringify(data));
            return true;
        }
        return false;
    }

    /**
     * Call an RPC method on the server Headless Core.
     * @param {string} method
     * @param {Record<string, unknown>} params
     * @param {number} [timeoutMs=5000]
     * @returns {Promise<any>}
     */
    call(method, params = {}, timeoutMs = 5000) {
        return new Promise((resolve, reject) => {
            const id = Math.random().toString(36).slice(2);
            const timer = setTimeout(() => {
                this.pendingRpc.delete(id);
                reject(new Error(`[Core Bridge] RPC call '${method}' timed out after ${timeoutMs}ms`));
            }, timeoutMs);

            this.pendingRpc.set(id, { resolve, reject, timer });

            const sent = this.send({
                type: 'rpc',
                id,
                method,
                params,
            });

            if (!sent) {
                clearTimeout(timer);
                this.pendingRpc.delete(id);
                reject(new Error('[Core Bridge] WebSocket is not connected'));
            }
        });
    }

    /**
     * Pull full state snapshot from server and in-place sync local mirror.
     */
    async pullSnapshot() {
        const snapshot = await this.call('getStateSnapshot');
        if (snapshot) {
            this.applySnapshot(snapshot);
        }
        return snapshot;
    }

    /**
     * Send an incremental state patch to server.
     * @param {object} patch
     */
    sendPatch(patch) {
        return this.call('applyPatch', { patch, baseVersion: this.stateVersion });
    }

    /**
     * Synchronize client full state to server.
     * @param {object} state
     */
    syncFullState(state) {
        return this.call('syncFullState', state);
    }

    /**
     * Append a newly appended message to server.
     * @param {any} message
     */
    appendMessage(message) {
        return this.call('appendMessage', { message });
    }

    /**
     * Update an existing message on server.
     * @param {number} index
     * @param {object} updates
     */
    updateMessage(index, updates) {
        return this.call('updateMessage', { index, updates });
    }

    /**
     * Delete a message on server.
     * @param {number} index
     */
    deleteMessage(index) {
        return this.call('deleteMessage', { index });
    }

    /**
     * Splice messages on server.
     * @param {number} start
     * @param {number} deleteCount
     * @param {any[]} [items=[]]
     */
    spliceChat(start, deleteCount, items = []) {
        return this.call('spliceChat', { start, deleteCount, items });
    }

    /**
     * Update metadata on server.
     * @param {Record<string, unknown>} updates
     */
    updateMetadata(updates) {
        return this.call('updateMetadata', { updates });
    }

    close() {
        if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
        for (const pending of this.pendingRpc.values()) {
            clearTimeout(pending.timer);
            pending.reject(new Error('[Core Bridge] Client closed'));
        }
        this.pendingRpc.clear();
        this.unbindState();
        if (this.ws) {
            if (typeof this.ws.close === 'function') {
                this.ws.close();
            }
            this.ws = null;
        }
        this.isConnected = false;
    }
}

export const coreBridge = new BridgeClient();
if (typeof window !== 'undefined') {
    window.coreBridge = coreBridge;
}
export default coreBridge;
