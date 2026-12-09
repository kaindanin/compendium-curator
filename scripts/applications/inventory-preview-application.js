import { InventoryFillService, INVENTORY_DEFAULT_SETTING, INVENTORY_PROFILES_CHANGED_HOOK } from "../services/inventory-fill-service.js";
import { InventoryFillApplication, lockInventoryControls } from "./inventory-fill-application.js";
import { prepareDnd5eDocumentEntries, activateDnd5eDocumentEntries } from "../ui/dnd5e-document-list.js";
import { MODULE_ID } from "../settings.js";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;
const localize = key => game.i18n.localize(`COMPENDIUM_CURATOR.${key}`);
const MAX_ENTRY_QUANTITY = 10_000;

export function countInventoryPreviewUnits(entries) {
    return entries.reduce((sum, entry) => {
        const quantity = Number(entry.quantity);
        return sum + (Number.isSafeInteger(quantity) && quantity > 0 ? quantity : 0);
    }, 0);
}

export async function prepareInventoryPreviewRows(entries, prepare = prepareDnd5eDocumentEntries) {
    if (!entries.length) return [];
    const documents = await prepare([...new Set(entries.map(entry => entry.uuid))]);
    const byUuid = new Map(documents.map(document => [document.uuid, document]));
    return entries.map(entry => ({ ...byUuid.get(entry.uuid), ...entry }));
}

function uniqueTargets(targets) {
    const unique = new Map();
    for (const target of Array.isArray(targets) ? targets : [targets]) if (target?.uuid) unique.set(target.uuid, target);
    return [...unique.values()];
}

/** Disposable, independent previews for one or more inventory destinations. */
export class InventoryPreviewApplication extends HandlebarsApplicationMixin(ApplicationV2) {
    constructor(targets, profileId, onClosed = () => {}, options = {}) {
        super(options);
        this.destinations = uniqueTargets(targets).map(target => ({ target, profileId, entries: [], busy: false, request: 0 }));
        this.profileId = profileId;
        this.expandedTargets = new Set(this.destinations.length === 1 ? [this.destinations[0].target.uuid] : []);
        this.busy = false;
        this.cancelled = false;
        this.onClosed = onClosed;
        this._profileChangeHook = globalThis.Hooks?.on?.(INVENTORY_PROFILES_CHANGED_HOOK, () => this.refreshProfileChoices());
    }

    get target() { return this.destinations[0]?.target; }
    get entries() { return this.destinations[0]?.entries ?? []; }
    set entries(entries) { if (this.destinations[0]) this.destinations[0].entries = entries; }

    static DEFAULT_OPTIONS = {
        classes: ["dnd5e2", "cc-inventory-fill", "cc-inventory-preview-app"],
        window: { title: "COMPENDIUM_CURATOR.InventoryPreviewTitle" },
        position: { width: 700, height: 650 },
        actions: { regenerate: this.onRegenerate, regenerateTarget: this.onRegenerateTarget, accept: this.onAccept, acceptTarget: this.onAcceptTarget, removeEntry: this.onRemoveEntry, cancel: this.onCancel, configure: this.onConfigure }
    };
    static PARTS = { body: { template: "modules/compendium-curator/templates/inventory-preview.hbs" } };

    #destination(uuid) { return this.destinations.find(entry => entry.target.uuid === uuid); }
    #profiles(selected) {
        return Object.entries(InventoryFillService.profiles()).map(([id, profile]) => ({ id, name: profile.name, selected: id === selected }));
    }

    async _prepareContext(options) {
        const destinations = await Promise.all(this.destinations.map(async destination => ({
            targetName: destination.target.name || destination.target.uuid,
            targetUuid: destination.target.uuid, targetType: destination.target.documentName,
            profileId: destination.profileId, profiles: this.#profiles(destination.profileId),
            entries: await prepareInventoryPreviewRows(destination.entries), busy: destination.busy, error: destination.error,
            canAccept: !destination.busy && destination.entries.length > 0,
            count: countInventoryPreviewUnits(destination.entries),
            expanded: this.expandedTargets.has(destination.target.uuid)
        })));
        const multiple = destinations.length > 1;
        const first = destinations[0];
        const acceptLabel = multiple || !first ? localize("InventoryAcceptAll") : game.i18n.format(
            first.count === 1 ? "COMPENDIUM_CURATOR.InventoryPreviewAcceptOne" : "COMPENDIUM_CURATOR.InventoryPreviewAcceptMany",
            { count: first.count, target: first.targetName }
        );
        return { ...await super._prepareContext(options), rootId: this.id, destinations, targetCount: destinations.length,
            multiple, acceptLabel, profiles: this.#profiles(this.profileId), busy: this.busy,
            canAccept: !this.busy && destinations.some(destination => destination.canAccept), isGM: game.user.isGM };
    }

    _onRender(context, options) {
        super._onRender(context, options);
        activateDnd5eDocumentEntries(this.element);
        for (const details of this.element.querySelectorAll('[data-cc-target-details]')) {
            details.addEventListener("toggle", () => {
                const uuid = details.dataset.ccTargetDetails;
                if (details.open) this.expandedTargets.add(uuid);
                else this.expandedTargets.delete(uuid);
            });
        }
        for (const control of this.element.querySelectorAll('[data-cc-open-document]')) control.addEventListener("keydown", event => {
            if (event.key === "Enter" || event.key === " ") { event.preventDefault(); control.click(); }
        });
        this.element.querySelector('[name="globalProfileId"]')?.addEventListener("change", async event => {
            if (this.busy) return;
            this.profileId = event.target.value;
            for (const destination of this.destinations) destination.profileId = this.profileId;
            await this.regenerateAll();
        });
        for (const control of this.element.querySelectorAll('[data-cc-target-profile]')) control.addEventListener("change", async event => {
            const destination = this.#destination(control.dataset.ccTargetProfile);
            if (!destination || destination.busy) return;
            destination.profileId = event.target.value;
            await this.regenerate(destination.target.uuid);
        });
        for (const control of this.element.querySelectorAll('[data-cc-entry-quantity]')) control.addEventListener("change", async event => {
            await this.updateEntryQuantity(control.dataset.ccTargetUuid, Number(control.dataset.ccEntryIndex), event.target.value);
        });
    }

    async close(options) {
        this.cancelled = true;
        for (const destination of this.destinations) destination.request++;
        if (this._profileChangeHook !== undefined) {
            globalThis.Hooks?.off?.(INVENTORY_PROFILES_CHANGED_HOOK, this._profileChangeHook);
            this._profileChangeHook = undefined;
        }
        try { return await super.close(options); }
        finally { this.onClosed(); }
    }

    /** Refresh only profile selectors after a profile is created, saved or removed elsewhere. */
    async refreshProfileChoices() {
        if (this.cancelled || !this.rendered) return;
        const profiles = InventoryFillService.profiles();
        const configuredDefault = game.settings.get(MODULE_ID, INVENTORY_DEFAULT_SETTING);
        const fallback = profiles[configuredDefault] ? configuredDefault : Object.keys(profiles)[0] ?? "";
        if (!profiles[this.profileId]) this.profileId = fallback;
        for (const destination of this.destinations) if (!profiles[destination.profileId]) destination.profileId = fallback;
        await this.render();
    }

    async regenerate(uuid = this.target?.uuid) {
        const destination = this.#destination(uuid);
        if (!destination || destination.busy || this.cancelled) return;
        destination.busy = true;
        destination.entries = [];
        destination.error = "";
        const request = ++destination.request;
        const unlock = lockInventoryControls(this.element);
        try {
            const profile = InventoryFillService.profiles()[destination.profileId];
            if (!profile) throw new Error("COMPENDIUM_CURATOR.InventoryNoDefault");
            const entries = await InventoryFillService.preview(profile);
            if (!this.cancelled && request === destination.request) destination.entries = entries;
        }
        catch (error) {
            if (!this.cancelled) {
                destination.error = game.i18n.localize(error.message);
                ui.notifications.error(destination.error);
            }
            console.error("Compendium Curator | Inventory preview", error);
        }
        finally {
            destination.busy = false;
            unlock();
            if (!this.cancelled && this.rendered) await this.render();
        }
    }

    async regenerateAll() {
        if (this.busy || this.cancelled) return;
        this.busy = true;
        try { await Promise.all(this.destinations.map(destination => this.regenerate(destination.target.uuid))); }
        finally { this.busy = false; if (!this.cancelled && this.rendered) await this.render(); }
    }

    static async onRegenerate() { await this.regenerateAll(); }
    static async onRegenerateTarget(event, target) { await this.regenerate(target.dataset.targetUuid); }
    static async onRemoveEntry(event, target) { await this.removeEntry(target.dataset.targetUuid, Number(target.dataset.entryIndex)); }
    static async onCancel() { await this.close(); }
    static onConfigure() { if (game.user.isGM) new InventoryFillApplication().render({ force: true }); }

    async updateEntryQuantity(uuid, index, value) {
        const destination = this.#destination(uuid);
        const quantity = Number(value);
        if (!destination || destination.busy || this.cancelled || !Number.isInteger(index) ||
            !Number.isInteger(quantity) || quantity < 1 || quantity > MAX_ENTRY_QUANTITY) {
            if (!this.cancelled && this.rendered) await this.render();
            return;
        }
        const entry = destination.entries[index];
        if (!entry) return;
        destination.entries = destination.entries.map((candidate, candidateIndex) =>
            candidateIndex === index ? { ...candidate, quantity } : candidate);
        if (this.rendered) await this.render();
    }

    async removeEntry(uuid, index) {
        const destination = this.#destination(uuid);
        if (!destination || destination.busy || this.cancelled || !Number.isInteger(index) || !destination.entries[index]) return;
        destination.entries = destination.entries.filter((_, candidateIndex) => candidateIndex !== index);
        if (this.rendered) await this.render();
    }

    async accept(uuid = this.target?.uuid) {
        const destination = this.#destination(uuid);
        if (!destination || destination.busy || this.cancelled || !destination.entries.length) return;
        destination.busy = true;
        const unlock = lockInventoryControls(this.element);
        try {
            const created = await InventoryFillService.apply(destination.target, destination.entries);
            destination.entries = [];
            ui.notifications.info(`${localize("InventoryApplied")}: ${created.length}`);
        }
        catch (error) {
            ui.notifications.error(game.i18n.localize(error.message));
            console.error("Compendium Curator | Fill inventory", error);
        }
        finally { destination.busy = false; unlock(); if (!this.cancelled && this.rendered) await this.render(); }
    }
    static async onAcceptTarget(event, target) { await this.accept(target.dataset.targetUuid); }
    static async onAccept() {
        if (this.busy || this.cancelled) return;
        const pending = this.destinations.filter(destination => destination.entries.length);
        if (!pending.length) return;
        this.busy = true;
        const unlock = lockInventoryControls(this.element);
        pending.forEach(destination => destination.busy = true);
        try {
            // Wait for every destination before enabling a retry: one failure must not
            // leave other inventory writes in flight while the preview is interactive.
            const results = await Promise.allSettled(pending.map(destination =>
                InventoryFillService.apply(destination.target, destination.entries)));
            let count = 0;
            const failures = [];
            results.forEach((result, index) => {
                const destination = pending[index];
                if (result.status === "fulfilled") {
                    destination.entries = [];
                    destination.error = "";
                    count += result.value.length;
                }
                else {
                    destination.error = game.i18n.localize(result.reason?.message ??
                        "COMPENDIUM_CURATOR.InventoryTargetError");
                    failures.push(result.reason);
                }
            });
            if (count) ui.notifications.info(`${localize("InventoryApplied")}: ${count}`);
            if (failures.length) {
                ui.notifications.error(pending.find(destination => destination.error).error);
                console.error("Compendium Curator | Fill inventory", ...failures);
            }
            else await this.close();
        }
        catch (error) {
            ui.notifications.error(game.i18n.localize(error.message));
            console.error("Compendium Curator | Fill inventory", error);
        }
        finally {
            pending.forEach(destination => destination.busy = false);
            this.busy = false;
            unlock();
            if (!this.cancelled && this.rendered) await this.render();
        }
    }
}
