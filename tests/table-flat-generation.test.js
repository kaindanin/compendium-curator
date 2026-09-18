import assert from "node:assert/strict";
import test from "node:test";
import { TableProfileGenerationService } from "../scripts/services/table-profile-generation-service.js";
import { TableGenerationTargetService as Target } from "../scripts/services/table-generation-target-service.js";
import { TableGenerationFolderService as Folders } from "../scripts/services/table-generation-folder-service.js";
import { TableProfileStorageService as Storage } from "../scripts/services/table-profile-storage-service.js";

globalThis.foundry = { utils: { deepClone: structuredClone } };
globalThis.game = { i18n: { localize: k => k, format: k => k } };
globalThis.CONST = { TABLE_RESULT_TYPES: { DOCUMENT: "document" } };

function setup(t) {
    const created = [];
    const state = { created, keep: null };
    globalThis.RollTable = { create: async data => {
        const table = { ...structuredClone(data), uuid: `RollTable.${created.length}`, async delete() {} };
        created.push(table);
        return table;
    } };
    t.mock.method(Target, "resolveTarget", async () => ({ key: "world", mode: "world" }));
    t.mock.method(Target, "withWritableTarget", async (_target, fn) => fn());
    t.mock.method(Target, "resolveManagedTable", async () => null);
    t.mock.method(Target, "getCreateContext", () => ({}));
    t.mock.method(Target, "removePreviousGeneratedTables", async (_profile, keep) => { state.keep = keep; });
    t.mock.method(Folders, "resolvePlacement", async () => null);
    t.mock.method(Folders, "applyPlacementToData", () => {});
    t.mock.method(Folders, "cleanupTarget", async () => {});
    t.mock.method(Storage, "getProfileFolderPath", () => []);
    t.mock.method(Storage, "setGenerationState", async (id, generation) => ({ id, generation }));
    return state;
}

const profile = { id: "test", type: "content", name: "Flat", contentLayout: { localMode: "flat" } };
const entries = [{ uuid: "Item.a", name: "A", weight: 1 }, { uuid: "Item.b", name: "B", weight: 3 }];
const source = { key: "all", name: "All", numbered: false, weight: 2, criterion: "none",
    groups: [{ key: "all", enabled: true, entries }] };

test("flat generation creates direct root items and preserves linked-table probability", async t => {
    const state = setup(t);
    const linked = { profile: { id: "child", name: "Child" }, table: { uuid: "RollTable.child" }, weight: 2 };
    const snapshot = structuredClone(linked);
    const generated = await TableProfileGenerationService.generateDirect(profile, [source], [linked]);
    assert.equal(state.created.length, 1, "no redundant All RollTable");
    assert.deepEqual(Object.keys(generated.nodes), ["root"]);
    assert.deepEqual(generated.root.results.map(r => r.documentUuid), ["Item.a", "Item.b", "RollTable.child"]);
    const weights = generated.root.results.map(r => r.weight);
    assert.equal(weights[1] / weights[0], 3);
    assert.equal(weights[0] + weights[1], weights[2]);
    assert.deepEqual(linked, snapshot, "linked table stays opaque");
    assert.deepEqual([...state.keep], [generated.root.uuid], "previous source:all is no longer retained");
});

test("flat generation promotes configured groups directly beneath the root", async t => {
    const state = setup(t);
    const generated = await TableProfileGenerationService.generateDirect(profile, [{ ...source, criterion: "type",
        groups: [{ key: "weapon", label: "Weapon", weight: 1, entries: [entries[0]] },
            { key: "loot", label: "Loot", weight: 3, entries: [entries[1]] }] }]);
    assert.equal(state.created.length, 3, "two group tables plus root, no All table");
    assert.equal(generated.nodes["source:all"], undefined);
    assert.equal(generated.root.results.length, 2);
    assert.equal(generated.root.results[1].weight / generated.root.results[0].weight, 3);
});
