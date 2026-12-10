import assert from "node:assert/strict";
import test from "node:test";
import {
    buildDuplicateReviewSets,
    canCompareDuplicateRows,
    duplicateIdentityFor,
    duplicateDocumentRole,
    matchesDuplicateProfileFilter,
    summarizeDuplicateTranslations,
    duplicateProvenance,
    duplicateRowControl,
    duplicateReviewColumns,
    duplicateReviewExplanation,
    duplicateReviewFields,
    duplicateRulesKey,
    findPossibleDuplicateGroups,
    normalizeReorderedOriginalName,
    normalizeDuplicateExclusions,
    preferredReviewDuplicate
} from "../scripts/services/duplicate-review-service.js";

const makeRow = (uuid, originalName, {
    displayName = originalName,
    documentName = "Item",
    type = "consumable", packId = uuid, book = uuid, edition = "", rulesKey = ""
} = {}) => ({
    uuid,
    displayName,
    originalName,
    documentName, packId, book, edition, rulesKey,
    identity: `${documentName}|${type}|${originalName.toLowerCase()}`
});

test("review explains the actual match and difference without relying on descriptions", () => {
    const first = { originalName: "Potion", displayName: "Mezcla", type: "consumable", book: "A", fields: { price: [3, "gp"] }, rulesKey: "a" };
    const second = { originalName: "Mixture", displayName: "Mezcla", type: "loot", book: "B", fields: { price: [6, "gp"] }, rulesKey: "b" };
    assert.deepEqual(duplicateReviewExplanation([first, second]), { match: "Displayed", difference: "Type" });
    assert.deepEqual(duplicateReviewExplanation([first, { ...second, originalName: "potion", type: "consumable" }]),
        { match: "Original", difference: "Price" });
    assert.deepEqual(duplicateReviewExplanation([first, { ...first, originalName: "potion", rulesKey: "b" }]),
        { match: "Original", difference: "Rules" });
    assert.deepEqual(duplicateReviewExplanation([
        { ...first, originalName: "Poison, Basic" },
        { ...first, originalName: "Basic Poison", displayName: "Veneno", book: "" }
    ]), { match: "Reordered", difference: "Source" });
    assert.deepEqual(duplicateReviewExplanation([first, { ...first, book: "B" }]),
        { match: "Original", difference: "Uncertain" });
});

test("review aligns only changed fields, independent of source, edition, displayed translation or property order", () => {
    const item = (type, category, price, properties) => duplicateReviewFields({
        documentName: "Item", type, system: { type: { value: category }, rarity: "uncommon",
            price: { value: price, denomination: "gp" }, properties }
    });
    const old = { originalName: "Wind Fan", displayName: "Abanico del viento", edition: "2014", book: "SRD 5.1",
        fields: item("consumable", "trinket", 400, ["a", "b"]) };
    const modern = { originalName: "wind fan", displayName: "Wind Fan", edition: "2024", book: "SRD 5.2",
        fields: item("equipment", "wondrous", 400, ["b", "a"]) };
    assert.deepEqual(duplicateReviewColumns([old, modern]), ["type"]);
    assert.deepEqual(duplicateReviewColumns([old, { ...modern, fields: item("equipment", "wondrous", 500, ["b", "a"]) }]),
        ["type", "price"]);
    assert.deepEqual(duplicateReviewColumns([old, { ...modern, originalName: "Fan", fields: item("equipment", "wondrous", 500, ["b", "a"]) }]),
        ["originalName", "type", "price"]);
    assert.deepEqual(duplicateReviewColumns([{ fields: { price: [null, "gp"] } }, { fields: { price: [null, "sp"] } }]), []);
    assert.deepEqual(duplicateReviewColumns([{ fields: { price: [null, "gp"] } }, { fields: { price: [0, "gp"] } }]), ["price"]);
});

test("review omits unused zero armor, range and damage but retains real protection", () => {
    const make = system => ({ fields: duplicateReviewFields({ documentName: "Item", type: "equipment", system }) });
    const empty = make({});
    const zero = make({ armor: { value: 0 }, range: { value: 0, long: 0 },
        damage: { base: { number: 0, denomination: 0, bonus: "0" } } });
    assert.deepEqual(duplicateReviewColumns([empty, zero]), []);
    assert.deepEqual(duplicateReviewColumns([empty, make({ armor: { value: 12, dex: 0 } })]), ["armor"]);
});

test("matches different originals with the same visible localization, across item subtypes", () => {
    const phb = makeRow("phb", "Poison, Basic", { displayName: "Veneno básico", type: "potion" });
    const srd = makeRow("srd", "Basic Poison", { displayName: "Veneno básico", type: "injury" });
    const other = makeRow("other", "Unrelated item");
    assert.deepEqual(findPossibleDuplicateGroups([phb, srd, other]), [["phb", "srd"]]);
});

test("matches reordered originals even when their displayed translations differ", () => {
    const a = makeRow("a", "Poison, Basic", { displayName: "Veneno básico" });
    const b = makeRow("b", "Basic Poison", { displayName: "Veneno inicial" });
    assert.deepEqual(findPossibleDuplicateGroups([a, b]), [["a", "b"]]);
    assert.equal(normalizeReorderedOriginalName("  Poison , Basic "), "basic poison");
    assert.equal(normalizeReorderedOriginalName("Poison, Basic, Strong"), "poison, basic, strong");
});

test("does not report exact-only groups, disparate document classes or merely similar names", () => {
    const a = makeRow("a", "Basic Poison", { displayName: "Veneno básico" });
    const b = makeRow("b", "Basic Poison", { displayName: "Veneno inicial" });
    const c = makeRow("c", "Basic Poison", { displayName: "Veneno básico", documentName: "Actor" });
    const d = makeRow("d", "Advanced Poison");
    assert.deepEqual(findPossibleDuplicateGroups([a, b, c, d]), []);
});

test("keeps clusters unique if visible names and originals overlap", () => {
    const a = makeRow("a", "Poison, Basic", { displayName: "Veneno básico" });
    const b = makeRow("b", "Basic Poison", { displayName: "Veneno inicial" });
    const c = makeRow("c", "Beginner's Venom", { displayName: "Veneno básico" });
    const d = makeRow("d", "Sapphire");
    const e = makeRow("e", "Azure Gem", { displayName: "Sapphire" });
    assert.deepEqual(findPossibleDuplicateGroups([a, b, c, d, e, c]), [["a", "c"], ["a", "b"], ["d", "e"]]);
});

test("only suggests a source with unambiguous explicitly configured priority", () => {
    const source = uuid => ({ phb1: "phb", phb2: "phb", srd1: "srd" })[uuid];
    const order = ["phb", "srd"];
    assert.equal(preferredReviewDuplicate(["srd1", "phb1"], source, order), "phb1");
    assert.equal(preferredReviewDuplicate(["srd1", "phb1", "phb2"], source, order), null);
    assert.equal(preferredReviewDuplicate(["srd1", "phb1"], source, []), null);
    assert.equal(preferredReviewDuplicate(["unknown", "srd1"], source, ["phb"]), null);
});

test("never groups entries from the same compendium or source", () => {
    const normal = makeRow("staff", "Quarterstaff", { packId: "phb.gear", book: "PHB" });
    const arcane = makeRow("focus", "Quarterstaff", { packId: "phb.gear", book: "PHB" });
    const imported = makeRow("imported", "Quarterstaff", { packId: "world.phb-items", book: "PHB" });
    assert.deepEqual(buildDuplicateReviewSets([normal, arcane, imported]), {
        duplicateUuids: new Set(), possibleGroups: []
    });
});

test("does not rejoin two same-source entries through a third one", () => {
    const rows = [
        makeRow("a", "Staff", { packId: "pack.a", book: "same" }),
        makeRow("b", "Staff", { packId: "pack.b", book: "same" }),
        makeRow("c", "Staff", { packId: "pack.c", book: "other" })
    ];
    const result = buildDuplicateReviewSets(rows);
    assert.deepEqual(result.duplicateUuids, new Set());
    assert.deepEqual(result.possibleGroups, [["a", "c"], ["b", "c"]]);
});

test("takes the book and rules edition rather than importer name as source", () => {
    const p = (pack, rules) => duplicateProvenance({ pack, system: { source: { book: "MM", rules } } }, "", "world");
    const a = { ...p("world.monsters14", "2014"), documentName: "Actor" };
    const b = { ...p("world.monsters24", "2024"), documentName: "Actor" };
    assert.equal(canCompareDuplicateRows(a, b), true);
    assert.equal(canCompareDuplicateRows(a, { ...b, edition: "" }), false);
});
test("mechanical differences and unknown world provenance require review", () => {
    const a = makeRow("a", "Quarterstaff", { rulesKey: duplicateRulesKey({ documentName: "Item",
        system: { price: { value: 2, denomination: "sp" }, weight: { value: 4 } } }) });
    const b = makeRow("b", "Quarterstaff", { rulesKey: duplicateRulesKey({ documentName: "Item",
        system: { price: { value: 5, denomination: "gp" }, weight: { value: 4 } } }) });
    assert.deepEqual(buildDuplicateReviewSets([a, b]).possibleGroups, [["a", "b"]]);
    assert.deepEqual(buildDuplicateReviewSets([a, { ...b, rulesKey: a.rulesKey, book: "" }]).possibleGroups, [["a", "b"]]);
    assert.deepEqual([...buildDuplicateReviewSets([a, { ...b, rulesKey: a.rulesKey }]).duplicateUuids], ["a", "b"]);
});

test("Portable Hole and the Playing Cards naming variants match across editions", () => {
    const row = (uuid, original, type, ability, book) => {
        const document = { documentName: "Item", type, system: { ability, source: { book } } };
        return { ...makeRow(uuid, original, { type, book }),
            identity: duplicateIdentityFor(document, original), rulesKey: duplicateRulesKey(document, original) };
    };
    const hole = [row("srd-hole", "Portable Hole", "consumable", "", "SRD 5.1"),
        row("dmg-hole", "Portable Hole", "equipment", "", "DMG 2024")];
    const cards = [row("srd-cards", "Playing Cards Set", "tool", "dex", "SRD 5.1"),
        row("phb-cards", "Playing Cards", "tool", "wis", "PHB 2024")];
    assert.deepEqual([...buildDuplicateReviewSets([...hole, ...cards]).duplicateUuids],
        ["srd-hole", "dmg-hole", "srd-cards", "phb-cards"]);
    assert.equal(buildDuplicateReviewSets([hole[0], { ...hole[1], book: "SRD 5.1" }]).duplicateUuids.size, 0);
    assert.deepEqual(buildDuplicateReviewSets([hole[0], { ...hole[1], packId: hole[0].packId }]).possibleGroups, []);
});

test("uses a known pack source to exclude a copy that has no book metadata", () => {
    const s = { documentName: "Item", book: "PHB", packId: "phb.a", fallbackSource: "dnd-players-handbook" };
    const t = { ...s, packId: "phb.b", book: "" };
    assert.equal(canCompareDuplicateRows(s, t), false);
    assert.equal(canCompareDuplicateRows(s, { ...t, book: "DMG" }), true);
});

test("review rows never expose the same selection control as confirmed rows", () => {
    assert.equal(duplicateRowControl({ curating: true, reviewing: true, visible: true }), "review");
    assert.equal(duplicateRowControl({ curating: true, reviewing: true, visible: true, hidden: true }), null);
    assert.equal(duplicateRowControl({ curating: true, reviewing: true, visible: false }), null);
    assert.equal(duplicateRowControl({ curating: true, reviewing: false, visible: true }), "checkbox");
    assert.equal(duplicateRowControl({ curating: false, reviewing: true, visible: true }), null);
});

test("an excluded comparison does not hide unrelated matches", () => {
    const rows = [makeRow("a", "Staff"), makeRow("b", "Staff", { rulesKey: "arcane" }), makeRow("c", "Staff")];
    const exclusions = [["b", "a"], [" b ", "c"], ["a", "b"], ["a", "a"], ["bad"]];
    assert.deepEqual(normalizeDuplicateExclusions(exclusions), [["a", "b"], ["b", "c"]]);
    const result = buildDuplicateReviewSets(rows, exclusions);
    assert.deepEqual([...result.duplicateUuids], ["a", "c"]);
    assert.deepEqual(result.possibleGroups, []);
});

test("an excluded pair cannot return via a third entry or automatic priority", () => {
    const rows = ["a", "b", "c"].map(uuid => makeRow(uuid, "Staff"));
    const result = buildDuplicateReviewSets(rows, [["a", "b"]]);
    assert.deepEqual([...result.duplicateUuids], []);
    assert.deepEqual(result.possibleGroups, [["a", "c"], ["b", "c"]]);
    assert.deepEqual([...buildDuplicateReviewSets(rows).duplicateUuids], ["a", "b", "c"]);
});

const classified=(uuid, original, displayName, { pack, type, subtype, book, edition = "2024" }) => {
    const doc = { documentName: "Item", pack, type, system: { type: { value: subtype }, source: { rules: edition, book } } };
    return { uuid, documentName: "Item", originalName: original, displayName,
        ...duplicateProvenance(doc, uuid), identity: duplicateIdentityFor(doc, original, uuid),
        rulesKey: duplicateRulesKey(doc, original) };
};

test("separates siege items, portable gear and creature attacks without name exceptions", () => {
    const siege=classified("siege", "Ram", "Ariete", { pack:"dmg.equipment", type:"weapon", subtype:"siege", book:"DMG" });
    const portable=classified("portable", "Ram, Portable", "Ariete portátil", { pack:"phb.equipment", type:"loot", subtype:"gear", book:"PHB" });
    const legacy=classified("legacy", "Portable Ram", "Ariete portátil", { pack:"old.items", type:"consumable", subtype:"trinket", book:"SRD", edition:"2014" });
    const attackA=classified("attack-a", "Ram", "Embestir", { pack:"dnd-monster-manual.features", type:"weapon", subtype:"natural", book:"MM" });
    const attackB=classified("attack-b", "Ram", "Topetazo", { pack:"dnd5e.monsterfeatures24", type:"weapon", subtype:"natural", book:"SRD" });
    const otherGear=classified("gear", "Ram", "Ariete", { pack:"third.gear", type:"loot", subtype:"gear", book:"Third" });
    const sameNameWeapon=classified("weapon", "Ram", "Ariete", { pack:"extra.weapons", type:"weapon", subtype:"martialM", book:"Extra" });
    const result=buildDuplicateReviewSets([siege,portable,legacy,attackA,attackB,otherGear,sameNameWeapon]);
    assert.deepEqual(result.duplicateUuids,new Set());
    assert.deepEqual(result.possibleGroups,[["portable","legacy"]]);
    assert.equal(attackA.identity,null); assert.equal(attackB.identity,null);
    assert.notEqual(siege.identity,sameNameWeapon.identity);
});

test("excludes creature attack templates even when based on an ordinary weapon", () => {
    const bow=classified("attack", "Necrotic Bow", "Arco necrótico", {pack:"dnd5e.monsterfeatures24", type:"weapon", subtype:"martialR", book:"SRD"});
    const genuine=classified("item", "Necrotic Bow", "Arco necrótico", {pack:"homebrew.equipment", type:"weapon", subtype:"martialR", book:"Homebrew"});
    assert.equal(bow.identity,null);
    assert.ok(genuine.identity);
    assert.deepEqual(buildDuplicateReviewSets([bow,genuine]),{duplicateUuids:new Set(),possibleGroups:[]});
    assert.equal(duplicateDocumentRole({ documentName:"Item", type:"feat", parent:{documentName:"Actor"} }),"actor-attack");
});

test("counts different titles and an untranslated title separately without using unconfirmed contenders", () => {
    const entity={identity:"actor:shambling mound", originalName:"Shambling Mound"};
    const rows=[
        {...entity,uuid:"a",displayName:"Broza movediza",translatedName:"Broza movediza"},
        {...entity,uuid:"b",displayName:"  BROZA  Movediza ",translatedName:"  BROZA  Movediza "},
        {...entity,uuid:"c",displayName:"Montículo reptante",translatedName:"Montículo reptante"},
        {...entity,uuid:"d",displayName:"Shambling Mound"},
        {...entity,uuid:"e",displayName:"Imported variant"}
    ];
    assert.deepEqual(summarizeDuplicateTranslations(rows,new Set(["a","b"])),{different:new Set(),original:new Set()});
    assert.deepEqual(summarizeDuplicateTranslations(rows,new Set(["a","c"])),{different:new Set(["a","c"]),original:new Set()});
    assert.deepEqual(summarizeDuplicateTranslations(rows,new Set(["a","d"])),{different:new Set(),original:new Set(["a","d"])});
    assert.deepEqual(summarizeDuplicateTranslations(rows,new Set(["a","e"])),{different:new Set(),original:new Set()});
    assert.deepEqual(summarizeDuplicateTranslations([{...rows[0],role:"actor-attack"},rows[2]], new Set(["a","c"])),{different:new Set(),original:new Set()});
});

test("duplicates and translation checks compare only copies allowed by the active visibility filter", () => {
    const rows = [
        {...makeRow("a","Shambling Mound"),displayName:"Broza movediza",translatedName:"Broza movediza",hidden:false},
        {...makeRow("b","Shambling Mound"),displayName:"Montículo reptante",translatedName:"Montículo reptante",hidden:true}
    ];
    for (const [mode, ids, expected] of [[-1,["a"],[]],[0,["a","b"],["a","b"]],[1,["b"],[]]]) {
        const candidates=rows.filter(row=>matchesDuplicateProfileFilter(row.hidden,mode));
        assert.deepEqual(candidates.map(row=>row.uuid),ids);
        const confirmed=buildDuplicateReviewSets(candidates).duplicateUuids;
        assert.deepEqual([...confirmed],expected);
        assert.deepEqual([...summarizeDuplicateTranslations(candidates,confirmed).different],expected);
    }
});
