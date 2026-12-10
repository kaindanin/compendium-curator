/** Review heuristics. Nothing in this module changes the exact duplicate identity. */
export function normalizePossibleDuplicateName(name) {
    return String(name ?? "")
        .normalize("NFKC")
        .trim()
        .replace(/\s+/gu, " ")
        .toLocaleLowerCase("en");
}

export function normalizeReorderedOriginalName(name) {
    const normalized = normalizePossibleDuplicateName(name);
    const parts = normalized.split(",").map(part => part.trim());

    // Catalogue names may invert a short qualifier (e.g. "Poison, Basic").
    // Don't guess at compounds with several comma-separated qualifiers.
    return parts.length === 2 && parts.every(Boolean)
        ? `${parts[1]} ${parts[0]}`
        : normalized;
}

const keyPart = value => String(value ?? "").trim().normalize("NFKC").toLowerCase();

export function duplicateDocumentRole(document, uuid = "") {
    if (document.documentName !== "Item") return "";
    const type = keyPart(document.type);
    const subtype = keyPart(document.system?.type?.value ?? document.system?.weaponType);
    const pack = keyPart(document.pack || document.compendium?.collection ||
        String(uuid).split(".").slice(1, 3).join("."));
    // Actor-owned items and attack templates are not reusable loot entries.
    if (document.parent?.documentName === "Actor" || (type === "weapon" &&
        (subtype === "natural" || /\.(?:monsterfeatures|monsterfeatures24)$/u.test(pack) ||
            pack === "dnd-monster-manual.features"))) return "actor-attack";
    if (subtype === "siege") return "siege";
    if (type === "weapon") return "weapon";
    if (["equipment", "loot", "consumable", "tool", "container", "backpack"].includes(type)) return "gear";
    return type;
}

export function duplicateProvenance(document, uuid, fallbackSource = "") {
    const parts = String(uuid ?? "").split(".");
    const packId = keyPart(document.pack || (parts[0] === "Compendium" ? parts.slice(1, 3).join(".") : ""));
    const source = document.system?.source ?? {};
    // Free-text notes describe the document. Use only its structured source fields.
    const book = keyPart(source.book || source.custom || document.flags?.plutonium?.source);
    return { packId, book, edition: keyPart(source.rules || source.edition),
        role: duplicateDocumentRole(document, uuid),
        fallbackSource: !packId.startsWith("world.") ? keyPart(fallbackSource) : "" };
}

export function canCompareDuplicateRows(a, b) {
    if (!a.packId || !b.packId || a.packId === b.packId || a.documentName !== b.documentName) return false;
    if (a.role === "actor-attack" || b.role === "actor-attack") return false;
    if (a.role && b.role && a.role !== b.role) return false;
    if (a.book && b.book) {
        return a.book !== b.book || Boolean(a.edition && b.edition && a.edition !== b.edition);
    }
    return !(a.fallbackSource && a.fallbackSource === b.fallbackSource);
}

const EDITION_FAMILIES = new Map([
    ["portable hole", "portable hole"],
    ["playing cards", "playing card set"],
    ["playing card set", "playing card set"],
    ["playing cards set", "playing card set"]
]);

function editionFamily(document, originalName) {
    return document.documentName === "Item" ? EDITION_FAMILIES.get(normalizePossibleDuplicateName(originalName)) : undefined;
}

export function duplicateIdentityFor(document, originalName, uuid) {
    const role = duplicateDocumentRole(document, uuid);
    if (role === "actor-attack") return null;
    const original = normalizePossibleDuplicateName(originalName);
    if (!original) return null;
    const family = editionFamily(document, original);
    return JSON.stringify([document.documentName, family ? "edition-family" : document.type ?? "", family ?? original, role]);
}

/** Fixed attributes only, never translated or free-text descriptions. */
function duplicateItemFields(document) {
    const s = document.system ?? {};
    const props = Array.isArray(s.properties) || s.properties instanceof Set ? [...s.properties].sort() : [];
    const damage = s.damage?.base ?? {};
    const types = Array.isArray(damage.types) || damage.types instanceof Set ? [...damage.types].sort() : [];
    return {
        type: [s.type?.value ?? null, s.type?.subtype ?? null],
        baseItem: s.type?.baseItem ?? null,
        rarity: s.rarity ?? null,
        level: s.level ?? null,
        school: s.school ?? null,
        properties: props,
        damage: [damage.number ?? null, damage.denomination ?? null, damage.bonus ?? null, types],
        weight: [s.weight?.value ?? null, s.weight?.units ?? null],
        price: [s.price?.value ?? null, s.price?.denomination ?? null],
        armor: [s.armor?.value ?? null, s.armor?.dex ?? null],
        range: [s.range?.value ?? null, s.range?.long ?? null]
    };
}

export function duplicateRulesKey(document, originalName) {
    if (document.documentName !== "Item") return "";
    // These are verified naming/reclassification changes between editions,
    // not a general permission to merge items by their translated names.
    const family = editionFamily(document, originalName);
    if (family) return JSON.stringify(["edition-family", family]);
    const { type, baseItem, rarity, level, school, properties, damage, weight, price, armor, range } =
        duplicateItemFields(document);
    return JSON.stringify([type[0], baseItem, type[1], rarity, level, school, properties,
        ...damage, ...weight, ...price, ...armor, ...range]);
}

export function duplicateReviewFields(document) {
    if (document.documentName !== "Item") return {};
    const { type, ...fields } = duplicateItemFields(document);
    // Foundry editions can serialize unused fields as zero or as null.
    // Keep this normalization in the display only, not in duplicate detection.
    const [armor, dexCap] = fields.armor;
    if (!armor && !dexCap) fields.armor = null;
    if (!fields.range.some(Boolean)) fields.range = null;
    const [dice, sides, bonus, damageTypes] = fields.damage;
    const hasBonus = !/^(?:[+-]?0(?:\.0+)?)?$/u.test(String(bonus ?? "").trim());
    if (!(dice && sides) && !hasBonus && !damageTypes.length) fields.damage = null;
    // Show the subtype as well as document type; neither is the compendium name.
    return { type: [document.type ?? null, ...type], ...fields };
}

export function duplicateReviewColumns(rows) {
    const keyOf = (row, field) => {
        if (field === "originalName") return normalizePossibleDuplicateName(row.originalName);
        const value = row.fields?.[field];
        if (field === "weight" || field === "price") return value?.[0] == null ? null : value;
        if (field === "rarity" || field === "school" || field === "baseItem") return value || null;
        return value ?? null;
    };
    const keys = ["originalName", "type", "baseItem", "rarity", "level", "school",
        "properties", "damage", "weight", "price", "armor", "range"];
    return keys.filter(field => new Set(rows.map(row => JSON.stringify(keyOf(row, field)))).size > 1);
}

function comparisonBuckets(rows) {
    const buckets = new Map();
    for (const row of rows) {
        for (const [kind, name] of [
            ["display", normalizePossibleDuplicateName(row.displayName)],
            ["original", normalizeReorderedOriginalName(row.originalName)]
        ]) {
            if (!name) continue;
            const key = JSON.stringify([kind, row.documentName, name]);
            if (!buckets.has(key)) buckets.set(key, []);
            buckets.get(key).push(row);
        }
    }
    return buckets;
}

function allPairs(rows, compare) {
    return rows.every((a, i) => rows.slice(i + 1).every(b => compare(a, b)));
}

export function normalizeDuplicateExclusions(pairs) {
    if (!Array.isArray(pairs)) return [];
    const result = new Map();
    for (const pair of pairs) {
        if (!Array.isArray(pair) || pair.length !== 2 ||
            pair.some(uuid => typeof uuid !== "string" || !uuid.trim())) continue;
        const ids = pair.map(uuid => uuid.trim()).sort();
        if (ids[0] !== ids[1]) result.set(JSON.stringify(ids), ids);
    }
    return [...result.values()];
}

export function matchesDuplicateProfileFilter(hidden, mode) {
    return mode === 1 ? Boolean(hidden) : mode === -1 ? !hidden : true;
}

export function duplicateRowControl({ curating, reviewing, visible, hidden = false }) {
    if (!curating) return null;
    if (!reviewing) return "checkbox";
    return visible && !hidden ? "review" : null;
}

export function buildDuplicateReviewSets(input, exclusions = []) {
    const excluded = new Set(normalizeDuplicateExclusions(exclusions).map(pair => JSON.stringify(pair)));
    const allowed = (a, b) => canCompareDuplicateRows(a, b) &&
        (!excluded.size || !excluded.has(JSON.stringify([a.uuid, b.uuid].sort())));
    const rows = [...new Map(input.filter(r => r.uuid && r.documentName && r.identity &&
        r.role !== "actor-attack").map(r => [r.uuid, r])).values()];
    const byIdentity = new Map();
    for (const row of rows) {
        if (!byIdentity.has(row.identity)) byIdentity.set(row.identity, []);
        byIdentity.get(row.identity).push(row);
    }
    const duplicateUuids = new Set();
    for (const identityGroup of byIdentity.values()) {
        // Removing a fully excluded copy must not downgrade unrelated matches.
        const group = excluded.size ? identityGroup.filter(row =>
            identityGroup.some(other => other !== row && allowed(row, other))) : identityGroup;
        // Do not let A and B be merged indirectly through C if A and B share a source.
        // Missing provenance is never sufficient to select an entry automatically.
        if (group.length > 1 && group.every(r => r.book || r.fallbackSource) &&
            allPairs(group, (a, b) => allowed(a, b) && a.rulesKey === b.rulesKey)) {
            for (const row of group) duplicateUuids.add(row.uuid);
        }
    }
    const suggested = new Map();
    const isCandidate = (a, b) => allowed(a, b) &&
        (a.identity !== b.identity || !(duplicateUuids.has(a.uuid) && duplicateUuids.has(b.uuid)));
    for (const bucket of comparisonBuckets(rows).values()) {
        for (let i = 0; i < bucket.length; i++) {
            for (const b of bucket.slice(i + 1)) {
                const a = bucket[i];
                if (!isCandidate(a, b)) continue;
                // Build only groups in which each pair crosses provenance. Other
                // eligible pairs remain separate review choices.
                const collection = [a, b];
                for (const row of bucket) {
                    if (!collection.includes(row) && collection.every(member => isCandidate(member, row))) collection.push(row);
                }
                const group = collection.map(row => row.uuid);
                const key = JSON.stringify([...group].sort());
                if (!suggested.has(key)) suggested.set(key, group);
            }
        }
    }
    return { duplicateUuids, possibleGroups: [...suggested.values()] };
}

export function findPossibleDuplicateGroups(entries, exclusions) {
    return buildDuplicateReviewSets(entries, exclusions).possibleGroups;
}

/** Describe the actual similarities and differences in a review group. */
export function duplicateReviewExplanation(rows) {
    const sameName = getName => {
        const names = rows.map(getName);
        return names.length > 1 && names.every(name => name && name === names[0]);
    };
    const differs = getValue => new Set(rows.map(getValue)).size > 1;
    const match = sameName(row => normalizePossibleDuplicateName(row.originalName)) ? "Original" :
        sameName(row => normalizePossibleDuplicateName(row.displayName)) ? "Displayed" :
        sameName(row => normalizeReorderedOriginalName(row.originalName)) ? "Reordered" : "Possible";
    const columns = duplicateReviewColumns(rows);
    const difference = columns.includes("type") || differs(row => row.type) ? "Type" :
        columns.includes("price") ? "Price" :
        differs(row => row.rulesKey) ? "Rules" :
        rows.some(row => !row.book && !row.fallbackSource) ? "Source" : "Uncertain";
    return { match, difference };
}

/** A preference label is useful only when one ranked UUID clearly wins. */
export function preferredReviewDuplicate(group, getSourceId, orderedSourceIds) {
    const ranks = new Map(orderedSourceIds.map((id, rank) => [id, rank]));
    let winner = null;
    let bestRank = Infinity;
    for (const uuid of group) {
        const rank = ranks.get(getSourceId(uuid));
        if (rank === undefined) continue;
        if (rank < bestRank) {
            bestRank = rank;
            winner = uuid;
        } else if (rank === bestRank) {
            winner = null;
        }
    }
    return winner;
}

// Only confirmed duplicates are eligible; similarity of translated names never creates an identity.
export function summarizeDuplicateTranslations(rows, confirmedUuids) {
    const groups = new Map();
    for (const row of rows) {
        if (!confirmedUuids.has(row.uuid) || !row.identity || row.role === "actor-attack") continue;
        if (!groups.has(row.identity)) groups.set(row.identity, []);
        groups.get(row.identity).push(row);
    }
    const different = new Set(), original = new Set();
    for (const group of groups.values()) {
        const translations = new Set(group.map(row => normalizePossibleDuplicateName(row.translatedName)).filter(Boolean));
        const originals = group.some(row => {
            const name = normalizePossibleDuplicateName(row.originalName);
            return !row.translatedName && name && name === normalizePossibleDuplicateName(row.displayName);
        });
        if (translations.size > 1) for (const row of group) different.add(row.uuid);
        if (translations.size && originals) for (const row of group) original.add(row.uuid);
    }
    return { different, original };
}
