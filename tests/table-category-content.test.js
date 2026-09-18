import assert from "node:assert/strict";
import test from "node:test";
import { getCategoryAllUuids, getCategoryAutomaticMatchUuids, getCategoryManualIncludeUuids } from "../scripts/services/table-category-content-service.js";

test("category cached content excludes matches and manual inclusions without mutating their sources", () => {
    const category = {
        groups: [{ matches: ["a", "b", "a"], manualIncludes: ["c"] }, { matches: ["b", "d"] }],
        manualIncludes: ["e", "b"], manualExcludes: ["b", "c"]
    };
    const before = structuredClone(category);
    assert.deepEqual(getCategoryAutomaticMatchUuids(category), ["a", "d"]);
    assert.deepEqual(getCategoryManualIncludeUuids(category), ["e"]);
    assert.deepEqual(getCategoryAllUuids(category), ["a", "d", "e"]);
    assert.deepEqual(category, before);
    assert.deepEqual(getCategoryManualIncludeUuids(category, { applyManualExcludes: false }), ["e", "b", "c"]);
    category.manualExcludes = [];
    assert.deepEqual(new Set(getCategoryAllUuids(category)), new Set(["a", "b", "c", "d", "e"]));
});
