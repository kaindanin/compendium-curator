import assert from "node:assert/strict";
import test from "node:test";
import { StorageService } from "../scripts/services/storage-service.js";

test("exclusions persist only in the active profile and can be reverted", async t => {
    let storage = { activeProfile: "one", publicProfile: "two", profiles: {
        one: { name: "One", hiddenUuids: ["hidden"] }, two: { name: "Two", hiddenUuids: [] }
    } };
    const originalGame = globalThis.game;
    const originalFoundry = globalThis.foundry;
    let ids = 0;
    globalThis.game = { settings: {
        get: () => storage, set: async (_module, _setting, value) => { storage = structuredClone(value); }
    } };
    globalThis.foundry = { utils: { randomID: () => "test" + ++ids } };
    t.after(() => { globalThis.game = originalGame; globalThis.foundry = originalFoundry; });

    assert.equal(await StorageService.addDuplicateExclusions("two", [["a", "b"]]), false);
    assert.equal(await StorageService.addDuplicateExclusions("one", [["b", "a"]]), true);
    assert.equal(await StorageService.addDuplicateExclusions("one", [["a", "b"]]), false);
    assert.deepEqual(StorageService.getDuplicateExclusions("one"), [["a", "b"]]);
    assert.deepEqual(StorageService.getDuplicateExclusions("two"), []);
    assert.deepEqual(storage.profiles.one.hiddenUuids, ["hidden"]);
    assert.deepEqual(storage.profiles.two.hiddenUuids, []);

    const exported = StorageService.getProfileExportData("one");
    assert.deepEqual(exported.profile.duplicateExclusions, [["a", "b"]]);
    assert.equal(await StorageService.duplicateProfile("one", "Copy"), true);
    assert.deepEqual(StorageService.getDuplicateExclusions(), [["a", "b"]]);
    assert.equal(await StorageService.importProfile(exported, "Import"), true);
    const imported = StorageService.getActiveProfileId();
    assert.deepEqual(StorageService.getDuplicateExclusions(), [["a", "b"]]);
    assert.equal(await StorageService.removeDuplicateExclusion("one", ["b", "a"]), false);
    assert.equal(await StorageService.removeDuplicateExclusion(imported, ["b", "a"]), true);
    assert.deepEqual(StorageService.getDuplicateExclusions(), []);
    assert.deepEqual(StorageService.getDuplicateExclusions("one"), [["a", "b"]]);
    assert.deepEqual(storage.profiles[imported].hiddenUuids, ["hidden"]);
    assert.equal(storage.publicProfile, "two");
});
