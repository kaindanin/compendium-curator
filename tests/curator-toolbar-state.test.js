import assert from "node:assert/strict";
import test from "node:test";

import { duplicateToolbarState, supportsTranslationReview } from "../scripts/ui/curator-toolbar-state.js";

test("shows all three duplicate actions in Spanish only after activating both modes", () => {
    const options = { locale: "es-ES", ready: true };
    for (const [curatorActive, duplicatesActive] of [[false, false], [true, false], [false, true]]) {
        assert.deepEqual(duplicateToolbarState({ ...options, curatorActive, duplicatesActive }), {
            actionsVisible: false, translationsVisible: false, actionsDisabled: true
        });
    }
    assert.deepEqual(duplicateToolbarState({ ...options, curatorActive: true, duplicatesActive: true }), {
        actionsVisible: true, translationsVisible: true, actionsDisabled: false
    });
});

test("hides translations without changing priority actions in English variants", () => {
    for (const locale of [undefined, "", "EN", "en-GB", "en_US"]) {
        assert.equal(supportsTranslationReview(locale), false);
        assert.deepEqual(duplicateToolbarState({ locale, curatorActive: true, duplicatesActive: true, ready: true }), {
            actionsVisible: true, translationsVisible: false, actionsDisabled: false
        });
    }
    assert.equal(supportsTranslationReview("fr-CA"), true);
});

test("keeps actions visible but disabled while scanning or while the table manager is locked", () => {
    const options = { curatorActive: true, duplicatesActive: true, locale: "es" };
    for (const state of [{ready: false}, {ready: true, busy: true}, {ready: true, locked: true}]) {
        assert.deepEqual(duplicateToolbarState({ ...options, ...state }), {
            actionsVisible: true, translationsVisible: true, actionsDisabled: true
        });
    }
});
