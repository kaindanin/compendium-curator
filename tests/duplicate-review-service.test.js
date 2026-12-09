import assert from "node:assert/strict";
import test from "node:test";
import {
    findPossibleDuplicateGroups,
    normalizeReorderedOriginalName,
    preferredReviewDuplicate
} from "../scripts/services/duplicate-review-service.js";

const makeRow = (uuid, originalName, {
    displayName = originalName,
    documentName = "Item",
    type = "consumable"
} = {}) => ({
    uuid,
    displayName,
    originalName,
    documentName,
    identity: `${documentName}|${type}|${originalName.toLowerCase()}`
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
    assert.deepEqual(findPossibleDuplicateGroups([a, b, c, d, e, c]), [["a", "b", "c"], ["d", "e"]]);
});

test("only suggests a source with unambiguous explicitly configured priority", () => {
    const source = uuid => ({ phb1: "phb", phb2: "phb", srd1: "srd" })[uuid];
    const order = ["phb", "srd"];
    assert.equal(preferredReviewDuplicate(["srd1", "phb1"], source, order), "phb1");
    assert.equal(preferredReviewDuplicate(["srd1", "phb1", "phb2"], source, order), null);
    assert.equal(preferredReviewDuplicate(["srd1", "phb1"], source, []), null);
    assert.equal(preferredReviewDuplicate(["unknown", "srd1"], source, ["phb"]), null);
});
