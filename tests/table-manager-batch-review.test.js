import { test } from "node:test";
import assert from "node:assert/strict";
import {
    getFilteredTableElements,
    planTableBatch
} from "../scripts/services/table-manager-batch-review-service.js";
import {
    TableGenerationTargetService
} from "../scripts/services/table-generation-target-service.js";
import {
    TableGenerationFolderService
} from "../scripts/services/table-generation-folder-service.js";
import {
    TableProfileStorageService
} from "../scripts/services/table-profile-storage-service.js";

test("the filter scope includes matching tables in collapsed folders", () => {
    const collapsed = { hidden: false, parentElement: { open: false } };
    const expanded = { hidden: false, parentElement: { open: true } };
    const notMatching = { hidden: true, parentElement: { open: true } };
    assert.deepEqual(getFilteredTableElements({
        querySelectorAll: () => [collapsed, notMatching, expanded]
    }), [collapsed, expanded]);
});

function plan(ids, profiles, options = {}) {
    return planTableBatch(ids, {
        profiles,
        childrenFor: profile => profile.children ?? [],
        isPending: async profile => profile.pending !== false,
        inspect: async profile => profile.empty
            ? { reason: "TableProfileNoObjects" }
            : {
                action: profile.exists ? "update" : "create",
                destination: profile.destination ?? "world"
            },
        ...options
    });
}

test("plan lists new, updated, empty and linked tables with distinct destinations", async () => {
    const profiles = {
        village: { name: "Village", children: ["treasure"], exists: true },
        treasure: { name: "Treasure", destination: "compendium" },
        empty: { name: "Empty", empty: true }
    };
    const old = structuredClone(profiles);
    const review = await plan(["village", "empty", "deleted", "village"], profiles);
    assert.deepEqual(review.roots, ["village"]);
    assert.deepEqual(review.rows.map(({ id, action, destination, linked, reason }) =>
        [id, action, destination, linked, reason]), [
        ["treasure", "create", "compendium", true, undefined],
        ["village", "update", "world", false, undefined],
        ["empty", "skip", undefined, false, "TableProfileNoObjects"],
        ["deleted", "skip", undefined, false, "BatchTableReviewMissing"]
    ]);
    assert.deepEqual(profiles, old);
});

test("an invalid linked table prevents all side effects of its parent", async () => {
    const profiles = {
        village: { name: "Village", children: ["treasure", "empty"] },
        treasure: { name: "Treasure" },
        empty: { name: "Empty", empty: true }
    };
    const review = await plan(["village"], profiles);
    assert.deepEqual(review.roots, []);
    assert.deepEqual(review.rows.map(r => [r.id, r.action, r.reason]), [
        ["village", "skip", "BatchTableReviewDependency"]
    ]);
});

test("a folder review skips up-to-date roots but discloses a write if another root links one", async () => {
    const profiles = {
        encounters: { name: "Encounters", pending: false, exists: true },
        treasure: { name: "Treasure", children: ["encounters"] },
        unrelated: { name: "Unrelated", pending: false }
    };
    const review = await plan(["encounters", "treasure", "unrelated"], profiles, {
        onlyPending: true
    });
    assert.deepEqual(review.roots, ["treasure"]);
    assert.deepEqual(review.rows.map(r => [r.id, r.action, r.linked]), [
        ["encounters", "update", true],
        ["treasure", "create", false],
        ["unrelated", "skip", false]
    ]);
});

test("cycles are reported in the review and never scheduled for generation", async () => {
    const profiles = {
        first: { name: "First", children: ["second"] },
        second: { name: "Second", children: ["first"] }
    };
    const review = await plan(["first", "second"], profiles);
    assert.deepEqual(review.roots, []);
    assert(review.rows.every(row => row.reason === "BatchTableReviewDependency"));
});

test("reviewing a missing automatic compendium does not create it", async () => {
    const target = TableGenerationTargetService;
    const methods = {};
    for (const key of ["resolveExistingTarget", "getDefaultTarget", "findDefaultPack",
        "ensureDefaultPack"]) methods[key] = target[key];
    target.resolveExistingTarget = async () => null;
    target.getDefaultTarget = () => ({ mode: "compendium", packId: null });
    target.findDefaultPack = () => null;
    target.ensureDefaultPack = async () => { throw new Error("unexpected write"); };
    try {
        assert.deepEqual(await target.previewTarget({ id: "new" }),
            { mode: "compendium", key: "pack:new-default" });
    }
    finally {
        Object.assign(target, methods);
    }
});

test("the destination lists the real folder of an existing manually moved table", () => {
    const folders = [
        { id: "parent", name: "Published tables", type: "RollTable" },
        { id: "child", name: "Encounters", type: "RollTable", _source: { folder: "parent" } }
    ];
    const table = { _source: { folder: "child" } };
    const target = { mode: "compendium", pack: { folders } };
    assert.deepEqual(TableGenerationFolderService.previewRootFolderPath(
        { id: "profile" }, table, target
    ), ["Published tables", "Encounters"]);
});

test("a new table displays its configured manager folder path without provisioning it", () => {
    const storage = TableProfileStorageService;
    const original = storage.getProfileFolderPath;
    storage.getProfileFolderPath = id => {
        assert.equal(id, "profile");
        return [{ name: "Arcana" }, { name: "Componentes" }];
    };
    try {
        assert.deepEqual(TableGenerationFolderService.previewRootFolderPath(
            { id: "profile" }, null, { mode: "world" }
        ), ["Arcana", "Componentes"]);
    }
    finally {
        storage.getProfileFolderPath = original;
    }
});
