import assert from "node:assert/strict";
import test from "node:test";
import { formatObjectCount } from "../scripts/ui/object-count-label.js";

test("object count uses singular only for one item in both languages", () => {
    const previousGame = globalThis.game;
    try {
        for (const [language, one, many] of [
            ["es", "1 objeto", "2 objetos"],
            ["en", "1 object", "2 objects"]
        ]) {
            globalThis.game = { i18n: { format(key, { count }) {
                const suffix = key.endsWith("One")
                    ? language === "es" ? "objeto" : "object"
                    : language === "es" ? "objetos" : "objects";
                return `${count} ${suffix}`;
            } } };
            assert.equal(formatObjectCount(1), one);
            assert.equal(formatObjectCount(2), many);
            assert.equal(formatObjectCount(0), `0 ${language === "es" ? "objetos" : "objects"}`);
        }
    }
    finally { globalThis.game = previousGame; }
});
