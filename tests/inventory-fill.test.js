import test from "node:test";
import assert from "node:assert/strict";
import { InventoryFillService, validateInventoryFormula, normalizeInventoryProfile,
    combineInventoryResults, canFillInventory, inventoryPackLabel, normalizeInventorySearch, inventorySearchTerms,
    inventoryFolderPath, requireInventoryTable } from "../scripts/services/inventory-fill-service.js";

test("inventory formulas accept bounded quantities and dice but reject unsafe expressions", () => {
    for (const formula of ["1", "100", "2d6", "2d6+3", "2d6-1"]) assert.equal(validateInventoryFormula(formula), formula);
    for (const formula of ["0", "101", "1d1000", "99d100", "1d6-1", "@actor.level", "1d6!", "1d6;delete", "-1", "NaN"])
        assert.throws(() => validateInventoryFormula(formula));
});

test("source selector lists world and visible compendium tables using indexes only", async () => {
    const indexed = [];
    const pack = (collection, visible, documentName = "RollTable") => ({
        collection, visible, documentName, metadata: { label: collection },
        async getIndex() { indexed.push(collection); return [{ _id: "b", name: "Zulu" }, { _id: "a", name: "Alpha" }]; }
    });
    globalThis.game = {
        user: {}, i18n: { lang: "en", localize: () => "World tables" },
        tables: [
            { uuid: "RollTable.world", name: "World", testUserPermission: () => true },
            { uuid: "RollTable.private", name: "Private", testUserPermission: () => false }
        ],
        packs: [pack("world.tables", true), pack("world.hidden", false), pack("world.items", true, "Item")]
    };
    const { groups, unavailable } = await InventoryFillService.tableChoices();
    assert.deepEqual(indexed, ["world.tables"]);
    assert.equal(groups[0].tables.length, 1);
    assert.equal(groups[0].id, "world");
    assert.equal(groups[1].id, "world.tables");
    assert.equal(groups[1].tables[0].uuid, "Compendium.world.tables.RollTable.a");
    assert.equal(groups[1].tables[0].name, "Alpha");
    assert.equal(unavailable, "");
    game.packs = [{ ...pack("world.broken", true), async getIndex() { throw new Error("Unavailable"); } }];
    const degraded = await InventoryFillService.tableChoices();
    assert.equal(degraded.groups.length, 1);
    assert.equal(degraded.unavailable, "world.broken — world");
});

test("table choices distinguish equal names by folder and remain index-only", async () => {
    const parent = { id: "parent", name: "Tiendas" };
    const leaf = { id: "leaf", name: "Armería", folder: "parent" };
    const otherLeaf = { id: "other", name: "Calabozos", folder: parent };
    globalThis.game = {
        user: {},
        i18n: { lang: "es", localize: key => key.endsWith("InventoryFolderRoot") ? "Sin carpeta" : "Tablas del mundo" },
        folders: [leaf, parent],
        tables: [{ uuid: "RollTable.world", name: "Botín", folder: leaf, testUserPermission: () => true }],
        packs: [{ collection: "book.tables", visible: true, documentName: "RollTable", metadata: { label: "Capítulo" },
            folders: [leaf, parent, otherLeaf],
            async getIndex({ fields }) {
                assert.deepEqual(fields, ["folder"]);
                return [{ _id: "one", name: "Botín", folder: "leaf" }, { _id: "two", name: "Botín", folder: "other" },
                    { _id: "three", name: "Botín", folder: "leaf" }, { _id: "four", name: "Botín" }];
            },
            async getDocument() { assert.fail("inventory selector must not load full tables"); }
        }]
    };
    const { groups } = await InventoryFillService.tableChoices();
    assert.equal(groups[0].tables[0].folderPath, "Tiendas / Armería");
    const tables = groups[1].tables;
    assert.match(tables[0].optionLabel, /Botín.+Tiendas \/ Armería · one/);
    assert.match(tables[1].context, /Capítulo.+Tiendas \/ Calabozos/);
    assert.match(tables[2].optionLabel, /Armería · three/);
    assert.match(tables[3].optionLabel, /Sin carpeta/);
    assert.ok(inventorySearchTerms(" armeria capítulo  BOTÍN ").every(term => tables[0].searchText.includes(term)));
    assert.ok(!inventorySearchTerms("armeria").every(term => tables[1].searchText.includes(term)));
});

test("folder paths tolerate a malformed cycle and unknown folder references", () => {
    const folders = new Map([
        ["a", { id: "a", name: "A", folder: "b" }],
        ["b", { id: "b", name: "B", folder: "a" }]
    ]);
    assert.equal(inventoryFolderPath("a", folders), "B / A");
    assert.equal(inventoryFolderPath("missing", folders), "");
});

test("pack labels identify their module, system or world, with an identifier fallback", () => {
    globalThis.game = { modules: new Map([["book", { title: "Adventure Book" }]]),
        system: { title: "D&D Fifth Edition" }, world: { title: "Campaign" } };
    for (const [packageType, packageName, title] of [
        ["module", "book", "Adventure Book"], ["system", "dnd5e", "D&D Fifth Edition"],
        ["world", "world", "Campaign"], ["module", "missing", "missing"]
    ]) assert.equal(inventoryPackLabel({ collection: `${packageName}.tables`,
        metadata: { label: "Tables", packageType, packageName } }), `Tables — ${title}`);
});

test("inventory profiles validate sources and normalize duplicates", () => {
    const profile = normalizeInventoryProfile({ name: " Shop ", tables: ["RollTable.a", "RollTable.a"], rolls: "2", quantity: "1" });
    assert.equal(profile.name, "Shop");
    assert.deepEqual(profile.tables, ["RollTable.a"]);
    assert.equal(Object.hasOwn(profile, "tableSources"), false);
    assert.deepEqual(normalizeInventoryProfile({ name: "Shop", tables: ["RollTable.a"], tableSources: ["world", " pack.tables ", "world", ""], rolls: "1", quantity: "1" }).tableSources,
        ["world", "pack.tables"]);
    assert.deepEqual(normalizeInventoryProfile({ name: "Shop", tables: ["RollTable.a"], tableSources: [], rolls: "1", quantity: "1" }).tableSources, []);
    assert.throws(() => normalizeInventoryProfile({ tables: [], rolls: "1", quantity: "1" }));
});

test("repeat aggregation is limited to new results and keeps containers separate", () => {
    const entries = [{ uuid: "Item.a", quantity: 2, type: "loot" }, { uuid: "Item.a", quantity: 3, type: "loot" }];
    assert.equal(combineInventoryResults(entries, true)[0].quantity, 5);
    assert.equal(entries[0].quantity, 2);
    assert.equal(combineInventoryResults(entries, false).length, 2);
    assert.equal(combineInventoryResults(entries.map(entry => ({ ...entry, type: "container" })), true).length, 2);
});

test("destination supports actors and containers but never compendium entries or nonowners", () => {
    const target = { id: "a", isOwner: true, documentName: "Actor" };
    assert.equal(canFillInventory(target), true);
    assert.equal(canFillInventory({ ...target, pack: "test.pack" }), false);
    assert.equal(canFillInventory({ ...target, isOwner: false }), false);
    assert.equal(canFillInventory({ ...target, documentName: "Item", type: "container" }), true);
    assert.equal(canFillInventory({ ...target, documentName: "Item", type: "loot" }), false);
});

function fixture() {
    const original = { _id: "source", name: "Original", type: "loot", system: { quantity: 1 }, flags: {} };
    const item = { uuid: "Compendium.test.items.Item.source", pack: "test.items", documentName: "Item", type: "loot",
        system: original.system, toObject: () => structuredClone(original) };
    const actor = { documentName: "Actor", id: "actor", uuid: "Actor.actor", isOwner: true };
    const container = { documentName: "Item", id: "bag", uuid: "Actor.actor.Item.bag", isOwner: true, type: "container", parent: actor };
    const store = { objectOverrides: { version: 1, overrides: { [item.uuid]: { documentName: "Item", documentType: "loot",
        patch: [{ op: "set", path: "/name", value: "Modified" }] } } } };
    globalThis.game = { user: { isGM: true }, i18n: { format: (key, { source }) => `${key}: ${source}` }, settings: { get: (_, key) => store[key], set: async (_, key, value) => store[key] = value } };
    globalThis.foundry = { utils: { randomID: () => "profile" } };
    globalThis.fromUuid = async uuid => [item, actor, container].find(doc => doc.uuid === uuid);
    const writes = [];
    globalThis.CONFIG = { Item: { documentClass: {
        async createWithContents(items, options) {
            const source = await options.transformFirst(await options.transformAll(items[0]));
            source._id = "new";
            source.system.container = options.container?.id;
            return [source];
        },
        async createDocuments(sources, options) { writes.push({ sources, options }); return sources; }
    } } };
    return { original, item, actor, container, writes };
}

test("apply materializes overrides on copies, respects container destination and preserves original", async () => {
    const f = fixture();
    const snapshot = structuredClone(f.original);
    await InventoryFillService.apply(f.container, [{ uuid: f.item.uuid, quantity: 4 }]);
    assert.equal(f.writes.length, 1);
    assert.equal(f.writes[0].options.parent, f.actor);
    assert.equal(f.writes[0].sources[0].system.container, "bag");
    assert.equal(f.writes[0].sources[0].system.quantity, 4);
    assert.equal(f.writes[0].sources[0].name, "Modified");
    assert.equal(f.writes[0].sources[0].flags["compendium-curator"].objectOverrideDetached, true);
    assert.deepEqual(f.original, snapshot);
});

test("apply to a synthetic token actor uses that actor, not a world actor", async () => {
    const f = fixture();
    f.actor.uuid = "Scene.scene.Token.token.Actor.actor";
    await InventoryFillService.apply(f.actor, [{ uuid: f.item.uuid, quantity: 1 }]);
    assert.equal(f.writes[0].options.parent.uuid, f.actor.uuid);
});

test("world containers create world contents and invalid destinations never write", async () => {
    const f = fixture();
    f.container.parent = null;
    await InventoryFillService.apply(f.container, [{ uuid: f.item.uuid, quantity: 1 }]);
    assert.equal(f.writes[0].options.parent, null);
    f.actor.isOwner = false;
    await assert.rejects(InventoryFillService.apply(f.actor, [{ uuid: f.item.uuid, quantity: 1 }]));
    assert.equal(f.writes.length, 1);
});

test("shared profile CRUD validates duplicate names and GM permissions", async () => {
    fixture();
    globalThis.fromUuid = async uuid => ({ uuid, documentName: "RollTable", isOwner: true });
    const profile = { name: "Shop", tables: ["RollTable.a"], tableSources: ["world"], rolls: "1", quantity: "1" };
    const id = await InventoryFillService.saveProfile(null, profile);
    assert.deepEqual(InventoryFillService.profiles()[id].tableSources, ["world"]);
    await assert.rejects(InventoryFillService.saveProfile(null, { ...profile, name: " shop " }));
    await InventoryFillService.saveProfile(id, { ...profile, rolls: "2" });
    assert.equal(InventoryFillService.profiles()[id].rolls, "2");
    game.user.isGM = false;
    await assert.rejects(InventoryFillService.deleteProfile(id));
    game.user.isGM = true;
    await InventoryFillService.deleteProfile(id);
    assert.deepEqual(InventoryFillService.profiles(), {});
});

test("table search ignores diacritics and case in both query and table labels", () => {
    assert.equal(normalizeInventorySearch("  BOTÍN  "), "botin");
    assert.ok(normalizeInventorySearch("Tablas de Botín — Módulo").includes(normalizeInventorySearch("botin")));
});

test("inaccessible sources identify the exact UUID and cannot overwrite profiles", async () => {
    fixture();
    const profile = { name: "Saved", tables: ["RollTable.good"], rolls: "1", quantity: "1" };
    globalThis.fromUuid = async uuid => uuid === "RollTable.good" ? { documentName: "RollTable", isOwner: true } : null;
    const id = await InventoryFillService.saveProfile(null, profile);
    const snapshot = InventoryFillService.profiles();
    await assert.rejects(InventoryFillService.saveProfile(id, { ...profile, tables: ["RollTable.missing"] }), error => error.sourceUuid === "RollTable.missing");
    assert.deepEqual(InventoryFillService.profiles(), snapshot);
    await assert.rejects(InventoryFillService.preview({ ...profile, tables: ["RollTable.missing"] }), error => error.message.includes("RollTable.missing"));
    for (const result of [{ documentName: "Item", isOwner: true }, { documentName: "RollTable", isOwner: false }]) {
        globalThis.fromUuid = async () => result;
        await assert.rejects(requireInventoryTable("RollTable.denied"), error => error.sourceUuid === "RollTable.denied");
    }
    globalThis.fromUuid = async () => { throw new Error("Pack failure"); };
    await assert.rejects(requireInventoryTable("RollTable.broken"), error => error.sourceUuid === "RollTable.broken");
});

test("preview samples recursive tables without consuming results and shows effective item names", async () => {
    const f = fixture();
    const child = { uuid: "RollTable.child", documentName: "RollTable", isOwner: true,
        results: [{ documentUuid: f.item.uuid, weight: 1, drawn: false }] };
    const table = { uuid: "RollTable.parent", documentName: "RollTable", isOwner: true,
        results: [{ documentUuid: child.uuid, weight: 1, drawn: false }] };
    const snapshot = structuredClone(table);
    globalThis.fromUuid = async uuid => [f.item, table, child].find(doc => doc.uuid === uuid);
    const result = await InventoryFillService.preview({ tables: [table.uuid], rolls: "3", quantity: "2", combine: true });
    assert.equal(result.length, 1);
    assert.equal(result[0].quantity, 6);
    assert.equal(result[0].name, "Modified");
    assert.deepEqual(table, snapshot);
    assert.equal(f.writes.length, 0);
});

test("preview resolves a repeated item only once while keeping each quantity roll", async () => {
    const f = fixture();
    const table = { uuid: "RollTable.repeated", documentName: "RollTable", isOwner: true,
        results: [{ documentUuid: f.item.uuid, weight: 1 }] };
    let itemLoads = 0;
    globalThis.fromUuid = async uuid => {
        if (uuid === f.item.uuid) { itemLoads++; return f.item; }
        return uuid === table.uuid ? table : null;
    };
    const result = await InventoryFillService.preview({ tables: [table.uuid], rolls: "5", quantity: "2", combine: false });
    assert.equal(result.length, 5);
    assert.equal(itemLoads, 1);
    assert.deepEqual(result.map(entry => entry.quantity), [2, 2, 2, 2, 2]);
    assert.equal(result.every(entry => entry.name === "Modified"), true);
    assert.equal(f.writes.length, 0);
});

test("preview failures and deleted destinations do not create inventory", async () => {
    const f = fixture();
    globalThis.fromUuid = async uuid => uuid === f.item.uuid ? f.item : null;
    await assert.rejects(InventoryFillService.preview({ tables: ["RollTable.missing"], rolls: "1", quantity: "1" }));
    await assert.rejects(InventoryFillService.apply(f.actor, [{ uuid: f.item.uuid, quantity: 1 }]));
    assert.equal(f.writes.length, 0);
});

test("per-table quantities override general defaults and legacy profiles still inherit", async () => {
    const f = fixture();
    const a = { uuid: "RollTable.a", documentName: "RollTable", isOwner: true, results: [{ documentUuid: f.item.uuid, weight: 1 }] };
    const b = { ...a, uuid: "RollTable.b" };
    globalThis.fromUuid = async uuid => [f.item, a, b].find(doc => doc.uuid === uuid);
    const profile = { name: "Test", tables: [a.uuid, b.uuid], rolls: "2", quantity: "3", combine: true,
        tableSettings: { [a.uuid]: { rolls: "1", quantity: "5" }, [b.uuid]: { rolls: "", quantity: "" } } };
    const preview = await InventoryFillService.preview(profile);
    assert.equal(preview[0].quantity, 11);
    const legacy = { ...profile }; delete legacy.tableSettings;
    assert.equal((await InventoryFillService.preview(legacy))[0].quantity, 12);
    assert.throws(() => normalizeInventoryProfile({ ...profile, tableSettings: { [a.uuid]: { rolls: "999" } } }));
});
