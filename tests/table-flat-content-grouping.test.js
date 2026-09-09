import assert from "node:assert/strict";
import test from "node:test";

globalThis.foundry = {
    utils: {
        deepClone: structuredClone,
        equals: (left, right) =>
            JSON.stringify(left) === JSON.stringify(right),
        escapeHTML: value => String(value ?? "")
    }
};
globalThis.game = {
    user: {
        can: () => true
    },
    i18n: {
        lang: "en",
        has: () => false,
        localize: key => key,
        format: (key, data) => `${key}:${data.count ?? ""}`
    },
    packs: new Map(),
    settings: {
        get: () => ({ overrides: {} })
    }
};
globalThis.CONFIG = {
    Item: {
        typeLabels: {
            consumable: "Consumable",
            weapon: "Weapon"
        }
    },
    Actor: { typeLabels: {} },
    DND5E: {
        itemTypes: {},
        currencies: {
            gp: { conversion: 1 }
        }
    }
};

const documents = {
    "Item.weapon": {
        uuid: "Item.weapon",
        name: "Sword",
        documentName: "Item",
        type: "weapon",
        system: {
            price: { value: 10, denomination: "gp" },
            rarity: "common"
        }
    },
    "Item.consumable": {
        uuid: "Item.consumable",
        name: "Potion",
        documentName: "Item",
        type: "consumable",
        system: {
            price: { value: 5, denomination: "gp" },
            rarity: "common"
        }
    }
};

globalThis.fromUuidSync = uuid => documents[uuid] ?? null;

const {
    buildDirectContentGenerationSources
} = await import(
    "../scripts/services/table-manager-direct-content-editor-service.js"
);
const {
    TableProfileService
} = await import(
    "../scripts/services/table-profile-service.js"
);

function profile() {
    return {
        id: "flat-table",
        version: 2,
        type: "content",
        filterGroupIds: ["category"],
        directUuids: [],
        manualExcludes: [],
        itemRules: {},
        contentLayout: {
            mode: "direct",
            localMode: "flat",
            sources: {}
        },
        distribution: {
            grouped: {
                grouping: { criterion: "rarity" }
            }
        }
    };
}

test("flat All content defaults to one ungrouped branch", async t => {
    t.mock.method(
        TableProfileService,
        "resolveLocalContentSources",
        async () => ({
            sources: [{
                kind: "category",
                id: "category",
                name: "Gear",
                manualUuids: [],
                candidates: [
                    { uuid: "Item.weapon" },
                    { uuid: "Item.consumable" }
                ]
            }]
        })
    );

    const [source] = await buildDirectContentGenerationSources(
        profile(),
        {}
    );

    assert.equal(source.key, "all");
    assert.equal(source.criterion, "none");
    assert.equal(source.lockedFlat, undefined);
    assert.deepEqual(
        source.groups.map(group => group.key),
        ["all"]
    );
});

test("flat All content honors its persisted grouping criterion", async t => {
    t.mock.method(
        TableProfileService,
        "resolveLocalContentSources",
        async () => ({
            sources: [{
                kind: "category",
                id: "category",
                name: "Gear",
                manualUuids: [],
                candidates: [
                    { uuid: "Item.weapon" },
                    { uuid: "Item.consumable" }
                ]
            }]
        })
    );
    const grouped = profile();
    grouped.contentLayout.sources.all = {
        criterion: "type"
    };

    const [source] = await buildDirectContentGenerationSources(
        grouped,
        {}
    );

    assert.equal(source.criterion, "type");
    assert.deepEqual(
        source.groups.map(group => group.key),
        ["consumable", "weapon"]
    );
    assert.deepEqual(
        source.groups.map(group => group.entries[0].uuid),
        ["Item.consumable", "Item.weapon"]
    );
});
