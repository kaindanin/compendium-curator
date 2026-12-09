import { InventoryFillService, INVENTORY_DEFAULT_SETTING, INVENTORY_PROFILES_CHANGED_HOOK, inventorySearchTerms } from "../services/inventory-fill-service.js";
import { MODULE_ID } from "../settings.js";

const { ApplicationV2, HandlebarsApplicationMixin, DialogV2 } = foundry.applications.api;
const localize = key => game.i18n.localize(`COMPENDIUM_CURATOR.${key}`);
const tableCountLabel = count => count === 1 ? localize("InventoryTableResultOne")
    : game.i18n.format("COMPENDIUM_CURATOR.InventoryTableResultsCount", { count });
const blank = () => ({ name: "", tables: [], tableSettings: {}, rolls: "1", quantity: "1", combine: true });

/** Locks only content controls; native window controls must remain usable. */
export function lockInventoryControls(element) {
    const controls = Array.from(element?.querySelectorAll('.cc-inventory-body button:not([data-action="cancel"]), .cc-inventory-body input, .cc-inventory-body select') ?? []);
    const previous = controls.map(control => control.disabled);
    controls.forEach(control => control.disabled = true);
    return () => controls.forEach((control, index) => control.disabled = previous[index]);
}

/** Central profile editor, also opened by Foundry's settings menu. No inventory writes. */
export class InventoryFillApplication extends HandlebarsApplicationMixin(ApplicationV2) {
    constructor(options = {}) {
        super(options);
        const profiles = InventoryFillService.profiles();
        this.profileId = game.settings.get(MODULE_ID, INVENTORY_DEFAULT_SETTING) || Object.keys(profiles)[0] || "";
        this.profile = profiles[this.profileId] ?? blank();
        this.profile.tableSettings ??= {};
        this.tableSearch = "";
        this.busy = false;
        this.dirty = false;
    }

    static DEFAULT_OPTIONS = {
        classes: ["dnd5e2", "cc-inventory-fill", "cc-inventory-profile-app"],
        window: { title: "COMPENDIUM_CURATOR.InventoryManageProfiles" },
        position: { width: 650, height: 650 },
        actions: {
            addTable: this.onAddTable, removeTable: this.onRemoveTable,
            selectAllSources: this.onSelectAllSources, clearSources: this.onClearSources,
            newProfile: this.onNewProfile, renameProfile: this.onRenameProfile,
            saveProfile: this.onSaveProfile, duplicateProfile: this.onDuplicateProfile,
            deleteProfile: this.onDeleteProfile
        }
    };
    static PARTS = { body: { template: "modules/compendium-curator/templates/inventory-fill.hbs" } };

    async _prepareContext(options) {
        const context = await super._prepareContext(options);
        const profiles = InventoryFillService.profiles();
        const tableChoices = await InventoryFillService.tableChoices();
        this.availableTableSourceIds = new Set(tableChoices.groups.map(group => group.id));
        const selectedTableSources = new Set(Array.isArray(this.profile.tableSources)
            ? this.profile.tableSources : this.availableTableSourceIds);
        const tableByUuid = new Map(tableChoices.groups.flatMap(group => group.tables.map(table => [table.uuid, table])));
        const choices = Object.entries(profiles).map(([id, profile]) => ({ id, name: id === this.profileId ? this.profile.name : profile.name, selected: id === this.profileId }));
        if (!this.profileId && this.profile.name) choices.unshift({ id: "", name: this.profile.name, selected: true });
        const terms = inventorySearchTerms(this.tableSearch);
        const assigned = new Set(this.profile.tables);
        const tableGroups = tableChoices.groups.map(group => {
            const selected = selectedTableSources.has(group.id);
            const tables = group.tables.filter(table => !assigned.has(table.uuid)).map(table => ({
                ...table, matches: terms.every(term => table.searchText.includes(term))
            }));
            const matching = selected ? tables.filter(table => table.matches).length : 0;
            return { ...group, tables, selected, matching, totalCount: group.tables.length };
        });
        const matchingTableCount = tableGroups.reduce((total, group) => total + group.matching, 0);
        return { ...context, profile: this.profile, profiles: choices,
            tableGroups, tableSearch: this.tableSearch, matchingTableCount, matchingTableLabel: tableCountLabel(matchingTableCount),
            tableSources: tableGroups.map(group => ({
                id: group.id, name: group.name, count: group.totalCount, selected: group.selected
            })),
            selectedTableSourceCount: tableGroups.filter(group => group.selected).length,
            tableSourceCount: tableGroups.length,
            unavailablePacks: tableChoices.unavailable,
            sources: this.profile.tables.map(uuid => {
                const table = tableByUuid.get(uuid);
                return { uuid, name: table?.name ?? uuid, context: table?.context, unavailable: !table,
                    ...this.profile.tableSettings[uuid] };
            }),
            isDefault: this.makeDefault ?? (Boolean(this.profileId) && game.settings.get(MODULE_ID, INVENTORY_DEFAULT_SETTING) === this.profileId),
            hasProfile: Boolean(this.profileId), hasDraft: Boolean(this.profile.name), busy: this.busy, isGM: game.user.isGM };
    }

    _onRender(context, options) {
        super._onRender(context, options);
        this.element.querySelector('[name="profileId"]').addEventListener("change", async event => {
            if (this.busy) return;
            const id = event.target.value;
            if (this.dirty && !await this.confirmDiscard()) { event.target.value = this.profileId; return; }
            this.profileId = id;
            this.profile = InventoryFillService.profiles()[id] ?? blank();
            this.profile.tableSettings ??= {};
            this.makeDefault = undefined;
            this.dirty = false;
            await this.render();
        });
        this.element.querySelector('[name="tableSearch"]')?.addEventListener("input", event => {
            this.tableSearch = event.target.value;
            this.filterTableChoices();
        });
        const select = this.element.querySelector('[name="tableChoice"]');
        if (select) {
            select.selectedIndex = -1;
            select.addEventListener("change", () => this.updateTableChoice());
            this.updateTableChoice();
        }
        for (const control of this.element.querySelectorAll('[data-table-source]')) {
            control.addEventListener("change", () => {
                this.readSettings();
                this.dirty = true;
                this.filterTableChoices();
            });
        }
        for (const element of this.element.querySelectorAll('[data-setting], [data-table-setting], [name="makeDefault"]')) {
            element.addEventListener("input", () => { this.readSettings(); this.dirty = true; });
        }
    }

    confirmDiscard() {
        return DialogV2.confirm({ window: { title: localize("InventoryManageProfiles") }, content: `<p>${localize("InventoryDiscard")}</p>` });
    }

    readSettings() {
        for (const element of this.element.querySelectorAll('[data-setting]'))
            this.profile[element.name] = element.type === "checkbox" ? element.checked : element.value;
        for (const element of this.element.querySelectorAll('[data-table-setting]')) {
            this.profile.tableSettings[element.dataset.uuid] ??= {};
            this.profile.tableSettings[element.dataset.uuid][element.dataset.tableSetting] = element.value;
        }
        const sourceControls = Array.from(this.element.querySelectorAll('[data-table-source]'));
        if (sourceControls.length) {
            const available = this.availableTableSourceIds ?? new Set();
            const preserved = Array.isArray(this.profile.tableSources)
                ? this.profile.tableSources.filter(source => !available.has(source)) : [];
            this.profile.tableSources = [...new Set([
                ...preserved,
                ...sourceControls.filter(control => control.checked).map(control => control.value)
            ])];
        }
        const defaultControl = this.element.querySelector('[name="makeDefault"]');
        if (defaultControl) this.makeDefault = defaultControl.checked;
    }

    filterTableChoices() {
        const terms = inventorySearchTerms(this.tableSearch);
        const selectedSources = new Set(Array.from(
            this.element.querySelectorAll('[data-table-source]:checked')
        ).map(control => control.value));
        let matches = 0;
        for (const group of this.element.querySelectorAll('select[name="tableChoice"] optgroup')) {
            const showSource = selectedSources.has(group.dataset.sourceId);
            let hasMatch = false;
            for (const option of group.children) {
                const show = showSource && terms.every(term => option.dataset.search.includes(term));
                option.hidden = !show;
                if (show) { hasMatch = true; matches++; }
            }
            group.hidden = !hasMatch;
        }
        const count = this.element.querySelector('[data-cc-selected-source-count]');
        if (count) count.textContent = String(selectedSources.size);
        const status = this.element.querySelector('[data-cc-table-count]');
        const message = tableCountLabel(matches);
        if (status && status.textContent !== message) status.textContent = message;
        const empty = this.element.querySelector('[data-cc-table-empty]');
        if (empty) empty.hidden = matches > 0;
        this.updateTableChoice();
    }

    updateTableChoice() {
        const select = this.element.querySelector('[name="tableChoice"]');
        if (!select) return;
        let option = select.selectedOptions[0];
        if (option?.hidden || option?.parentElement?.hidden) {
            select.selectedIndex = -1;
            option = null;
        }
        const hint = this.element.querySelector('[data-cc-table-context]');
        if (hint) {
            hint.textContent = option?.dataset.context ?? "";
            hint.hidden = !option;
        }
        const add = this.element.querySelector('[data-action="addTable"]');
        if (add) add.disabled = !option || this.busy;
    }

    async run(task) {
        if (this.busy || !game.user.isGM) return;
        this.readSettings();
        this.busy = true;
        const unlock = lockInventoryControls(this.element);
        try { await task(); }
        catch (error) { console.error("Compendium Curator | Inventory profiles", error); ui.notifications.error(game.i18n.localize(error.message)); }
        finally { this.busy = false; unlock(); if (this.rendered) await this.render(); }
    }

    async askName() {
        return DialogV2.prompt({ window: { title: localize("InventoryProfileName") }, rejectClose: false,
            content: `<input name="profileName" type="text" aria-label="${localize("InventoryProfileName")}" autofocus required>`,
            ok: { callback: (event, button, dialog) => dialog.element.querySelector('[name="profileName"]').value.trim() } });
    }

    static async onNewProfile() {
        if (this.busy || (this.dirty && !await this.confirmDiscard())) return;
        const name = await this.askName();
        if (!name) return;
        this.profile = { ...blank(), name }; this.profileId = ""; this.makeDefault = false; this.dirty = true;
        await this.render();
    }
    static async onRenameProfile() {
        if (this.busy) return;
        const name = await this.askName();
        if (name) { this.readSettings(); this.profile.name = name; this.dirty = true; await this.render(); }
    }
    static async onAddTable() {
        if (this.busy) return;
        this.readSettings();
        const option = this.element.querySelector('[name="tableChoice"]').selectedOptions[0];
        if (!option?.value || option.hidden || option.parentElement?.hidden) return;
        const uuid = option.value;
        if (!this.profile.tables.includes(uuid)) this.profile.tables.push(uuid);
        this.dirty = true;
        await this.render();
    }
    static async onRemoveTable(event, button) {
        if (this.busy) return;
        this.readSettings();
        this.profile.tables = this.profile.tables.filter(uuid => uuid !== button.dataset.uuid);
        delete this.profile.tableSettings[button.dataset.uuid];
        this.dirty = true;
        await this.render();
    }
    static onSelectAllSources() {
        if (this.busy) return;
        for (const control of this.element.querySelectorAll('[data-table-source]'))
            control.checked = true;
        this.readSettings();
        this.dirty = true;
        this.filterTableChoices();
    }
    static onClearSources() {
        if (this.busy) return;
        for (const control of this.element.querySelectorAll('[data-table-source]'))
            control.checked = false;
        this.readSettings();
        this.dirty = true;
        this.filterTableChoices();
    }
    static async onSaveProfile() {
        await this.run(async () => {
            this.profileId = await InventoryFillService.saveProfile(this.profileId, this.profile);
            if (this.makeDefault) await game.settings.set(MODULE_ID, INVENTORY_DEFAULT_SETTING, this.profileId);
            else if (game.settings.get(MODULE_ID, INVENTORY_DEFAULT_SETTING) === this.profileId)
                await game.settings.set(MODULE_ID, INVENTORY_DEFAULT_SETTING, "");
            globalThis.Hooks?.callAll?.(INVENTORY_PROFILES_CHANGED_HOOK);
            this.dirty = false;
            ui.notifications.info(localize("InventoryProfileSaved"));
        });
    }
    static async onDuplicateProfile() {
        if (this.busy) return;
        this.readSettings();
        const name = await this.askName();
        if (!name) return;
        this.profileId = ""; this.profile.name = name; this.makeDefault = false; this.dirty = true;
        await this.render();
    }
    static async onDeleteProfile() {
        if (this.busy || !this.profileId) return;
        if (!await DialogV2.confirm({ window: { title: localize("InventoryDeleteProfile") }, content: `<p>${localize("InventoryDeleteConfirm")}</p>` })) return;
        await this.run(async () => {
            await InventoryFillService.deleteProfile(this.profileId);
            this.profileId = ""; this.profile = blank(); this.makeDefault = false; this.dirty = false;
            globalThis.Hooks?.callAll?.(INVENTORY_PROFILES_CHANGED_HOOK);
        });
    }
}
