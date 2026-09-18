import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { saveTableContent, categoryContentUuids, tableContentUuids } from "../scripts/services/table-content-workspace-service.js";
import { TableProfileStorageService } from "../scripts/services/table-profile-storage-service.js";
import { TableProfileService } from "../scripts/services/table-profile-service.js";
import { StorageService } from "../scripts/services/storage-service.js";

globalThis.foundry = {
    utils: { deepClone: structuredClone },
    applications: {
        api: {
            ApplicationV2: class {
                async _prepareContext() { return {}; }
                async _preClose() {}
                async close() { await this._preClose({}); }
            },
            HandlebarsApplicationMixin: cls => cls
        },
        handlebars: { renderTemplate: async (_path, data) => JSON.stringify(data) }
    }
};
globalThis.Hooks = { on: () => 1, off() {} };
globalThis.document = { addEventListener() {}, removeEventListener() {} };
globalThis.CONFIG = { Item: { typeLabels: { loot: "Loot" } } };
const { TableManagerContentApplication } = await import("../scripts/applications/table-manager-content-application.js");

function setup(t) {
    const state = { writes: 0, storage: {
        version: 10,
        profiles: {
            parent: { id: "parent", version: 2, type: "content", name: "Parent", revision: 4,
                filterGroupIds: ["first"], directUuids: ["Item.original"], manualExcludes: ["Item.old"],
                children: [{ profileId: "child", enabled: true, weight: 7 }],
                itemRules: { excludeZeroPrice: true }, generation: { rootUuid: "RollTable.keep" } },
            child: { id: "child", version: 2, type: "content", name: "Child", filterGroupIds: [], directUuids: [], children: [] },
            other: { id: "other", version: 2, type: "content", name: "Other", filterGroupIds: [], directUuids: [], children: [] }
        },
        filterGroups: { first: { id: "first", name: "First", matches: [] }, second: { id: "second", name: "Second", matches: [] } },
        folders: { keep: { name: "Untouched" } }
    } };
    globalThis.game = { i18n: { lang: "en", localize: key => key }, packs: [], settings: {
        get: () => ({ overrides: {} }),
        async set(module, key, storage) {
            assert.equal(module, "compendium-curator");
            assert.equal(key, "tableProfiles", "must not write global hidden state");
            state.writes++;
            state.storage = storage;
        }
    } };
    t.mock.method(TableProfileStorageService, "getStorage", () => structuredClone(state.storage));
    t.mock.method(TableProfileStorageService, "getProfiles", () => structuredClone(state.storage.profiles));
    t.mock.method(TableProfileStorageService, "getFilterGroups", () => structuredClone(state.storage.filterGroups));
    t.mock.method(StorageService, "getHiddenUuids", () => []);
    globalThis.fromUuidSync = uuid => ({ uuid, name: uuid, documentName: "Item", type: "loot", system: { price: { value: 1, denomination: "gp" } } });
    return state;
}

test("saves all four sections atomically and preserves source configuration and relation weights", async t => {
    const state = setup(t);
    const before = structuredClone(state.storage);
    await saveTableContent("parent", {
        categoryIds: ["second"], tableIds: ["child", "other"],
        inclusions: ["Item.new", "Item.new"], exclusions: ["Item.new", "Item.old"]
    });
    const parent = state.storage.profiles.parent;
    assert.equal(state.writes, 1);
    assert.deepEqual(parent.filterGroupIds, ["second"]);
    assert.deepEqual(parent.directUuids, ["Item.new"]);
    assert.deepEqual(parent.manualExcludes, ["Item.new", "Item.old"]);
    assert.deepEqual(parent.children, [
        { profileId: "child", enabled: true, weight: 7 },
        { profileId: "other", enabled: true, weight: 1 }
    ]);
    assert.equal(parent.revision, 5);
    assert.deepEqual(parent.itemRules, before.profiles.parent.itemRules);
    assert.deepEqual(parent.generation, before.profiles.parent.generation);
    assert.deepEqual(state.storage.profiles.child, before.profiles.child);
    assert.deepEqual(state.storage.profiles.other, before.profiles.other);
    assert.deepEqual(state.storage.filterGroups, before.filterGroups);
    assert.deepEqual(state.storage.folders, before.folders);
});

test("rejects deleted categories and cyclic table links before any write", async t => {
    const state = setup(t);
    const draft = { categoryIds: ["missing"], tableIds: ["child"], inclusions: [], exclusions: [] };
    await assert.rejects(saveTableContent("parent", draft), /TABLE_FILTER_GROUP_NOT_FOUND/);
    draft.categoryIds = ["first"];
    state.storage.profiles.child.children = [{ profileId: "parent", weight: 1, enabled: true }];
    await assert.rejects(saveTableContent("parent", draft), /INVALID_NESTED_TABLE_CHILD/);
    assert.equal(state.writes, 0);
});

test("unchanged save is a no-op and deselecting a table keeps its relation weight", async t => {
    const state = setup(t);
    const draft = { categoryIds: ["first"], tableIds: ["child"], inclusions: ["Item.original"], exclusions: ["Item.old"] };
    assert.equal(await saveTableContent("parent", draft), false);
    assert.equal(state.writes, 0);
    await saveTableContent("parent", { ...draft, tableIds: [] });
    assert.deepEqual(state.storage.profiles.parent.children, [{ profileId: "child", weight: 7, enabled: false }]);
});

test("drafts survive Browser rerenders, preserve invisible exclusions, and cancel without persisting", async t => {
    const state = setup(t);
    const manager = { browserApp: {} };
    const app = new TableManagerContentApplication(manager, "parent");
    await app._prepareContext({});
    app._selection.select("Item.new");
    app._categoryIds.add("second");
    app._tableIds.add("other");
    app._excluded.add("Item.new");
    app._browserCandidates = [{ uuid: "Item.another" }];
    const context = await app._prepareContext({});
    assert.equal(context.selectedCount, 2);
    assert.equal(context.selectedGroupCount, 2);
    assert.equal(context.selectedTableCount, 2);
    assert.equal(context.excludedCount, 2);
    assert.deepEqual(context.candidates.map(e => e.uuid), ["Item.another"]);
    assert.equal(state.writes, 0);
    await TableManagerContentApplication.DEFAULT_OPTIONS.actions.cancel.call(app);
    const reopened = new TableManagerContentApplication(manager, "parent");
    const restored = await reopened._prepareContext({});
    assert.equal(restored.selectedCount, 1);
    assert.equal(restored.excludedCount, 1);
    assert.equal(state.writes, 0);
    await reopened.close();
});

test("category preview uses its own persisted criteria and includes, never the draft parent rules", async t => {
    setup(t);
    const category = { id: "first", groups: [{ browser: { filters: { type: "loot" } } }], manualIncludes: ["Item.manual"] };
    t.mock.method(TableProfileService, "resolveLocalContentSources", async (_browser, profile) => {
        assert.deepEqual(profile.filterGroups, [category]);
        assert.deepEqual(profile.manualExcludes, []);
        return { candidates: [{ uuid: "Item.auto" }, { uuid: "Item.manual" }, { uuid: "Item.auto" }] };
    });
    assert.deepEqual(await categoryContentUuids({}, category), ["Item.auto", "Item.manual"]);
});

test("table preview traverses enabled links safely without inheriting parent exclusions", async t => {
    const state = setup(t);
    const calls = [];
    t.mock.method(TableProfileService, "resolveLocalContentSources", async (_browser, profile) => {
        calls.push({ id: profile.id, excluded: profile.manualExcludes });
        return { sources: [] };
    });
    // Defensive cycle guard; existing corrupt data must not recurse forever.
    state.storage.profiles.child.children = [{ profileId: "parent", enabled: true, weight: 1 }];
    await tableContentUuids({}, "parent", state.storage.profiles, state.storage.filterGroups);
    assert.deepEqual(calls.map(c => c.id), ["parent", "child"]);
    assert.deepEqual(calls[0].excluded, ["Item.old"]);
    assert.equal(calls[1].excluded, undefined);
});

test("table previews deduplicate local and linked objects and omit disabled links", async t => {
    const state = setup(t);
    state.storage.profiles.parent.children.push({ profileId: "other", enabled: false, weight: 1 });
    t.mock.method(TableProfileService, "resolveLocalContentSources", async (_browser, profile) => ({
        sources: [{ kind: "direct", candidates: [
            { uuid: "Item.shared" }, { uuid: `Item.${profile.id}` }
        ] }]
    }));
    assert.deepEqual(
        new Set(await tableContentUuids({}, "parent", state.storage.profiles, state.storage.filterGroups)),
        new Set(["Item.shared", "Item.parent", "Item.child"])
    );
});

test("workspace templates keep section order, shared lists, and non-editable source previews", () => {
    const root = new URL("../templates/", import.meta.url);
    const main = readFileSync(new URL("table-manager-content.hbs", root), "utf8");
    const keys = [...main.matchAll(/data-cc-content-key="(categories|tables|inclusions|exclusions)"/g)].map(m => m[1]);
    assert.deepEqual(keys, ["categories", "tables", "inclusions", "exclusions"]);
    const preview = readFileSync(new URL("table-content-preview.hbs", root), "utf8");
    assert.match(preview, /data-cc-preview-only/);
    assert.doesNotMatch(preview, /<input|<button|<select|draggable="true"/);
    const manager = readFileSync(new URL("table-manager.hbs", root), "utf8");
    assert.doesNotMatch(manager, /data-action="profileInclusions"|data-action="manualExclusions"/);
    assert.match(manager, /data-action="manageCategoryContent"/, "categories use their own Content workspace");
    assert.match(manager, /#each finalObjects/);
    assert.doesNotMatch(manager, /data-filter-group-section="groups"|data-filter-group-section="inclusions"/);
    assert.doesNotMatch(manager, /data-action="filterGroupInclusions"|data-action="createCategoryFilterGroup"|data-action="editCategoryFilterGroup"/, "category controls only edit through Content");
    const categoryWorkspace = readFileSync(new URL("table-category-content.hbs", root), "utf8");
    const categoryKeys = [...categoryWorkspace.matchAll(/data-cc-category-content-key="(groups|inclusions)"/g)].map(m => m[1]);
    assert.deepEqual(categoryKeys, ["groups", "inclusions"]);
    assert.match(categoryWorkspace, /data-action="createGroup"/);
    assert.match(categoryWorkspace, /data-action="editGroup"/);
    assert.match(categoryWorkspace, /data-action="duplicateGroup"/);
    assert.match(categoryWorkspace, /data-action="deleteGroup"/);
    assert.match(categoryWorkspace, /\{\{\{inclusionsHtml\}\}\}/);
    const categoryApplication = readFileSync(new URL("../scripts/applications/table-category-content-application.js", import.meta.url), "utf8");
    assert.match(categoryApplication, /selectAll: this\.\#onSelectAll/);
    assert.match(categoryApplication, /clearAll: this\.\#onClearAll/);
    assert.match(categoryApplication, /control\.addEventListener\("click", event => event\.preventDefault\(\)\)/, "summary actions must bubble to ApplicationV2");
    assert.doesNotMatch(categoryApplication, /control\.addEventListener\("click", event =>\s*event\.stopPropagation\(\)/, "summary actions cannot be stopped before ApplicationV2 dispatch");
    const linked = readFileSync(new URL("../scripts/services/table-manager-linked-table-expanded-preview-service.js", import.meta.url), "utf8");
    assert.match(linked, /"\[data-cc-manage-content\]"/, "cloned linked-table previews must remove the new pencil");
});

test("table inclusion candidates omit selected categories but keep the manual draft", async t => {
    const state = setup(t);
    globalThis.fromUuid = async uuid => fromUuidSync(uuid);
    state.storage.filterGroups.first.matches = ["Item.provided"];
    const app = new TableManagerContentApplication({ browserApp: {} }, "parent");
    app._browserCandidates = ["Item.provided", "Item.original", "Item.new"].map(uuid => ({ uuid }));
    let context = await app._prepareContext({});
    assert.deepEqual(context.candidates.map(e => e.uuid), ["Item.new"]);
    assert.deepEqual(app._selection.values(), ["Item.original"]);
    app._categoryIds.clear();
    context = await app._prepareContext({});
    assert.deepEqual(context.candidates.map(e => e.uuid), ["Item.new", "Item.provided"]);
    assert.equal(state.writes, 0);
    await app.close();
});

test("empty Browser results are distinct from results already included", async t => {
    setup(t);
    const app = new TableManagerContentApplication({ browserApp: {} }, "parent");
    app._browserSnapshotReady = true;
    app._browserLoading = false;
    app._browserCandidates = [{ uuid: "Item.original" }];
    let context = await app._prepareContext({});
    assert.equal(context.allBrowserMatchesIncluded, true);
    app._browserCandidates = [];
    context = await app._prepareContext({});
    assert.equal(context.hasBrowserMatches, false);
    assert.equal(context.allBrowserMatchesIncluded, false);
    assert.equal(context.candidateCount, 0);
    assert.equal(context.selectedCount, 1, "zero matches do not discard the draft");
    await app.close();
});

test("displayed filter types omit native pseudo-types without changing saved criteria", t => {
    setup(t);
    game.i18n.has = () => false;
    CONFIG.DND5E = { sourceBooks: {} };
    const filters = { documentClass: "Item", types: new Set(["physical", "loot"]) };
    const before = structuredClone(filters);
    const groups = TableProfileService.getFilterDisplayGroups({}, filters);
    assert.equal(groups.find(group => group.key === "types").value, "Loot");
    assert.deepEqual(filters, before);
    assert.equal(TableProfileService.getFilterDisplayGroups({}, { types: ["physical"] }).some(group => group.key === "types"), false);
});

test("category inclusion candidates omit filter matches and manual exclusions while retaining the draft", async t => {
    const state = setup(t);
    globalThis.fromUuid = async uuid => fromUuidSync(uuid);
    const category = state.storage.filterGroups.first;
    category.matches = ["Item.provided"];
    category.manualIncludes = ["Item.original", "Item.excluded"];
    category.manualExcludes = ["Item.excluded"];
    t.mock.method(TableProfileStorageService, "getFilterGroup", () => category);
    const { TableProfileDirectObjectsApplication } = await import("../scripts/applications/table-profile-direct-objects-application.js");
    const app = new TableProfileDirectObjectsApplication({}, {}, "first", { targetType: "category" });
    app.render = () => {};
    app._browserCandidates = ["Item.provided", "Item.original", "Item.excluded", "Item.new"].map(uuid => ({ uuid }));
    const context = await app._prepareContext({});
    assert.deepEqual(context.candidates.map(e => e.uuid), ["Item.new"]);
    TableProfileDirectObjectsApplication.DEFAULT_OPTIONS.actions.selectAll.call(app, { preventDefault() {} });
    assert.deepEqual(app._selection.values(), ["Item.excluded", "Item.new", "Item.original"]);
    await app.close();
});
