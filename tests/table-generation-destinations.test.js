import assert from "node:assert/strict";
import test from "node:test";

globalThis.foundry ??= { utils: { deepClone: structuredClone } };

const { TableGenerationTargetService: Target } = await import(
    "../scripts/services/table-generation-target-service.js"
);
const { TableGenerationFolderService: Folders } = await import(
    "../scripts/services/table-generation-folder-service.js"
);
const { TableProfileStorageService: Profiles } = await import(
    "../scripts/services/table-profile-storage-service.js"
);

class Collection extends Map {
    [Symbol.iterator]() { return this.values(); }
}

function pack(collection, { packageType = "world", title = collection, documentName = "RollTable" } = {}) {
    return { collection, title, documentName, metadata: { packageType }, index: new Collection(),
        async getIndex() { return this.index; }, async getDocument(id) { return this.documents?.get(id) ?? null; } };
}

async function withGame(callback) {
    const previous = { game: globalThis.game, Folder: globalThis.Folder,
        documents: globalThis.foundry.documents,
        getPath: Profiles.getProfileFolderPath, getFolders: Profiles.getFolders };
    try { return await callback(); }
    finally {
        globalThis.game = previous.game;
        globalThis.Folder = previous.Folder;
        globalThis.foundry.documents = previous.documents;
        Profiles.getProfileFolderPath = previous.getPath;
        Profiles.getFolders = previous.getFolders;
    }
}

test("default destination reuses a compatible pack and creates a collision-safe one only if needed", async () => {
    await withGame(async () => {
        const canonical = pack("world.compendium-curator-tables");
        const alternative = pack("world.custom", { title: "Compendium Curator Tables" });
        const created = [];
        globalThis.foundry.documents = { collections: { CompendiumCollection: {
            async createCompendium(data) { created.push(data); return pack(`world.${data.name}`); }
        } } };
        globalThis.game = { packs: new Collection([[canonical.collection, canonical],
            [alternative.collection, alternative]]), tables: [], i18n: { lang: "en" } };

        assert.equal(await Target.ensureDefaultPack(), canonical);
        game.packs.delete(canonical.collection);
        assert.equal(await Target.ensureDefaultPack(), alternative);
        game.packs.delete(alternative.collection);
        const collision = pack(canonical.collection, { documentName: "Item" });
        const secondCollision = pack("world.compendium-curator-tables-2", { documentName: "Item" });
        game.packs.set(collision.collection, collision);
        game.packs.set(secondCollision.collection, secondCollision);
        const target = await Target.resolveSelectedTarget({ mode: "compendium" });
        assert.equal(target.packId, "world.compendium-curator-tables-3");
        assert.deepEqual(created, [{ name: "compendium-curator-tables-3",
            label: "Compendium Curator Tables", type: "RollTable" }]);
    });
});

test("managed discovery ignores other profiles and prefers a moved root over old internal nodes", async () => {
    await withGame(async () => {
        const oldPack = pack("world.old");
        const newPack = pack("world.new");
        const flags = (profileId, nodeId) => ({ "compendium-curator": {
            managed: true, profileId, nodeId
        } });
        const oldNode = { uuid: "Compendium.world.old.RollTable.node", pack: oldPack.collection,
            documentName: "RollTable", flags: flags("ours", "node") };
        const foreign = { uuid: "Compendium.world.old.RollTable.root", pack: oldPack.collection,
            documentName: "RollTable", flags: flags("theirs", "root") };
        const movedRoot = { uuid: "Compendium.world.new.RollTable.root", pack: newPack.collection,
            documentName: "RollTable", flags: flags("ours", "root") };
        oldPack.index.set("node", { _id: "node", flags: oldNode.flags });
        oldPack.index.set("root", { _id: "root", flags: foreign.flags });
        oldPack.documents = new Map([["node", oldNode], ["root", foreign]]);
        newPack.index.set("root", { _id: "root", flags: movedRoot.flags });
        newPack.documents = new Map([["root", movedRoot]]);
        globalThis.game = { packs: new Collection([[oldPack.collection, oldPack],
            [newPack.collection, newPack]]), tables: [], i18n: { lang: "en" } };
        const previousFromUuid = globalThis.fromUuid;
        globalThis.fromUuid = async () => null;
        try {
            const profile = { id: "ours", generation: { rootUuid: foreign.uuid,
                nodes: { node: oldNode.uuid } } };
            assert.equal((await Target.resolveExistingTarget(profile)).packId, newPack.collection);
            assert.equal(await Target.findManagedTable("ours", "root"), movedRoot);
            assert.deepEqual(new Set(await Target.findManagedTables("ours")), new Set([oldNode, movedRoot]));
        }
        finally { globalThis.fromUuid = previousFromUuid; }
    });
});

test("generation target accepts only world RollTable packs and restores their lock", async () => {
    await withGame(async () => {
        const valid = pack("world.tables", { title: "A Tables" });
        const other = pack("module.tables", { packageType: "module" });
        const wrongType = pack("world.items", { documentName: "Item" });
        const locked = pack("world.locked", { title: "Z Tables" });
        locked.locked = true;
        const transitions = [];
        locked.configure = async ({ locked: state }) => { transitions.push(state); locked.locked = state; };
        globalThis.game = { packs: new Collection([
            [valid.collection, valid], [other.collection, other],
            [wrongType.collection, wrongType], [locked.collection, locked]
        ]), tables: [], i18n: { lang: "en" } };

        assert.deepEqual(Target.getCompatiblePacks(), [valid, locked]);
        assert.deepEqual(Target.parseChoice("pack:world.tables"), { mode: "compendium", packId: "world.tables" });
        assert.equal(Target.choiceValue({ mode: "world" }), "world");
        assert.equal((await Target.resolveSelectedTarget({ mode: "compendium", packId: valid.collection })).key,
            "pack:world.tables");
        assert.equal((await Target.resolveSelectedTarget({ mode: "world" })).key, "world");
        await assert.rejects(Target.resolveSelectedTarget({ mode: "compendium", packId: other.collection }),
            /INVALID_ROLLTABLE_GENERATION_TARGET/);
        await assert.rejects(Target.withWritableTarget({ pack: locked }, async () => {
            assert.equal(locked.locked, false);
            throw new Error("write failed");
        }), /write failed/);
        assert.deepEqual(transitions, [false, true]);
        assert.equal(locked.locked, true);
    });
});

test("a moved managed root determines the target, not a stale saved UUID", async () => {
    await withGame(async () => {
        const movedPack = pack("world.moved");
        const profile = { id: "profile-a", generation: { rootUuid: "Compendium.world.old.RollTable.root" } };
        const table = { uuid: "Compendium.world.moved.RollTable.root", pack: movedPack.collection,
            documentName: "RollTable", flags: { "compendium-curator": {
                managed: true, profileId: profile.id, nodeId: "root"
            } } };
        movedPack.index.set("root", { _id: "root", flags: table.flags });
        movedPack.documents = new Map([["root", table]]);
        globalThis.game = { packs: new Collection([[movedPack.collection, movedPack]]),
            tables: [], i18n: { lang: "en" } };
        const oldFromUuid = globalThis.fromUuid;
        globalThis.fromUuid = async uuid => uuid === table.uuid ? table : null;
        try {
            const target = await Target.resolveExistingTarget(profile);
            assert.equal(target.key, `pack:${movedPack.collection}`);
            assert.equal(await Target.resolveManagedTable(profile.id, "root", profile.generation.rootUuid, target), table);
        }
        finally { globalThis.fromUuid = oldFromUuid; }
    });
});

test("stale cleanup deletes only this profile's unkept tables and relocks its pack", async () => {
    await withGame(async () => {
        const id = "profile-a";
        const flags = profileId => ({ "compendium-curator": { managed: true, profileId } });
        const makeTable = (uuid, profileId, packId = null) => ({
            uuid, pack: packId, documentName: "RollTable", flags: flags(profileId), deleted: false,
            async delete() { this.deleted = true; }
        });
        const kept = makeTable("RollTable.keep", id);
        const stale = makeTable("RollTable.stale", id);
        const unrelated = makeTable("RollTable.other", "other-profile");
        const userPack = pack("world.generated");
        const packed = makeTable("Compendium.world.generated.RollTable.packed", id, userPack.collection);
        userPack.documents = new Map([["packed", packed]]);
        userPack.index.set("packed", { _id: "packed", flags: packed.flags });
        userPack.locked = true;
        const transitions = [];
        userPack.configure = async ({ locked }) => { transitions.push(locked); userPack.locked = locked; };
        globalThis.game = { packs: new Collection([[userPack.collection, userPack]]),
            tables: [kept, stale, unrelated], i18n: { lang: "en" } };

        assert.equal(await Target.removePreviousGeneratedTables({ id }, new Set([kept.uuid])), 2);
        assert.equal(kept.deleted, false);
        assert.equal(stale.deleted, true);
        assert.equal(packed.deleted, true);
        assert.equal(unrelated.deleted, false);
        assert.deepEqual(transitions, [false, true]);
        assert.equal(userPack.locked, true);
    });
});

test("failed deletion leaves unrelated tables intact and relocks the destination", async () => {
    await withGame(async () => {
        const generated = pack("world.generated");
        const flags = { "compendium-curator": { managed: true, profileId: "ours" } };
        const failing = { uuid: "Compendium.world.generated.RollTable.failing",
            pack: generated.collection, documentName: "RollTable", flags,
            async delete() { throw new Error("delete failed"); } };
        const unrelated = { uuid: "RollTable.user", pack: null, documentName: "RollTable",
            flags: {}, async delete() { throw new Error("unrelated table must not be deleted"); } };
        generated.index.set("failing", { _id: "failing", flags });
        generated.documents = new Map([["failing", failing]]);
        generated.locked = true;
        const transitions = [];
        generated.configure = async ({ locked }) => {
            transitions.push(locked);
            generated.locked = locked;
        };
        globalThis.game = { packs: new Collection([[generated.collection, generated]]),
            tables: [unrelated], i18n: { lang: "en" } };

        await assert.rejects(Target.deleteGeneratedTables({ id: "ours" }), /delete failed/);
        assert.deepEqual(transitions, [false, true]);
        assert.equal(generated.locked, true);
    });
});

test("generated placement follows manager folders but preserves a manual move", async () => {
    await withGame(async () => {
        const created = [];
        globalThis.game = { folders: [], tables: [] };
        Profiles.getProfileFolderPath = () => [{ id: "manager", name: "Shops" }];
        globalThis.Folder = { async create(data) {
            const folder = { ...structuredClone(data), id: `created-${created.length + 1}`,
                async update(changes) { Object.assign(this, changes); } };
            game.folders.push(folder);
            created.push(folder);
            return folder;
        } };
        const profile = { id: "profile-a", folderId: "manager" };
        const target = { mode: "world", key: "world" };
        const placement = await Folders.resolvePlacement({ profile, target, table: null });
        assert.equal(created.length, 1);
        assert.equal(placement.folderId, created[0].id);
        assert.equal(placement.location.automatic, true);
        assert.equal(Folders.applyPlacementToData({}, placement).folder, created[0].id);

        const table = { folder: { id: "user-folder" }, flags: {
            "compendium-curator": { generationLocation: placement.location }
        }, updates: [], async update(changes) { this.updates.push(changes); } };
        const manual = await Folders.resolvePlacement({ profile, target, table });
        assert.equal(manual.shouldSetFolder, false);
        assert.equal(manual.folderId, "user-folder");
        assert.equal(manual.location.automatic, false);
        assert.equal(created.length, 1, "a manual move must not create another folder");
        assert.equal(await Folders.syncTable(profile, table, target), true);
        assert.equal(table.updates[0].folder, undefined);
    });
});

test("cleanup removes only empty generated folders, never user or occupied folders", async () => {
    await withGame(async () => {
        const marker = { generatedTableFolder: true, managerFolderId: "deleted-manager" };
        const empty = { id: "empty", type: "RollTable", flags: { "compendium-curator": marker } };
        const occupied = { id: "occupied", type: "RollTable", flags: { "compendium-curator": marker } };
        const user = { id: "user", type: "RollTable", flags: {} };
        const removed = [];
        globalThis.game = { folders: [empty, occupied, user],
            tables: [{ folder: { id: "occupied" } }] };
        Profiles.getFolders = () => ({});
        for (const folder of game.folders) folder.delete = async () => {
            removed.push(folder.id);
            game.folders.splice(game.folders.indexOf(folder), 1);
        };
        await Folders.cleanupTarget({ mode: "world", key: "world" });
        assert.deepEqual(removed, ["empty"]);
        assert.deepEqual(game.folders.map(folder => folder.id), ["occupied", "user"]);
    });
});

test("compendium folder cleanup preserves folders occupied by indexed documents", async () => {
    await withGame(async () => {
        const generated = pack("world.generated");
        const marker = { "compendium-curator": { generatedTableFolder: true,
            managerFolderId: "removed-manager" } };
        const occupied = { id: "occupied", type: "RollTable", flags: marker };
        const empty = { id: "empty", type: "RollTable", flags: marker };
        generated.folders = [occupied, empty];
        generated.index.set("user", { _id: "user", folder: occupied.id });
        const removed = [];
        for (const folder of generated.folders) folder.delete = async () => {
            removed.push(folder.id);
            generated.folders.splice(generated.folders.indexOf(folder), 1);
        };
        globalThis.game = { packs: new Collection([[generated.collection, generated]]),
            tables: [], i18n: { lang: "en" } };
        Profiles.getFolders = () => ({});

        await Folders.cleanupTarget({ mode: "compendium", pack: generated,
            key: `pack:${generated.collection}` });
        assert.deepEqual(removed, ["empty"]);
        assert.deepEqual(generated.folders, [occupied]);
    });
});
