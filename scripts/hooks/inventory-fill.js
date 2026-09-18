import { InventoryFillApplication } from "../applications/inventory-fill-application.js";
import { canFillInventory, INVENTORY_PROFILES_SETTING, INVENTORY_DEFAULT_SETTING, INVENTORY_PREVIEW_SETTING } from "../services/inventory-fill-service.js";
import { startInventoryFill } from "../services/inventory-fill-workflow.js";
import { MODULE_ID } from "../settings.js";

const label = "COMPENDIUM_CURATOR.InventoryFill";
function open(target) {
    return startInventoryFill(target);
}

function controlledTargets(anchor) {
    const targets = (globalThis.canvas?.tokens?.controlled ?? [])
        .map(token => token.actor)
        .filter(canFillInventory);
    if (canFillInventory(anchor) && !targets.some(target => target.uuid === anchor.uuid))
        targets.push(anchor);
    return targets;
}
function entry(target) {
    return { name: label, icon: '<i class="fas fa-box-open"></i>', group: MODULE_ID,
        condition: () => canFillInventory(target), callback: () => open(target) };
}

export function registerInventoryFill() {
    game.settings.register(MODULE_ID, INVENTORY_PROFILES_SETTING, {
        scope: "world", config: false, type: Object, default: {}
    });
    game.settings.register(MODULE_ID, INVENTORY_DEFAULT_SETTING, {
        scope: "world", config: false, type: String, default: ""
    });
    game.settings.register(MODULE_ID, INVENTORY_PREVIEW_SETTING, {
        name: "COMPENDIUM_CURATOR.InventoryShowPreview",
        hint: "COMPENDIUM_CURATOR.InventoryShowPreviewHint",
        scope: "world", config: true, type: Boolean, default: true
    });
    game.settings.registerMenu(MODULE_ID, "inventoryFillProfilesMenu", {
        name: "COMPENDIUM_CURATOR.InventoryManageProfiles",
        label: "COMPENDIUM_CURATOR.InventoryConfigure",
        hint: "COMPENDIUM_CURATOR.InventoryConfigureHint",
        icon: "fas fa-box-open", type: InventoryFillApplication, restricted: true
    });
    for (const [hook, collection] of [["getActorContextOptions", "actors"], ["getItemContextOptions", "items"]]) {
        Hooks.on(hook, (app, options) => {
            if (app.collection?.metadata?.name === "CompendiumCollection" || app.collection?.collection?.startsWith?.("Compendium.")) return;
            const resolve = element => {
                const row = element?.[0] ?? element;
                return (app.collection ?? game[collection]).get(row?.dataset?.entryId ?? row?.dataset?.documentId);
            };
            options.push({ name: label, icon: '<i class="fas fa-box-open"></i>', group: MODULE_ID,
                condition: element => canFillInventory(resolve(element)), callback: element => open(resolve(element)) });
        });
    }
    Hooks.on("dnd5e.getItemContextOptions", (item, options) => {
        if (canFillInventory(item)) options.push(entry(item));
    });
    Hooks.on("renderTokenHUD", (hud, html) => {
        const target = hud.actor ?? hud.object?.actor;
        if (!canFillInventory(target)) return;
        // A native HTMLFormElement is numerically indexed too: [0] is its first input.
        const root = html?.querySelector ? html : html?.[0];
        if (!root?.querySelector || root.querySelector('[data-cc-inventory-fill]')) return;
        const button = document.createElement("button");
        button.type = "button";
        button.className = "control-icon";
        button.dataset.ccInventoryFill = "";
        button.title = game.i18n.localize(label);
        button.dataset.tooltip = button.title;
        button.setAttribute("aria-label", button.title);
        button.innerHTML = '<i class="fas fa-box-open"></i>';
        button.addEventListener("click", event => {
            event.preventDefault();
            event.stopPropagation();
            open(controlledTargets(target));
        });
        root.querySelector('.col.right')?.append(button);
    });
}
