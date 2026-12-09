import { MODULE_ID } from "../settings.js";
import { TableProfileDrawService } from "./table-profile-draw-service.js";
import { ObjectOverrideResolver } from "../overrides/object-override-resolver.js";

export const INVENTORY_PROFILES_SETTING = "inventoryFillProfiles";
export const INVENTORY_DEFAULT_SETTING = "inventoryFillDefault";
export const INVENTORY_PREVIEW_SETTING = "inventoryFillPreview";
export const INVENTORY_PROFILES_CHANGED_HOOK = `${MODULE_ID}.inventoryProfilesChanged`;
export function normalizeInventorySearch(value) {
    return String(value ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase().trim().replace(/\s+/gu, " ");
}

export function inventorySearchTerms(value) {
    return normalizeInventorySearch(value).split(" ").filter(Boolean);
}

const folderId = folder => typeof folder === "string" ? folder : folder?.id ?? folder?._id;

function inventoryFolderLookup(folders) {
    return new Map(Array.from(folders ?? [], folder => [folderId(folder), folder]));
}

export function inventoryFolderPath(reference, folders) {
    const segments = [];
    const seen = new Set();
    let folder = reference;
    while (folder && !seen.has(folderId(folder))) {
        const id = folderId(folder);
        const data = typeof folder === "string" ? folders.get(id) : (folders.get(id) ?? folder);
        if (!data) break;
        seen.add(id);
        if (data.name) segments.unshift(data.name);
        folder = data.folder ?? data._source?.folder ?? null;
    }
    return segments.join(" / ");
}

function describeTableChoices(records, sourceName) {
    const countByLabel = new Map();
    const rootName = game.i18n.localize("COMPENDIUM_CURATOR.InventoryFolderRoot");
    for (const table of records) {
        const label = normalizeInventorySearch(`${table.name}\0${table.folderPath}`);
        countByLabel.set(label, 1 + (countByLabel.get(label) ?? 0));
    }
    return records.map(table => {
        const label = normalizeInventorySearch(`${table.name}\0${table.folderPath}`);
        const idSuffix = countByLabel.get(label) > 1 ? ` · ${table.uuid.split(".").at(-1)}` : "";
        const location = `${table.folderPath || rootName}${idSuffix}`;
        return { ...table, location, context: `${sourceName} › ${location}`, optionLabel: `${table.name} — ${location}`,
            searchText: normalizeInventorySearch(`${table.name} ${sourceName} ${location}`) };
    });
}

export async function requireInventoryTable(uuid) {
    let table;
    try { table = await fromUuid(uuid); }
    catch { /* Report the failing source, including resolution failures. */ }
    if (table?.documentName === "RollTable" &&
        (table.isOwner || table.testUserPermission?.(game.user, "OBSERVER"))) return table;
    const error = new Error(game.i18n.format("COMPENDIUM_CURATOR.InventorySourceUnavailable", { source: uuid }));
    error.sourceUuid = uuid;
    throw error;
}
export function inventoryPackLabel(pack) {
    const { label, packageType, packageName } = pack.metadata;
    const owner = packageType === "module" ? game.modules?.get(packageName)?.title
        : packageType === "system" ? game.system?.title
        : packageType === "world" ? game.world?.title : null;
    return `${label} — ${owner || packageName || pack.collection.split(".")[0]}`;
}

const MAX_RESULTS = 100;
const isPhysicalItem = item => item?.documentName === "Item" &&
    Number.isFinite(item.system?.quantity);

/** Bounded dice syntax: no data references, commands or unbounded dice. */
export function validateInventoryFormula(value) {
    const formula = String(value ?? "").trim().toLowerCase();
    if (/^\d+$/.test(formula)) {
        if (Number(formula) >= 1 && Number(formula) <= MAX_RESULTS) return formula;
    }
    const dice = formula.match(/^(\d{1,2})d(\d{1,3})(?:\s*([+-])\s*(\d{1,3}))?$/);
    if (dice) {
        const [, count, faces, sign, adjustment] = dice;
        const delta = Number(adjustment ?? 0) * (sign === "-" ? -1 : 1);
        if (Number(count) >= 1 && Number(faces) >= 1 &&
            Number(count) + delta >= 1 && Number(count) * Number(faces) + delta <= MAX_RESULTS) return formula;
    }
    throw new Error("COMPENDIUM_CURATOR.InventoryFormulaError");
}

export function normalizeInventoryProfile(profile) {
    const tables = [...new Set(Array.from(profile.tables ?? []).map(String).map(s => s.trim()).filter(Boolean))];
    if (!tables.length || tables.length > 20) throw new Error("COMPENDIUM_CURATOR.InventoryTablesError");
    const tableSources = Array.isArray(profile.tableSources)
        ? [...new Set(profile.tableSources.map(String).map(source => source.trim()).filter(Boolean))]
        : null;
    const tableSettings = {};
    for (const uuid of tables) {
        const settings = profile.tableSettings?.[uuid];
        if (!settings) continue;
        const custom = {};
        for (const key of ["rolls", "quantity"]) {
            if (String(settings[key] ?? "").trim()) custom[key] = validateInventoryFormula(settings[key]);
        }
        if (Object.keys(custom).length) tableSettings[uuid] = custom;
    }
    const normalized = {
        name: String(profile.name ?? "").trim(), tables,
        tableSettings,
        rolls: validateInventoryFormula(profile.rolls),
        quantity: validateInventoryFormula(profile.quantity),
        combine: profile.combine !== false
    };
    // A missing value is the legacy/default state: expose every available source.
    // An explicit empty array is useful and means that the table picker is empty.
    if (tableSources) normalized.tableSources = tableSources;
    return normalized;
}

export function canFillInventory(target) {
    if (!target?.isOwner || target.pack || !target.id) return false;
    if (target.documentName === "Actor") return true;
    return target.documentName === "Item" && target.type === "container" &&
        !target.parent?.pack && (!target.parent || target.parent.documentName === "Actor");
}

export function combineInventoryResults(entries, combine) {
    const result = [];
    const byUuid = new Map();
    for (const entry of entries) {
        // Containers remain separate: each owns its own nested contents.
        const previous = combine && entry.type !== "container" && byUuid.get(entry.uuid);
        if (previous) previous.quantity += entry.quantity;
        else {
            const copy = { ...entry };
            result.push(copy);
            byUuid.set(entry.uuid, copy);
        }
    }
    return result;
}

export class InventoryFillService {
    static async tableChoices() {
        const sort = entries => entries.sort((a, b) => a.name.localeCompare(b.name, game.i18n.lang));
        const worldName = game.i18n.localize("COMPENDIUM_CURATOR.InventoryWorldTables");
        const worldFolders = inventoryFolderLookup(game.folders);
        const world = sort(Array.from(game.tables).filter(table => table.testUserPermission(game.user, "OBSERVER"))
            .map(table => ({ uuid: table.uuid, name: table.name,
                folderPath: inventoryFolderPath(table.folder ?? table._source?.folder, worldFolders) })));
        const unavailable = [];
        const packs = Array.from(game.packs).filter(pack => pack.documentName === "RollTable" && pack.visible);
        const groups = await Promise.all(packs.map(async pack => {
            try {
                // Listing requires only the pack index, not every full RollTable document.
                const index = await pack.getIndex({ fields: ["folder"] });
                const folders = inventoryFolderLookup(pack.folders);
                const name = inventoryPackLabel(pack);
                const tables = sort(Array.from(index).map(entry => ({
                    uuid: `Compendium.${pack.collection}.RollTable.${entry._id}`,
                    name: entry.name,
                    folderPath: inventoryFolderPath(entry.folder, folders)
                })));
                return { id: pack.collection, name, tables: describeTableChoices(tables, name) };
            }
            catch (error) {
                unavailable.push(inventoryPackLabel(pack));
                console.warn("Compendium Curator | RollTable index unavailable", pack.collection, error);
                return null;
            }
        }));
        return {
            groups: [
                { id: "world", name: worldName, tables: describeTableChoices(world, worldName) },
                ...sort(groups.filter(group => group?.tables.length))
            ].filter(group => group.tables.length),
            unavailable: unavailable.sort().join(", ")
        };
    }

    static profiles() {
        return structuredClone(game.settings.get(MODULE_ID, INVENTORY_PROFILES_SETTING) ?? {});
    }

    static async saveProfile(id, profile) {
        if (!game.user.isGM) throw new Error("COMPENDIUM_CURATOR.InventoryGmOnly");
        const normalized = normalizeInventoryProfile(profile);
        const profiles = this.profiles();
        if (!normalized.name || Object.entries(profiles).some(([key, value]) =>
            key !== id && value.name.toLocaleLowerCase() === normalized.name.toLocaleLowerCase())) {
            throw new Error("COMPENDIUM_CURATOR.InventoryNameError");
        }
        // Validate before any settings write; retain the user's draft on failure.
        for (const uuid of normalized.tables) await requireInventoryTable(uuid);
        id ||= foundry.utils.randomID();
        profiles[id] = normalized;
        await game.settings.set(MODULE_ID, INVENTORY_PROFILES_SETTING, profiles);
        return id;
    }

    static async deleteProfile(id) {
        if (!game.user.isGM) throw new Error("COMPENDIUM_CURATOR.InventoryGmOnly");
        const profiles = this.profiles();
        delete profiles[id];
        await game.settings.set(MODULE_ID, INVENTORY_PROFILES_SETTING, profiles);
        if (game.settings.get(MODULE_ID, INVENTORY_DEFAULT_SETTING) === id)
            await game.settings.set(MODULE_ID, INVENTORY_DEFAULT_SETTING, "");
    }

    static async roll(formula) {
        const validated = validateInventoryFormula(formula);
        if (/^\d+$/.test(validated)) return Number(validated);
        const roll = await new Roll(validated).evaluate();
        if (!Number.isInteger(roll.total) || roll.total < 1 || roll.total > MAX_RESULTS)
            throw new Error("COMPENDIUM_CURATOR.InventoryFormulaError");
        return roll.total;
    }

    /** Sampling uses the existing recursive Curator pool, without marking tables drawn. */
    static async preview(profile) {
        const settings = normalizeInventoryProfile(profile);
        const results = [];
        const itemSources = new Map();
        let attempted = 0;
        for (const uuid of settings.tables) {
            const custom = settings.tableSettings[uuid] ?? {};
            const table = await requireInventoryTable(uuid);
            const pool = await TableProfileDrawService.getDrawPool(table);
            const count = await this.roll(custom.rolls ?? settings.rolls);
            attempted += count;
            if (attempted > MAX_RESULTS) throw new Error("COMPENDIUM_CURATOR.InventoryLimitError");
            const total = pool.reduce((sum, entry) => sum + entry.weight, 0);
            if (!total) throw new Error("COMPENDIUM_CURATOR.InventoryEmptyTable");
            for (let i = 0; i < count; i++) {
                let value = Math.random() * total;
                const selected = pool.find(entry => (value -= entry.weight) < 0) ?? pool.at(-1);
                let selectedItem = itemSources.get(selected.uuid);
                if (!selectedItem) {
                    const item = await fromUuid(selected.uuid);
                    if (!isPhysicalItem(item))
                        throw new Error("COMPENDIUM_CURATOR.InventoryNonPhysical");
                    const { source } = ObjectOverrideResolver.resolveDocument(item);
                    selectedItem = { uuid: item.uuid, name: source.name, img: source.img, type: source.type };
                    itemSources.set(selected.uuid, selectedItem);
                }
                results.push({ ...selectedItem,
                    quantity: await this.roll(custom.quantity ?? settings.quantity) });
            }
        }
        return combineInventoryResults(results, settings.combine);
    }

    /** Only newly-created copies are changed. Existing inventory is never removed or merged. */
    static async apply(target, entries) {
        if (!canFillInventory(target)) throw new Error("COMPENDIUM_CURATOR.InventoryTargetError");
        if (!entries.length || entries.length > MAX_RESULTS) throw new Error("COMPENDIUM_CURATOR.InventoryLimitError");
        const container = target.documentName === "Item" ? target : undefined;
        const parent = container ? container.parent : target;
        const sources = [];
        for (const entry of entries) {
            if (!Number.isInteger(entry.quantity) || entry.quantity < 1 || entry.quantity > MAX_RESULTS * MAX_RESULTS)
                throw new Error("COMPENDIUM_CURATOR.InventoryFormulaError");
            const item = await fromUuid(entry.uuid);
            if (!isPhysicalItem(item))
                throw new Error("COMPENDIUM_CURATOR.InventoryNonPhysical");
            const data = await CONFIG.Item.documentClass.createWithContents([item], {
                container,
                transformAll: document => {
                    const source = ObjectOverrideResolver.resolveDocument(document).source;
                    // Detached copies must not have their quantity/container reapplied by import hooks.
                    source.flags ??= {};
                    source.flags[MODULE_ID] ??= {};
                    source.flags[MODULE_ID].objectOverrideDetached = true;
                    source._stats ??= {};
                    if (document.pack) source._stats.compendiumSource = document.uuid;
                    delete source.folder;
                    delete source.ownership;
                    return source;
                },
                transformFirst: source => {
                    source.system.quantity = entry.quantity;
                    return source;
                }
            });
            if (!data?.length) throw new Error("COMPENDIUM_CURATOR.InventoryTargetError");
            sources.push(...data);
            if (sources.length > 1000) throw new Error("COMPENDIUM_CURATOR.InventoryLimitError");
        }
        // Recheck permission after resolving all sources, before the single creation request.
        if (!canFillInventory(target) || await fromUuid(target.uuid) !== target)
            throw new Error("COMPENDIUM_CURATOR.InventoryTargetError");
        if (container?.folder && !parent) sources.forEach(source => source.folder = container.folder.id);
        return CONFIG.Item.documentClass.createDocuments(sources, { parent, keepId: true });
    }
}
