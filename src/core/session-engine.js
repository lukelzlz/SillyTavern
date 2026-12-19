import EventEmitter from 'node:events';

/**
 * @typedef {object} ChatMessage
 * @property {string} name
 * @property {boolean} is_user
 * @property {boolean} is_system
 * @property {string} send_date
 * @property {string} mes
 * @property {string[]} [swipes]
 * @property {number} [swipe_id]
 * @property {Record<string, unknown>} [extra]
 */

const MAX_SESSIONS = 100;
const MAX_PATCH_HISTORY = 100;
const MAX_SPLICE_ITEMS = 500;
const MAX_MESSAGE_LENGTH = 500000;

/**
 * SessionEngine manages stateful session memory and execution pipeline on the server.
 */
export class SessionEngine extends EventEmitter {
    constructor() {
        super();
        /** @type {Map<string, UserSession>} */
        this.sessions = new Map();
    }

    /**
     * Get or create a session by user key (or 'default' for single-user mode).
     * @param {string} [userId='default']
     * @returns {UserSession}
     */
    getSession(userId = 'default') {
        const key = String(userId || 'default');
        let session = this.sessions.get(key);
        if (!session) {
            this.#pruneSessions();
            session = new UserSession(key, this);
            this.sessions.set(key, session);
        }
        session.touch();
        return session;
    }

    /**
     * Delete an existing session by user key.
     * @param {string} userId
     */
    deleteSession(userId) {
        const key = String(userId);
        return this.sessions.delete(key);
    }

    /**
     * Prune oldest idle sessions if session count exceeds bound.
     */
    #pruneSessions() {
        if (this.sessions.size < MAX_SESSIONS) return;

        let oldestKey = null;
        let oldestTime = Infinity;

        for (const [key, session] of this.sessions.entries()) {
            if (key === 'default') continue; // keep default single-user session
            if (session.generationState === 'idle' && session.lastAccessed < oldestTime) {
                oldestTime = session.lastAccessed;
                oldestKey = key;
            }
        }

        if (oldestKey) {
            this.sessions.delete(oldestKey);
        }
    }
}

/**
 * UserSession holds active chat state, character context, and generation state.
 */
export class UserSession extends EventEmitter {
    /**
     * @param {string} userId
     * @param {SessionEngine} engine
     */
    constructor(userId, engine) {
        super();
        this.userId = userId;
        this.engine = engine;

        /** @type {string|null} */
        this.activeCharacterId = null;
        /** @type {string|null} */
        this.activeCharacterName = null;
        /** @type {string|null} */
        this.activeChatId = null;

        /** @type {ChatMessage[]} */
        this.chat = [];
        /** @type {Record<string, unknown>} */
        this.chatMetadata = { variables: {} };
        /** @type {number} */
        this.stateVersion = 0;

        /** @type {'idle'|'generating'|'intercepting'} */
        this.generationState = 'idle';
        /** @type {AbortController|null} */
        this.activeAbortController = null;

        /** @type {number} Last access timestamp */
        this.lastAccessed = Date.now();

        /** @type {object[]} Bounded circular patch history for gap tracking */
        this.patchHistory = [];
    }

    touch() {
        this.lastAccessed = Date.now();
    }

    /**
     * Internal helper to record bounded patch history.
     * @param {object} patch
     */
    #recordPatch(patch) {
        this.patchHistory.push(patch);
        if (this.patchHistory.length > MAX_PATCH_HISTORY) {
            this.patchHistory.shift();
        }
    }

    /**
     * Internal helper to emit an event on both this session and the parent engine with userId.
     * @param {string} eventName
     * @param {Record<string, unknown>} payload
     */
    #emitEvent(eventName, payload) {
        this.touch();
        const data = { userId: this.userId, ...payload };
        this.emit(eventName, data);
        if (this.engine) {
            this.engine.emit(eventName, data);
        }
    }

    /**
     * Synchronize client full state into the server engine.
     * @param {object} params
     * @param {string} [params.characterId]
     * @param {string} [params.characterName]
     * @param {string} [params.chatId]
     * @param {ChatMessage[]} [params.chat]
     * @param {Record<string, unknown>} [params.metadata]
     */
    syncFullState({ characterId, characterName, chatId, chat, metadata }) {
        this.touch();
        if (characterId !== undefined) this.activeCharacterId = characterId ? String(characterId) : null;
        if (characterName !== undefined) this.activeCharacterName = characterName ? String(characterName) : null;
        if (chatId !== undefined) this.activeChatId = chatId ? String(chatId) : null;

        if (Array.isArray(chat)) {
            this.chat = chat.filter((m) => m && typeof m === 'object');
        }

        if (metadata && typeof metadata === 'object') {
            const safeMetadata = { ...metadata };
            if (safeMetadata.variables && typeof safeMetadata.variables === 'object') {
                this.chatMetadata.variables = { ...safeMetadata.variables };
            } else if (!this.chatMetadata.variables) {
                this.chatMetadata.variables = {};
            }
            delete safeMetadata.variables;
            Object.assign(this.chatMetadata, safeMetadata);
        }

        this.stateVersion++;

        const snapshot = this.getSnapshot();

        this.#emitEvent('state:updated', {
            version: this.stateVersion,
            characterId: this.activeCharacterId,
            chatId: this.activeChatId,
            messageCount: this.chat.length,
        });

        this.#emitEvent('state:snapshot', {
            snapshot,
            version: this.stateVersion,
        });

        return { success: true, version: this.stateVersion };
    }

    /**
     * Append a message to the active chat history.
     * @param {ChatMessage} message
     */
    appendMessage(message) {
        this.touch();
        if (!message || typeof message !== 'object') {
            return { success: false, error: 'Invalid message payload' };
        }

        const safeMessage = { ...message };
        if (typeof safeMessage.mes === 'string' && safeMessage.mes.length > MAX_MESSAGE_LENGTH) {
            safeMessage.mes = safeMessage.mes.slice(0, MAX_MESSAGE_LENGTH);
        }

        this.chat.push(safeMessage);
        this.stateVersion++;
        const index = this.chat.length - 1;

        const patch = { op: 'append', message: safeMessage, index, version: this.stateVersion };
        this.#recordPatch(patch);

        this.#emitEvent('message:appended', { message: safeMessage, index, version: this.stateVersion });
        this.#emitEvent('state:patch', { patch, version: this.stateVersion });

        return { success: true, index, version: this.stateVersion };
    }

    /**
     * Update an existing message by index.
     * @param {number} index
     * @param {Partial<ChatMessage>} updates
     */
    updateMessage(index, updates) {
        this.touch();
        if (!Number.isInteger(index) || index < 0 || index >= this.chat.length) {
            return { success: false, error: 'Index out of bounds' };
        }
        if (!updates || typeof updates !== 'object') {
            return { success: false, error: 'Invalid updates payload' };
        }

        const safeUpdates = { ...updates };
        if (typeof safeUpdates.mes === 'string' && safeUpdates.mes.length > MAX_MESSAGE_LENGTH) {
            safeUpdates.mes = safeUpdates.mes.slice(0, MAX_MESSAGE_LENGTH);
        }

        this.chat[index] = { ...this.chat[index], ...safeUpdates };
        this.stateVersion++;

        const patch = {
            op: 'update',
            index,
            updates: safeUpdates,
            message: this.chat[index],
            version: this.stateVersion,
        };
        this.#recordPatch(patch);

        this.#emitEvent('message:updated', {
            index,
            updates: safeUpdates,
            message: this.chat[index],
            version: this.stateVersion,
        });
        this.#emitEvent('state:patch', { patch, version: this.stateVersion });

        return { success: true, index, version: this.stateVersion };
    }

    /**
     * Delete a message by index.
     * @param {number} index
     */
    deleteMessage(index) {
        this.touch();
        if (!Number.isInteger(index) || index < 0 || index >= this.chat.length) {
            return { success: false, error: 'Index out of bounds' };
        }

        const removed = this.chat.splice(index, 1)[0];
        this.stateVersion++;

        const patch = {
            op: 'delete',
            index,
            remainingCount: this.chat.length,
            removed,
            version: this.stateVersion,
        };
        this.#recordPatch(patch);

        this.#emitEvent('message:deleted', {
            index,
            remainingCount: this.chat.length,
            removed,
            version: this.stateVersion,
        });
        this.#emitEvent('state:patch', { patch, version: this.stateVersion });

        return { success: true, index, remainingCount: this.chat.length, version: this.stateVersion };
    }

    /**
     * Splice messages in the active chat.
     * @param {number} start
     * @param {number} deleteCount
     * @param {ChatMessage[]} [items=[]]
     */
    spliceChat(start, deleteCount, items = []) {
        this.touch();
        if (!Number.isInteger(start)) return { success: false, error: 'Invalid start parameter' };
        if (!Number.isInteger(deleteCount)) return { success: false, error: 'Invalid deleteCount parameter' };

        const len = this.chat.length;
        const actualStart = Math.max(0, Math.min(start, len));
        const actualDeleteCount = Math.max(0, Math.min(deleteCount, len - actualStart));

        const rawItems = Array.isArray(items) ? items : [];
        const safeItems = rawItems.slice(0, MAX_SPLICE_ITEMS).filter((m) => m && typeof m === 'object');

        const removed = this.chat.splice(actualStart, actualDeleteCount, ...safeItems);
        this.stateVersion++;

        const patch = {
            op: 'splice',
            start: actualStart,
            deleteCount: actualDeleteCount,
            items: safeItems,
            removed,
            remainingCount: this.chat.length,
            version: this.stateVersion,
        };
        this.#recordPatch(patch);

        this.#emitEvent('chat:spliced', {
            start: actualStart,
            deleteCount: actualDeleteCount,
            items: safeItems,
            removed,
            remainingCount: this.chat.length,
            version: this.stateVersion,
        });
        this.#emitEvent('state:patch', { patch, version: this.stateVersion });

        return { success: true, removed, count: this.chat.length, version: this.stateVersion };
    }

    /**
     * Incrementally update chat metadata with support for variable deletion semantics.
     * When a variable key's value is null or undefined, the key is deleted.
     * @param {Record<string, unknown>} updates
     */
    updateMetadata(updates) {
        this.touch();
        if (!updates || typeof updates !== 'object' || Array.isArray(updates)) {
            return { success: false, error: 'Invalid updates payload' };
        }

        if (updates.variables && typeof updates.variables === 'object') {
            this.chatMetadata.variables = this.chatMetadata.variables || {};
            for (const [k, v] of Object.entries(updates.variables)) {
                if (v === null || v === undefined) {
                    delete this.chatMetadata.variables[k];
                } else {
                    this.chatMetadata.variables[k] = v;
                }
            }
            const rest = { ...updates };
            delete rest.variables;
            Object.assign(this.chatMetadata, rest);
        } else {
            Object.assign(this.chatMetadata, updates);
        }

        this.stateVersion++;

        const patch = { op: 'setMetadata', updates, version: this.stateVersion };
        this.#recordPatch(patch);

        this.#emitEvent('metadata:updated', { updates, metadata: this.chatMetadata, version: this.stateVersion });
        this.#emitEvent('state:patch', { patch, version: this.stateVersion });

        return { success: true, version: this.stateVersion };
    }

    /**
     * Apply a generic state patch.
     * @param {object} patch
     * @param {string} patch.op
     */
    applyPatch(patch) {
        if (!patch || typeof patch !== 'object') {
            return { success: false, error: 'Invalid patch object' };
        }
        switch (patch.op) {
            case 'append':
                return this.appendMessage(patch.message);
            case 'update':
                return this.updateMessage(patch.index, patch.updates || patch.message);
            case 'delete':
                return this.deleteMessage(patch.index);
            case 'splice':
                return this.spliceChat(patch.start, patch.deleteCount, patch.items);
            case 'setMetadata':
                return this.updateMetadata(patch.updates);
            case 'snapshot':
                return this.syncFullState(patch.snapshot || patch);
            default:
                return { success: false, error: `Unsupported patch op: ${patch.op}` };
        }
    }

    /**
     * Get a full versioned snapshot of the session state.
     */
    getSnapshot() {
        this.touch();
        return {
            userId: this.userId,
            version: this.stateVersion,
            stateVersion: this.stateVersion,
            characterId: this.activeCharacterId,
            characterName: this.activeCharacterName,
            chatId: this.activeChatId,
            chat: [...this.chat],
            chatMetadata: {
                ...this.chatMetadata,
                variables: { ...(this.chatMetadata.variables || {}) },
            },
            generationState: this.generationState,
        };
    }

    /**
     * Alias for getSnapshot.
     */
    getStateSnapshot() {
        return this.getSnapshot();
    }

    /**
     * Get a lightweight summary snapshot of the session.
     */
    getSummary() {
        this.touch();
        return {
            userId: this.userId,
            characterId: this.activeCharacterId,
            characterName: this.activeCharacterName,
            chatId: this.activeChatId,
            messageCount: this.chat.length,
            stateVersion: this.stateVersion,
            generationState: this.generationState,
        };
    }
}

export const sessionEngine = new SessionEngine();
export default sessionEngine;
