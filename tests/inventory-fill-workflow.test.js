import test from "node:test";
import assert from "node:assert/strict";

class ApplicationStub {
    constructor() {
        this.element = { querySelectorAll: () => [], querySelector: () => ({ replaceChildren() {} }) };
    }
    async render() { this.rendered = true; return this; }
    async close() { this.rendered = false; }
    async _prepareContext() { return {}; }
}
globalThis.foundry = { applications: { api: { ApplicationV2: ApplicationStub, HandlebarsApplicationMixin: base => base, DialogV2: {} } } };
const { InventoryFillService, INVENTORY_DEFAULT_SETTING, INVENTORY_PREVIEW_SETTING, INVENTORY_PROFILES_CHANGED_HOOK } = await import("../scripts/services/inventory-fill-service.js");
const { startInventoryFill } = await import("../scripts/services/inventory-fill-workflow.js");
const { InventoryFillApplication, lockInventoryControls } = await import("../scripts/applications/inventory-fill-application.js");
const { InventoryPreviewApplication, prepareInventoryPreviewRows, countInventoryPreviewUnits } = await import("../scripts/applications/inventory-preview-application.js");

test("native list rows preserve quantities, duplicates and order while sharing document metadata", async () => {
    const entries = [{ uuid: "Item.b", name: "Modified", quantity: 2 }, { uuid: "Item.a", quantity: 4 }, { uuid: "Item.b", name: "Modified", quantity: 1 }];
    const snapshot = structuredClone(entries);
    const rows = await prepareInventoryPreviewRows(entries, async uuids => {
        assert.deepEqual(uuids, ["Item.b", "Item.a"]);
        return [{ uuid: "Item.a", subtitle: "Loot", source: "PHB" }, { uuid: "Item.b", name: "Original", subtitle: "Equipment", source: "DMG" }];
    });
    assert.deepEqual(rows.map(row => row.quantity), [2, 4, 1]);
    assert.equal(rows[0].name, "Modified");
    assert.equal(rows[0].source, "DMG");
    assert.deepEqual(entries, snapshot);
});

function setup() {
    const settings = { [INVENTORY_DEFAULT_SETTING]: "default", [INVENTORY_PREVIEW_SETTING]: true };
    globalThis.game = { user: { isGM: true }, i18n: { localize: text => text,
        format: (text, data) => `${text}: ${Object.values(data).join(", ")}` }, settings: { get: (_, key) => settings[key] } };
    globalThis.fromUuid = async () => null;
    globalThis.ui = { notifications: { info() {}, error() {}, warn() {} } };
    let writes = 0;
    InventoryFillService.profiles = () => ({ default: { name: "Test", tables: ["RollTable.a"], rolls: "1", quantity: "1" } });
    InventoryFillService.preview = async () => [{ uuid: "Item.a", quantity: 1 }];
    InventoryFillService.apply = async () => { writes++; return [{}]; };
    return { settings, writes: () => writes, target: { uuid: "Actor.test", id: "test", documentName: "Actor", isOwner: true } };
}

test("native window buttons are excluded from the busy lock and initial disabled states restored", () => {
    const controls = [{ disabled: false }, { disabled: true }];
    const header = { disabled: false };
    const unlock = lockInventoryControls({ querySelectorAll(selector) {
        assert.ok(selector.includes('.cc-inventory-body'));
        assert.ok(selector.includes(':not([data-action="cancel"])'));
        return controls;
    } });
    assert.equal(header.disabled, false);
    assert.ok(controls.every(control => control.disabled));
    unlock();
    assert.deepEqual(controls.map(control => control.disabled), [false, true]);
});

test("no default opens profile configuration without inventory writes", async () => {
    const f = setup(); f.settings[INVENTORY_DEFAULT_SETTING] = "";
    const app = await startInventoryFill(f.target);
    assert.ok(app instanceof InventoryFillApplication);
    assert.equal(f.writes(), 0);
});

test("preview opens with default profile, can cancel and leaves inventory alone", async () => {
    const f = setup();
    const app = await startInventoryFill(f.target);
    assert.ok(app instanceof InventoryPreviewApplication);
    assert.equal(app.profileId, "default");
    assert.equal(app.entries.length, 1);
    assert.equal(f.writes(), 0);
    await InventoryPreviewApplication.onCancel.call(app);
    assert.equal(f.writes(), 0);
    assert.equal(app.rendered, false);
});

test("single-destination preview is expanded and labels one or many actual units before any write", async t => {
    const f = setup();
    const app = await startInventoryFill({ ...f.target, name: "Baúl de la posada" });
    t.after(() => app.close());
    let context = await app._prepareContext();
    assert.equal(context.destinations[0].expanded, true);
    assert.equal(context.acceptLabel, "COMPENDIUM_CURATOR.InventoryPreviewAcceptOne: 1, Baúl de la posada");
    app.entries = [{ uuid: "Item.a", quantity: 3 }, { uuid: "Item.b", quantity: 2 }];
    context = await app._prepareContext();
    assert.equal(context.destinations[0].count, 5);
    assert.equal(context.acceptLabel, "COMPENDIUM_CURATOR.InventoryPreviewAcceptMany: 5, Baúl de la posada");
    assert.equal(countInventoryPreviewUnits([{ quantity: 0 }, { quantity: -1 }, { quantity: "abc" }, { quantity: 2 }]), 2);
    app.entries = [];
    assert.equal((await app._prepareContext()).canAccept, false);
    assert.equal(f.writes(), 0);
});

test("profile picker keeps its query across context rebuilding and counts only unassigned results", async t => {
    setup();
    const tableChoices = InventoryFillService.tableChoices;
    t.after(() => { InventoryFillService.tableChoices = tableChoices; });
    InventoryFillService.tableChoices = async () => ({ groups: [{ id: "world", name: "World", tables: [
        { uuid: "RollTable.a", name: "Botín", context: "World › Armería", searchText: "botin armeria" },
        { uuid: "RollTable.b", name: "Botín", context: "World › Armería", searchText: "botin armeria" },
        { uuid: "RollTable.c", name: "Botín", context: "World › Posada", searchText: "botin posada" }
    ] }], unavailable: "" });
    const app = new InventoryFillApplication();
    app.tableSearch = "Armería";
    let context = await app._prepareContext();
    assert.equal(context.matchingTableCount, 1);
    assert.equal(context.matchingTableLabel, "COMPENDIUM_CURATOR.InventoryTableResultOne");
    assert.equal(context.sources[0].context, "World › Armería");
    assert.equal(context.tableGroups[0].tables.find(table => table.uuid === "RollTable.c").matches, false);
    await app.render();
    context = await app._prepareContext();
    assert.equal(context.tableSearch, "Armería");
    app.profile.tableSources = [];
    assert.equal((await app._prepareContext()).matchingTableCount, 0);
});

test("one preview keeps separate draws and profiles for multiple destinations", async () => {
    const f = setup();
    const other = { ...f.target, uuid: "Actor.other", id: "other", name: "Other" };
    let draw = 0;
    InventoryFillService.preview = async () => [{ uuid: `Item.${++draw}`, quantity: 1 }];
    const app = await startInventoryFill([f.target, other, f.target]);
    assert.ok(app instanceof InventoryPreviewApplication);
    assert.equal(app.destinations.length, 2);
    assert.deepEqual(app.destinations.map(destination => destination.entries[0].uuid), ["Item.1", "Item.2"]);
    app.destinations[1].profileId = "other";
    assert.equal(app.destinations[0].profileId, "default");
    assert.equal(app.destinations[1].profileId, "other");
    await app.close();
});

test("an open preview refreshes every profile selector when profiles change", async t => {
    const previousHooks = globalThis.Hooks;
    const hooks = new Map();
    t.after(() => { globalThis.Hooks = previousHooks; });
    globalThis.Hooks = {
        on(name, callback) { hooks.set(name, callback); return name; },
        off(name, id) { if (id === name) hooks.delete(name); }
    };
    const f = setup();
    let profiles = { default: { name: "Test", tables: ["RollTable.a"], rolls: "1", quantity: "1" } };
    InventoryFillService.profiles = () => structuredClone(profiles);
    const app = new InventoryPreviewApplication(f.target, "default");
    await app.render();
    profiles = { ...profiles, new: { name: "Nuevo perfil", tables: ["RollTable.a"], rolls: "1", quantity: "1" } };
    await hooks.get(INVENTORY_PROFILES_CHANGED_HOOK)();
    const context = await app._prepareContext();
    assert.deepEqual(context.profiles.map(profile => profile.id), ["default", "new"]);
    assert.deepEqual(context.destinations[0].profiles.map(profile => profile.id), ["default", "new"]);
    await app.close();
    assert.equal(hooks.has(INVENTORY_PROFILES_CHANGED_HOOK), false);
});

test("accept applies every non-empty multiple destination exactly once", async () => {
    const f = setup();
    const other = { ...f.target, uuid: "Actor.other", id: "other" };
    const applied = [];
    InventoryFillService.apply = async (target, entries) => {
        applied.push([target.uuid, entries]);
        return entries;
    };
    const app = await startInventoryFill([f.target, other]);
    await InventoryPreviewApplication.onAccept.call(app);
    assert.deepEqual(applied.map(([uuid]) => uuid), ["Actor.test", "Actor.other"]);
    assert.equal(app.rendered, false);
});

test("a failed bulk accept waits for other writes and retries only the failed destination", async () => {
    const f = setup();
    const other = { ...f.target, uuid: "Actor.other", id: "other" };
    const app = await startInventoryFill([f.target, other]);
    let finishSlow;
    let attempts = 0;
    InventoryFillService.apply = async target => {
        if (target.uuid === other.uuid && ++attempts === 1)
            throw new Error("SIMULATED_FAILURE");
        if (target.uuid === f.target.uuid)
            return new Promise(resolve => { finishSlow = () => resolve([{}]); });
        return [{}];
    };
    const previousConsoleError = console.error;
    console.error = () => {};
    try {
        const accepting = InventoryPreviewApplication.onAccept.call(app);
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(app.busy, true, "the bulk operation must wait for the slow destination");
        finishSlow();
        await accepting;
        assert.equal(app.rendered, true);
        assert.equal(app.destinations[0].entries.length, 0);
        assert.equal(app.destinations[1].entries.length, 1);
        await InventoryPreviewApplication.onAccept.call(app);
        assert.equal(attempts, 2);
        assert.equal(app.rendered, false);
    }
    finally {
        console.error = previousConsoleError;
        if (app.rendered) await app.close();
    }
});

test("a destination can be accepted independently without consuming the others", async () => {
    const f = setup();
    const other = { ...f.target, uuid: "Actor.other", id: "other" };
    const applied = [];
    InventoryFillService.apply = async (target, entries) => {
        applied.push([target.uuid, entries]);
        return entries;
    };
    const app = await startInventoryFill([f.target, other]);
    await app.accept(other.uuid);
    assert.deepEqual(applied.map(([uuid]) => uuid), ["Actor.other"]);
    assert.equal(app.destinations[0].entries.length, 1);
    assert.equal(app.destinations[1].entries.length, 0);
    await app.close();
});

test("a preview entry quantity can be edited or the entry removed before applying", async () => {
    const f = setup();
    const app = await startInventoryFill(f.target);
    app.entries = [{ uuid: "Item.a", quantity: 1 }, { uuid: "Item.b", quantity: 3 }];
    await app.updateEntryQuantity(f.target.uuid, 1, "7");
    assert.deepEqual(app.entries.map(entry => entry.quantity), [1, 7]);
    await app.updateEntryQuantity(f.target.uuid, 0, "0");
    assert.deepEqual(app.entries.map(entry => entry.quantity), [1, 7]);
    await app.removeEntry(f.target.uuid, 0);
    assert.deepEqual(app.entries, [{ uuid: "Item.b", quantity: 7 }]);
    await app.close();
});

test("an expanded destination remains open when editing its preview", async () => {
    const f = setup();
    const app = await startInventoryFill(f.target);
    app.expandedTargets.add(f.target.uuid);
    await app.updateEntryQuantity(f.target.uuid, 0, "2");
    assert.equal(app.entries[0].quantity, 2);
    await app.removeEntry(f.target.uuid, 0);
    assert.equal((await app._prepareContext()).destinations[0].expanded, true);
    await app.close();
});

test("direct mode applies the default once and suppresses concurrent duplicate clicks", async () => {
    const f = setup(); f.settings[INVENTORY_PREVIEW_SETTING] = false;
    let resolve;
    InventoryFillService.preview = () => new Promise(done => resolve = done);
    const first = startInventoryFill(f.target);
    await startInventoryFill(f.target);
    resolve([{ uuid: "Item.a", quantity: 1 }]);
    await first;
    assert.equal(f.writes(), 1);
});

test("direct bulk mode retains its lock until all destinations finish after one fails", async () => {
    const f = setup(); f.settings[INVENTORY_PREVIEW_SETTING] = false;
    const other = { ...f.target, uuid: "Actor.other", id: "other" };
    const finishSlow = [];
    let attempts = 0;
    InventoryFillService.apply = async target => {
        attempts++;
        if (target.uuid === other.uuid) throw new Error("SIMULATED_FAILURE");
        return new Promise(resolve => { finishSlow.push(() => resolve([{}])); });
    };
    const previousConsoleError = console.error;
    console.error = () => {};
    let first, second;
    try {
        let settled = false;
        first = startInventoryFill([f.target, other]).then(() => { settled = true; });
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(settled, false);
        second = startInventoryFill([f.target, other]);
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(attempts, 2, "a second click must not start new inventory writes");
        finishSlow.forEach(finish => finish());
        await first;
    }
    finally {
        finishSlow.forEach(finish => finish());
        await Promise.allSettled([first, second].filter(Boolean));
        console.error = previousConsoleError;
    }
});

test("closing during generation discards late results without reopening or writing", async () => {
    const f = setup();
    let resolve;
    InventoryFillService.preview = () => new Promise(done => resolve = done);
    const app = new InventoryPreviewApplication(f.target, "default");
    await app.render();
    const generating = app.regenerate();
    await app.close();
    resolve([{ uuid: "Item.a", quantity: 1 }]);
    await generating;
    assert.deepEqual(app.entries, []);
    assert.equal(app.rendered, false);
    assert.equal(f.writes(), 0);
});

test("accept consumes preview exactly once", async () => {
    const f = setup();
    const app = await startInventoryFill(f.target);
    await Promise.all([InventoryPreviewApplication.onAccept.call(app), InventoryPreviewApplication.onAccept.call(app)]);
    assert.equal(f.writes(), 1);
    assert.equal(app.rendered, false);
});
