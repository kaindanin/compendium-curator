import assert from "node:assert/strict";
import test from "node:test";
import { StorageService } from "../scripts/services/storage-service.js";
import { TableProfileService } from "../scripts/services/table-profile-service.js";
import { TableProfileStorageService } from "../scripts/services/table-profile-storage-service.js";
import { TableProfileGenerationService } from "../scripts/services/table-profile-generation-service.js";
import { generateStoredProfileTablesRecursively } from "../scripts/services/table-profile-recursive-generation-service.js";
import {
    explainCategoryContent,
    explainTableContent,
    prepareContentExplanation
} from "../scripts/services/table-content-reasons-service.js";
import {
    getSavedTableRestrictionFilters,
    hasUnappliedTableRestrictions
} from "../scripts/services/table-restriction-service.js";

function setup(t, names, browserResults = {}) {
    const docs = Object.fromEntries(names.map(([name, value]) => {
        const uuid = `Item.${name}`;
        return [uuid, { uuid, name, documentName: "Item", type: "loot",
            system: { price: { value, denomination: "gp" } } }];
    }));
    globalThis.foundry = { utils: { deepClone: structuredClone } };
    globalThis.game = {
        i18n: { lang: "en", localize: key => key, format(key, args) {
            return `${key} ${Object.values(args).join(" ")}`;
        } },
        packs: new Map(),
        settings: { get: () => ({}), set: () => assert.fail("explanation must never write") }
    };
    globalThis.CONFIG = { Item: { typeLabels: { loot: "Loot" } } };
    globalThis.fromUuid = async uuid => docs[uuid] ?? null;
    globalThis.fromUuidSync = uuid => docs[uuid] ?? null;
    t.mock.method(StorageService, "getHiddenUuids", () => []);
    t.mock.method(TableProfileService, "getBrowserCandidates", async (_browser, filters) =>
        (browserResults[filters.id] ?? []).map(name => docs[`Item.${name}`]));
}

function types(result, name) {
    return [...(result.decisions.get(`Item.${name}`)?.values() ?? [])].map(decision => decision.kind);
}

test("category preview describes each live match, overlapping manual inclusions, and explicit exclusions", async t => {
    setup(t, [["rose", 1], ["ash", 0], ["fog", 0], ["stale", 1]],
        { a: ["rose", "ash", "fog"], b: ["rose"] });
    const category = { id: "c", name: "Plants", itemRules: { excludeZeroPrice: true },
        groups: [{ name: "Forest", browser: { filters: { id: "a" } } },
            { name: "Roadside", browser: { filters: { id: "b" } } }],
        manualIncludes: ["Item.rose", "Item.fog"], manualExcludes: ["Item.fog", "Item.stale"]
    };
    const original = structuredClone(category);
    const explanation = await explainCategoryContent({}, category);
    assert.deepEqual([...explanation.included], ["Item.rose"]);
    assert.deepEqual(types(explanation, "rose"), ["group", "group", "manualInclude"]);
    assert.deepEqual(types(explanation, "ash"), ["group", "price"]);
    assert.deepEqual(types(explanation, "fog"), ["group", "manualInclude", "manualExclude"]);
    assert.deepEqual(types(explanation, "stale"), ["manualExclude"]);
    assert.deepEqual(category, original);
    const view = prepareContentExplanation(explanation);
    assert.equal(view.included.total, 1);
    assert.equal(view.excluded.total, 3);
    assert.deepEqual(
        (await TableProfileService.resolveLocalContentSources({}, { filterGroups: [category] }))
            .candidates.map(entry => entry.uuid),
        [...explanation.included]
    );
});

test("live saved restrictions intersect local categories and manual inclusions, ignoring stale snapshots", async t => {
    setup(t, [["priced", 1], ["free", 0], ["manual", 0], ["other", 2], ["wrong", 5]],
        { a: ["priced", "free", "other"], r: ["priced", "free", "manual"] });
    const category = { id: "c", name: "Plants", groups: [{ name: "Forest", browser: { filters: { id: "a" } } }] };
    const profile = { id: "p", name: "Camp", type: "content", version: 2,
        contentLayout: { mode: "direct" }, filterGroupIds: ["c"], filterGroups: [category],
        directUuids: ["Item.manual", "Item.wrong"], itemRules: { excludeZeroPrice: true },
        restrictions: { browser: { filters: { id: "r", name: "live" } }, matches: ["Item.other", "Item.wrong"] }
    };
    const trace = await explainTableContent({}, profile, { p: profile }, { c: category });
    assert.deepEqual(new Set(trace.included), new Set(["Item.priced", "Item.manual"]));
    assert.deepEqual(types(trace, "free"), ["group", "price"]);
    assert.deepEqual(types(trace, "manual"), ["manualInclude"]);
    assert.deepEqual(types(trace, "other"), ["group", "restriction"]);
    assert.deepEqual(types(trace, "wrong"), ["manualInclude", "restriction"]);
    assert.equal(prepareContentExplanation(trace).excluded.total, 3);
});

test("a parent exclusion never suppresses a linked inclusion, and reasons identify their own table", async t => {
    setup(t, [["shared", 1], ["notLocal", 2]], { r: [] });
    const parent = { id: "parent", name: "Parent", version: 2, type: "content",
        directUuids: ["Item.shared", "Item.notLocal"], manualExcludes: ["Item.shared"],
        restrictions: { browser: { filters: { id: "r", name: "no local matches" } } },
        children: [{ enabled: true, profileId: "child", weight: 1 }]
    };
    const child = { id: "child", name: "Child", version: 2, type: "content",
        directUuids: ["Item.shared", "Item.notLocal"]
    };
    const profiles = { parent, child };
    const local = await explainTableContent({}, parent, profiles, {});
    assert.equal(local.included.size, 0);
    assert.deepEqual(types(local, "shared"), ["manualInclude", "manualExclude"]);
    assert.deepEqual(types(local, "notLocal"), ["manualInclude", "restriction"]);
    const linked = await explainTableContent({}, child, profiles, {}, { linked: true });
    assert.deepEqual(new Set(linked.included), new Set(["Item.shared", "Item.notLocal"]));
    assert.deepEqual([...linked.decisions.get("Item.shared").values()], [
        { kind: "manualInclude", scope: "Child", group: undefined }
    ]);
});

test("missing and legacy empty criteria are neutral; an explicit empty type set is active", async t => {
    setup(t, [["manual", 1]]);
    const profile = { id: "p", name: "Camp", type: "content", directUuids: ["Item.manual"] };
    for (const restrictions of [
        { matches: ["Item.other"] },
        { browser: { filters: {} }, matches: ["Item.other"] },
        { browser: { filters: { additional: { magical: 0, states: { warning: 0 } } } } }
    ]) {
        const result = await TableProfileService.resolveLocalContentSources({}, { ...profile, restrictions });
        assert.deepEqual(result.candidates.map(item => item.uuid), ["Item.manual"]);
        assert.equal(result.hasRestrictions, false);
    }

    const explicit = { browser: { filters: { types: [] } } };
    const result = await TableProfileService.resolveLocalContentSources({}, { ...profile, globalFilters: explicit });
    assert.equal(result.hasRestrictions, true);
    assert.equal(result.restrictionMatchCount, 0);
    assert.equal(result.restrictionExcludedCount, 1);
    assert.deepEqual(result.candidates, []);
    assert.deepEqual(getSavedTableRestrictionFilters({ globalFilters: explicit }), { types: [] });
    assert.deepEqual(getSavedTableRestrictionFilters({
        restrictions: { browser: { filters: { additional: { price: { max: 0 } } } } }
    }), { additional: { price: { max: 0 } } });
});

test("one live query per distinct restriction is reused only in the same generation", async t => {
    setup(t, [["manual", 1]], { r: ["manual"] });
    const profile = { type: "content", directUuids: ["Item.manual"],
        restrictions: { browser: { filters: { id: "r", name: "live" } } } };
    const cache = new Map();
    await TableProfileService.resolveLocalContentSources({}, { ...profile, id: "one" }, { restrictionCache: cache });
    await TableProfileService.resolveLocalContentSources({}, { ...profile, id: "two" }, { restrictionCache: cache });
    assert.equal(TableProfileService.getBrowserCandidates.mock.callCount(), 1);
    await TableProfileService.resolveLocalContentSources({}, profile, { restrictionCache: new Map() });
    assert.equal(TableProfileService.getBrowserCandidates.mock.callCount(), 2);
    assert.equal(hasUnappliedTableRestrictions(profile), true);
    assert.equal(hasUnappliedTableRestrictions({ ...profile, generation: { restrictionPolicy: 1 } }), false);
});

test("generation receives only the permitted local objects and leaves linked table contents scoped", async t => {
    setup(t, [["pot", 1], ["bow", 2]], { r: ["pot"] });
    const parent = {
        id: "parent", name: "Parent", version: 2, type: "content",
        contentLayout: { mode: "direct" },
        directUuids: ["Item.pot", "Item.bow"],
        restrictions: { browser: { filters: { id: "r", name: "pot" } } },
        children: [{ enabled: true, profileId: "child", weight: 1 }]
    };
    const child = {
        id: "child", name: "Child", version: 2, type: "content",
        contentLayout: { mode: "direct" }, directUuids: ["Item.bow"]
    };
    const profiles = { parent, child };
    t.mock.method(TableProfileStorageService, "getProfiles", () => structuredClone(profiles));
    t.mock.method(TableProfileStorageService, "getFilterGroups", () => ({}));
    const seen = [];
    const save = t.mock.method(TableProfileGenerationService, "generateDirect", async (profile, sources, children, options) => {
        const uuids = sources.flatMap(source => source.groups
            .flatMap(group => group.entries.map(entry => entry.uuid)));
        seen.push([profile.id, uuids, children.map(child => child.table.uuid), options.restrictionsApplied]);
        return { profile, root: { uuid: `RollTable.${profile.id}` } };
    });
    await generateStoredProfileTablesRecursively({ browserApp: {} }, "parent", () => {
        assert.fail("should use the direct generation route");
    });
    assert.deepEqual(seen, [
        ["child", ["Item.bow"], [], false],
        ["parent", ["Item.pot"], ["RollTable.child"], true]
    ]);
    assert.equal(TableProfileService.getBrowserCandidates.mock.callCount(), 1);
    assert.deepEqual(profiles.child.directUuids, ["Item.bow"]);

    TableProfileService.getBrowserCandidates.mock.mockImplementation(async () => {
        throw new Error("failed to read Browser index");
    });
    await assert.rejects(generateStoredProfileTablesRecursively({ browserApp: {} }, "parent"),
        /failed to read Browser index/);
    assert.equal(save.mock.callCount(), 2, "query failure performs no new child or parent writes");
});

test("the list reports the complete count but renders at most 150 rows per section", () => {
    const included = new Set(Array.from({ length: 166 }, (_, index) => `Item.${index}`));
    const previous = globalThis.fromUuidSync;
    globalThis.fromUuidSync = uuid => ({ uuid, name: uuid, documentName: "Item", type: "loot" });
    try {
        const view = prepareContentExplanation({ included, decisions: new Map() });
        assert.equal(view.included.total, 166);
        assert.equal(view.included.entries.length, 150);
        assert.equal(view.included.truncated, true);
        assert.equal(view.hasExclusions, false);
    }
    finally {
        globalThis.fromUuidSync = previous;
    }
});
