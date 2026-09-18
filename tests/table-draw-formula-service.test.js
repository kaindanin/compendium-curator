import assert from "node:assert/strict";
import test from "node:test";
import {
    evaluateDrawCount,
    normalizeDrawCount,
    validateDrawCount
} from "../scripts/services/table-draw-formula-service.js";

test("draw counts accept positive integers and bounded simple dice", () => {
    assert.equal(normalizeDrawCount(12), "12");
    assert.equal(normalizeDrawCount("4D6+2"), "4d6+2");
    assert.equal(normalizeDrawCount("0"), "1");
    assert.equal(normalizeDrawCount("1d6; delete"), "1");
    assert.equal(normalizeDrawCount("101d6"), "1");
});

test("strict draw input never silently substitutes invalid user input", async () => {
    for (const value of ["", "abc", "110", "0", "1d6-1", "101d6", "1d1001", "@level", "1d6+9999999999999999999"])
        assert.throws(() => validateDrawCount(value), /DrawCountInvalid/);
    assert.equal(validateDrawCount("2d6 + 1"), "2d6+1");
    assert.equal(validateDrawCount("4D6"), "4d6");
    assert.equal(validateDrawCount("100"), "100");
    assert.equal(normalizeDrawCount(110), "100", "legacy normalization remains compatible");
    await assert.rejects(evaluateDrawCount("abc"), /DrawCountInvalid/);
});

test("draw evaluation uses the current async Roll API without removed options", async () => {
    class Roll {
        constructor(formula) { assert.equal(formula, "2d6+1"); }
        async evaluate(...args) { assert.deepEqual(args, []); return { total: 8 }; }
    }
    assert.equal(await evaluateDrawCount("2d6 + 1", { RollClass: Roll }), 8);
});

test("draw counts evaluate dice safely and cap the requested results", async () => {
    assert.equal(await evaluateDrawCount("4d6", { RollClass: null, random: () => 0 }), 4);
    assert.equal(await evaluateDrawCount("4d6+2", { RollClass: null, random: () => .999 }), 26);
    assert.equal(await evaluateDrawCount("99d1000", { RollClass: null, random: () => .999 }), 100);
});
