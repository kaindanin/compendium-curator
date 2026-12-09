import assert from "node:assert/strict";
import test from "node:test";
import { StorageService } from "../scripts/services/storage-service.js";
import { TableProfileService } from "../scripts/services/table-profile-service.js";
import {
    explainCategoryContent,
    explainTableContent,
    hasSavedContentRestrictions,
    prepareContentExplanation
} from "../scripts/services/table-content-reasons-service.js";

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

test("table price rules affect only automatic entries; saved browser restrictions are not applied", async t => {
    setup(t, [["priced", 1], ["free", 0], ["manual", 0]], { a: ["priced", "free"] });
    const category = { id: "c", name: "Plants", groups: [{ name: "Forest", browser: { filters: { id: "a" } } }] };
    const profile = { id: "p", name: "Camp", type: "content", version: 2,
        contentLayout: { mode: "direct" }, filterGroupIds: ["c"], filterGroups: [category],
        directUuids: ["Item.manual"], itemRules: { excludeZeroPrice: true },
        restrictions: { browser: { filters: { name: "would exclude everything if applied" } }, matches: [] }
    };
    const trace = await explainTableContent({}, profile, { p: profile }, { c: category });
    assert.deepEqual(new Set(trace.included), new Set(["Item.priced", "Item.manual"]));
    assert.deepEqual(types(trace, "free"), ["group", "price"]);
    assert.deepEqual(types(trace, "manual"), ["manualInclude"]);
    assert.equal(trace.hasInactiveRestrictions, true);
    assert.equal(hasSavedContentRestrictions({ restrictions: { browser: { filters: {} }, matches: ["Item.stale"] } }), false);
    assert.equal(hasSavedContentRestrictions({ restrictions: { browser: { filters: { additional: { price: { max: 0 } } } } } }), true);
});

test("a parent exclusion never suppresses a linked inclusion, and reasons identify their own table", async t => {
    setup(t, [["shared", 1]]);
    const parent = { id: "parent", name: "Parent", version: 2, type: "content",
        directUuids: ["Item.shared"], manualExcludes: ["Item.shared"],
        children: [{ enabled: true, profileId: "child", weight: 1 }]
    };
    const child = { id: "child", name: "Child", version: 2, type: "content",
        directUuids: ["Item.shared"]
    };
    const profiles = { parent, child };
    const local = await explainTableContent({}, parent, profiles, {});
    assert.equal(local.included.size, 0);
    assert.deepEqual(types(local, "shared"), ["manualInclude", "manualExclude"]);
    const linked = await explainTableContent({}, child, profiles, {}, { linked: true });
    assert.deepEqual([...linked.included], ["Item.shared"]);
    assert.deepEqual([...linked.decisions.get("Item.shared").values()], [
        { kind: "manualInclude", scope: "Child", group: undefined }
    ]);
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
