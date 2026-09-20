import { MODULE_ID } from "../settings.js";
import { InventoryFillService, canFillInventory, INVENTORY_DEFAULT_SETTING, INVENTORY_PREVIEW_SETTING } from "./inventory-fill-service.js";
import { InventoryFillApplication } from "../applications/inventory-fill-application.js";
import { InventoryPreviewApplication } from "../applications/inventory-preview-application.js";

const active = new Map();

export function inventoryTargets(targets) {
    const unique = new Map();
    for (const target of Array.isArray(targets) ? targets : [targets]) {
        if (canFillInventory(target)) unique.set(target.uuid, target);
    }
    return [...unique.values()];
}

function activeWindow(targets) { return targets.map(target => active.get(target.uuid)).find(Boolean); }
function setActive(targets, value) { for (const target of targets) active.set(target.uuid, value); }
function clearActive(targets, value) {
    for (const target of targets) if (active.get(target.uuid) === value) active.delete(target.uuid);
}

/** Opens one shared workflow for one or more controlled Actor/container targets. */
export async function startInventoryFill(targets) {
    const destinations = inventoryTargets(targets);
    if (!destinations.length) return;
    const existing = activeWindow(destinations);
    if (existing) { existing.bringToFront?.(); return existing; }
    const profileId = game.settings.get(MODULE_ID, INVENTORY_DEFAULT_SETTING);
    const profile = InventoryFillService.profiles()[profileId];
    if (!profile) {
        ui.notifications.warn(game.i18n.localize("COMPENDIUM_CURATOR.InventoryNoDefault"));
        if (game.user.isGM) return new InventoryFillApplication().render({ force: true });
        return;
    }
    setActive(destinations, true);
    try {
        if (game.settings.get(MODULE_ID, INVENTORY_PREVIEW_SETTING)) {
            let app;
            app = new InventoryPreviewApplication(destinations, profileId, () => clearActive(destinations, app));
            setActive(destinations, app);
            await app.render({ force: true });
            await app.regenerateAll();
            return app;
        }
        const results = await Promise.allSettled(destinations.map(async target => {
            const entries = await InventoryFillService.preview(profile);
            return InventoryFillService.apply(target, entries);
        }));
        const count = results.reduce((total, result) =>
            total + (result.status === "fulfilled" ? result.value.length : 0), 0);
        if (count) ui.notifications.info(`${game.i18n.localize("COMPENDIUM_CURATOR.InventoryApplied")}: ${count}`);
        const failures = results.filter(result => result.status === "rejected");
        if (failures.length) {
            console.error("Compendium Curator | Fill inventory", ...failures.map(result => result.reason));
            ui.notifications.error(game.i18n.localize(failures[0].reason?.message ??
                "COMPENDIUM_CURATOR.InventoryTargetError"));
        }
    }
    catch (error) {
        console.error("Compendium Curator | Fill inventory", error);
        ui.notifications.error(game.i18n.localize(error.message));
    }
    finally {
        if (destinations.every(target => active.get(target.uuid) === true)) clearActive(destinations, true);
    }
}
