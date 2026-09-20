import {
    MODULE_ID,
    OBJECT_OVERRIDES_SETTING
} from "../settings.js";
import { ObjectOverridePatchEngine } from "./object-override-patch-engine.js";


const STORAGE_VERSION = 1;
const OPERATION_TYPES = new Set([
    "set",
    "remove",
    "replace"
]);
const RESERVED_KEYS = new Set([
    "__proto__",
    "prototype",
    "constructor"
]);


function clone(value) {
    return value === undefined
        ? undefined
        : structuredClone(value);
}


function isPlainObject(value) {
    if (!value || typeof value !== "object")
        return false;

    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}


function normalizeBaseline(value) {
    if (
        !isPlainObject(value) ||
        typeof value.exists !== "boolean"
    ) {
        return undefined;
    }

    const baseline = { exists: value.exists };

    if (value.exists && Object.hasOwn(value, "value"))
        baseline.value = clone(value.value);

    return baseline;
}


function normalizeOperation(value) {
    if (
        !isPlainObject(value) ||
        !OPERATION_TYPES.has(value.op) ||
        typeof value.path !== "string" ||
        !value.path.startsWith("/")
    ) {
        return null;
    }

    const operation = {
        op: value.op,
        path: value.path
    };

    if (value.op !== "remove") {
        if (!Object.hasOwn(value, "value"))
            return null;

        operation.value = clone(value.value);
    }

    const baseline = normalizeBaseline(value.baseline);

    if (baseline)
        operation.baseline = baseline;

    return operation;
}


function normalizePatch(value) {
    if (!Array.isArray(value))
        return [];

    return value
        .map(normalizeOperation)
        .filter(Boolean);
}


function normalizeRecord(sourceUuid, sourceRecord) {
    if (
        typeof sourceUuid !== "string" ||
        !sourceUuid.startsWith("Compendium.") ||
        RESERVED_KEYS.has(sourceUuid) ||
        !isPlainObject(sourceRecord)
    ) return null;

    const patch = normalizePatch(sourceRecord.patch);
    if (!patch.length) return null;

    return {
        version: 1,
        documentName: String(sourceRecord.documentName ?? "Item").trim() || "Item",
        documentType: String(sourceRecord.documentType ?? "").trim() || null,
        patch,
        updatedAt: Math.max(0, Number(sourceRecord.updatedAt) || 0)
    };
}


export class ObjectOverrideStorageService {
    static normalizeStorage(value) {
        const storage = {
            version: STORAGE_VERSION,
            overrides: {}
        };

        if (!isPlainObject(value?.overrides))
            return storage;

        for (
            const [sourceUuid, sourceRecord]
            of Object.entries(value.overrides)
        ) {
            const record = normalizeRecord(sourceUuid, sourceRecord);
            if (record) storage.overrides[sourceUuid] = record;
        }

        return storage;
    }


    static getStorage() {
        return this.normalizeStorage(
            game.settings.get(
                MODULE_ID,
                OBJECT_OVERRIDES_SETTING
            )
        );
    }


    static get(sourceUuid) {
        const overrides = game.settings.get(
            MODULE_ID, OBJECT_OVERRIDES_SETTING
        )?.overrides;
        if (!isPlainObject(overrides) || !Object.hasOwn(overrides, sourceUuid))
            return null;
        // A row lookup validates only its own record; the manager still
        // normalizes the complete setting for writes and bulk operations.
        return normalizeRecord(sourceUuid, overrides[sourceUuid]);
    }


    static getPatch(sourceUuid) {
        return this.get(sourceUuid)?.patch ?? [];
    }


    static async initialize() {
        const current = game.settings.get(
            MODULE_ID,
            OBJECT_OVERRIDES_SETTING
        );
        const normalized = this.normalizeStorage(current);

        if (
            JSON.stringify(current) ===
            JSON.stringify(normalized)
        ) {
            return false;
        }

        await game.settings.set(
            MODULE_ID,
            OBJECT_OVERRIDES_SETTING,
            normalized
        );
        return true;
    }


    static async save(
        sourceUuid,
        patch,
        {
            documentName = "Item",
            documentType = null
        } = {}
    ) {
        const uuid = String(sourceUuid ?? "").trim();
        const normalizedPatch = normalizePatch(patch);

        if (!uuid.startsWith("Compendium."))
            throw new Error("INVALID_OBJECT_OVERRIDE_UUID");

        if (!normalizedPatch.length) {
            await this.remove(uuid);
            return null;
        }

        const storage = this.getStorage();

        storage.overrides[uuid] = {
            version: 1,
            documentName: String(documentName).trim() || "Item",
            documentType:
                String(documentType ?? "").trim() || null,
            patch: normalizedPatch,
            updatedAt: Date.now()
        };

        await game.settings.set(
            MODULE_ID,
            OBJECT_OVERRIDES_SETTING,
            storage
        );

        return clone(storage.overrides[uuid]);
    }


    static async remove(sourceUuid) {
        const uuid = String(sourceUuid ?? "").trim();
        const storage = this.getStorage();

        if (!Object.hasOwn(storage.overrides, uuid))
            return false;

        delete storage.overrides[uuid];

        await game.settings.set(
            MODULE_ID,
            OBJECT_OVERRIDES_SETTING,
            storage
        );
        return true;
    }


    /** One settings write for a confirmed selection; preserve edits made during confirmation. */
    static async removeMany(sourceUuids, { expectedRecords } = {}) {
        const storage = this.getStorage();
        const removed = [];
        for (const uuid of new Set(sourceUuids)) {
            if (!Object.hasOwn(storage.overrides, uuid))
                continue;
            if (expectedRecords && !ObjectOverridePatchEngine.equals(
                storage.overrides[uuid], expectedRecords[uuid]
            ))
                continue;
            delete storage.overrides[uuid];
            removed.push(uuid);
        }
        if (removed.length) {
            await game.settings.set(MODULE_ID, OBJECT_OVERRIDES_SETTING, storage);
        }
        return removed;
    }
}


export {
    normalizeOperation,
    normalizePatch
};
