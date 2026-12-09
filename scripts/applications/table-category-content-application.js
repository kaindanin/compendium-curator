import {
    TableProfileDirectObjectsApplication
} from "./table-profile-direct-objects-application.js";
import {
    TableFilterGroupApplication
} from "./table-filter-group-application.js";
import {
    TableProfileStorageService
} from "../services/table-profile-storage-service.js";
import {
    TableProfileService
} from "../services/table-profile-service.js";
import {
    prepareDnd5eIndexedEntries
} from "../ui/dnd5e-document-list.js";
import {
    categoryContentUuids
} from "../services/table-content-workspace-service.js";
import {
    explainCategoryContent,
    renderContentExplanation
} from "../services/table-content-reasons-service.js";

const PREVIEW_LIMIT = 150;
const localize = key => game.i18n.localize(`COMPENDIUM_CURATOR.${key}`);

function unique(values) {
    return [...new Set(
        Array.from(values ?? [])
            .map(value => String(value ?? "").trim())
            .filter(Boolean)
    )];
}

function sortByName(entries) {
    return [...entries].sort((left, right) =>
        String(left?.name ?? "").localeCompare(
            String(right?.name ?? ""),
            game.i18n.lang,
            { sensitivity: "base" }
        )
    );
}

function checked(control) {
    return typeof control.checked === "boolean"
        ? control.checked
        : control.hasAttribute("checked");
}

/**
 * Category content keeps reusable filter groups and manual inclusions in the
 * same workspace pattern as table content. The inclusion picker remains the
 * shared live Browser-backed implementation from the parent class.
 */
export class TableCategoryContentApplication
    extends TableProfileDirectObjectsApplication {

    constructor(managerApp, categoryId, options = {}) {
        super(
            managerApp?.browserApp,
            managerApp,
            categoryId,
            {
                ...options,
                targetType: "category"
            }
        );

        this.categoryId = categoryId;
        this._expanded = new Set();
        this._excluded = null;
        this._scrollPositions = new Map();
        this._saving = false;
    }

    static DEFAULT_OPTIONS = {
        id: "compendium-curator-table-category-content",
        classes: [
            "dnd5e2",
            "compendium-curator",
            "cc-table-filter-group-app",
            "cc-table-content-workspace"
        ],
        window: { title: "COMPENDIUM_CURATOR.ManageContent" },
        position: { width: 920, height: 720 },
        actions: {
            save: this.#onSave,
            cancel: this.#onCancel,
            selectAll: this.#onSelectAll,
            clearAll: this.#onClearAll,
            createGroup: this.#onCreateGroup,
            editGroup: this.#onEditGroup,
            duplicateGroup: this.#onDuplicateGroup,
            deleteGroup: this.#onDeleteGroup
        }
    };

    static PARTS = {
        body: {
            template: "modules/compendium-curator/templates/table-category-content.hbs"
        }
    };

    async _prepareContext(options) {
        for (const element of this.element?.querySelectorAll?.(
            "[data-cc-scroll-key]"
        ) ?? []) {
            this._scrollPositions.set(
                element.dataset.ccScrollKey,
                element.scrollTop
            );
        }

        const context = await super._prepareContext(options);
        const category = TableProfileStorageService.getFilterGroup(
            this.categoryId
        );

        if (!context.exists || !category) {
            context.exists = false;
            return context;
        }

        context.categoryName = category.name;
        context.groupsOpen = this._expanded.has("groups");
        context.inclusionsOpen = this._expanded.has("inclusions");
        context.exclusionsOpen = this._expanded.has("exclusions");
        context.reasonsOpen = this._expanded.has("reasons");
        this._excluded ??= new Set(category.manualExcludes ?? []);
        context.groups = sortByName(category.groups ?? []).map(group => {
            const key = `group:${group.id}`;
            const open = this._expanded.has(key);
            const manualIncludes = unique(group.manualIncludes);
            const matchUuids = unique([
                ...(group.matches ?? []),
                ...manualIncludes
            ]);
            const displayFilters = open
                ? TableProfileService.getFilterDisplayGroups(
                    this.browserApp,
                    group.browser?.filters ?? {}
                )
                : [];
            const entries = open
                ? prepareDnd5eIndexedEntries(matchUuids)
                : [];

            return {
                id: group.id,
                name: group.name,
                open,
                matchCount: matchUuids.length,
                displayFilters,
                hasFilters: displayFilters.length > 0,
                matches: entries.slice(0, PREVIEW_LIMIT),
                hasMatches: entries.length > 0,
                previewTruncated: entries.length > PREVIEW_LIMIT
            };
        });
        context.groupCount = context.groups.length;
        context.hasGroups = context.groups.length > 0;
        context.inclusionsHtml = await foundry.applications.handlebars.renderTemplate(
            "modules/compendium-curator/templates/table-profile-direct-objects.hbs",
            { ...context, embedded: true }
        );
        context.excludedCount = this._excluded.size;

        if (context.exclusionsOpen) {
            const uuids = new Set(await categoryContentUuids(
                this.browserApp,
                { ...category, manualIncludes: this._selection.values() },
                { applyManualExcludes: false }
            ));
            // Retain old exclusions in this editor even if their source no
            // longer matches, so they can always be removed deliberately.
            for (const uuid of this._excluded)
                uuids.add(uuid);

            const candidates = prepareDnd5eIndexedEntries(uuids).map(entry => ({
                ...entry,
                excluded: this._excluded.has(entry.uuid)
            }));
            context.exclusionsHtml = await foundry.applications.handlebars.renderTemplate(
                "modules/compendium-curator/templates/table-profile-exclusions.hbs",
                { embedded: true, candidates, hasCandidates: candidates.length > 0 }
            );
        }

        if (context.reasonsOpen) {
            try {
                const trace = await explainCategoryContent(this.browserApp, {
                    ...category,
                    manualIncludes: this._selection.values(),
                    manualExcludes: [...this._excluded]
                });
                context.reasonsHtml = (await renderContentExplanation(trace, "category-reasons")).html;
            }
            catch (error) {
                console.error("Compendium Curator | Category explanation failed.", error);
                context.reasonsError = localize("ContentPreviewLoadFailed");
            }
        }

        return context;
    }

    async _onRender(context, options) {
        await super._onRender(context, options);

        for (const details of this.element.querySelectorAll(
            "details[data-cc-category-content-key]"
        )) {
            details.addEventListener("toggle", () => {
                const key = details.dataset.ccCategoryContentKey;
                const wasOpen = this._expanded.has(key);

                if (details.open)
                    this._expanded.add(key);
                else
                    this._expanded.delete(key);

                if (details.open && !wasOpen && (
                    key.startsWith("group:") || key === "exclusions" || key === "reasons"
                ))
                    void this.render({ force: true });
            });
        }

        for (const control of this.element.querySelectorAll(
            "summary button"
        )) {
            // A button inside a summary must not toggle its disclosure, but the
            // click still has to bubble to ApplicationV2 for data-action.
            control.addEventListener("click", event => event.preventDefault());
        }

        for (const control of this.element.querySelectorAll(
            ".cc-table-profile-exclusion-checkbox"
        )) {
            control.addEventListener("change", () => {
                const uuid = control.dataset.uuid;
                const excluded = checked(control);
                if (excluded)
                    this._excluded.add(uuid);
                else
                    this._excluded.delete(uuid);
                control.closest(".cc-dnd5e-document-entry")?.classList.toggle(
                    "cc-hidden-entry",
                    excluded
                );
                const count = this.element.querySelector("[data-cc-excluded-count]");
                if (count)
                    count.textContent = this._excluded.size;
                if (this._expanded.has("reasons"))
                    void this.render({ force: true });
            });
        }

        for (const element of this.element.querySelectorAll(
            "[data-cc-scroll-key]"
        )) {
            element.scrollTop = this._scrollPositions.get(
                element.dataset.ccScrollKey
            ) ?? 0;
        }
    }

    async _refreshManager() {
        if (this.managerApp?.rendered)
            await this.managerApp.render({ force: true });
    }

    static #onSelectAll(event) {
        event.preventDefault();

        for (const candidate of this._availableCandidates ?? [])
            this._selection?.select(candidate.uuid);

        void this.render({ force: true });
    }

    static #onClearAll(event) {
        event.preventDefault();
        this._selection?.clear();
        void this.render({ force: true });
    }

    static async #onSave(event, target) {
        event.preventDefault();

        if (this._saving || !this._selection)
            return;

        this._saving = true;
        target.disabled = true;

        try {
            await TableProfileStorageService.setFilterGroupManualContent(
                this.categoryId,
                {
                    inclusions: this._selection.values(),
                    exclusions: this._excluded
                }
            );
            await this._refreshManager();
            await this.close();
        }
        catch (error) {
            console.error(
                "Compendium Curator | Error guardando las inclusiones de la categoría.",
                error
            );
            ui.notifications.error(localize("ManualInclusionsSaveFailed"));
        }
        finally {
            this._saving = false;
            if (target.isConnected)
                target.disabled = false;
        }
    }

    static async #onCancel() {
        await this.close();
    }

    static async #onCreateGroup(event) {
        event.preventDefault();
        event.stopPropagation();

        await TableFilterGroupApplication.createFromCurrentFilters(
            this.browserApp,
            this.categoryId,
            this
        );
    }

    static async #onEditGroup(event, target) {
        event.preventDefault();
        event.stopPropagation();

        const groupId = String(
            target.closest("[data-category-filter-group-id]")
                ?.dataset?.categoryFilterGroupId ?? ""
        ).trim();
        const group = TableProfileStorageService.getCategoryFilterGroup(
            this.categoryId,
            groupId
        );

        if (!group)
            return;

        const loaded = await TableProfileService.loadBrowserFilters(
            this.browserApp,
            group.browser
        );

        if (loaded !== true) {
            if (loaded === false) {
                ui.notifications.warn(game.i18n.localize(
                    "COMPENDIUM_CURATOR.FilterGroupFiltersLoadFailed"
                ));
            }
            return;
        }

        const current = this._filterCriteriaEditor;
        if (current?.rendered) {
            if (current.filterGroupId === groupId) {
                current.bringToFront();
                return;
            }
            await current.close();
        }

        this._filterCriteriaEditor = new TableFilterGroupApplication(
            this.browserApp,
            this,
            null,
            {
                categoryId: this.categoryId,
                editFilterGroupId: groupId
            }
        );
        this.browserApp._ccFilterGroupCriteriaEditor =
            this._filterCriteriaEditor;
        this._filterCriteriaEditor.render({ force: true });
    }

    static async #onDuplicateGroup(event, target) {
        event.preventDefault();
        event.stopPropagation();

        const groupId = String(
            target.closest("[data-category-filter-group-id]")
                ?.dataset?.categoryFilterGroupId ?? ""
        ).trim();
        const group = TableProfileStorageService.getCategoryFilterGroup(
            this.categoryId,
            groupId
        );

        if (!group)
            return;

        const baseName = game.i18n.format(
            "COMPENDIUM_CURATOR.FilterGroupCopyName",
            { group: group.name }
        );
        let suggestedName = baseName;
        let index = 2;

        while (TableProfileStorageService.isCategoryGroupNameTaken(
            this.categoryId,
            suggestedName
        )) {
            suggestedName = `${baseName} (${index++})`;
        }

        const result = await foundry.applications.api.DialogV2.input({
            window: {
                title: game.i18n.localize(
                    "COMPENDIUM_CURATOR.DuplicateCategoryGroup"
                )
            },
            content: `
                <div class="form-group">
                    <label>${game.i18n.localize(
                        "COMPENDIUM_CURATOR.FilterGroupName"
                    )}</label>
                    <div class="form-fields">
                        <input type="text" name="filterGroupName" value="${foundry.utils.escapeHTML(suggestedName)}" autocomplete="off" autofocus>
                    </div>
                </div>
            `,
            ok: {
                label: game.i18n.localize("COMPENDIUM_CURATOR.Duplicate")
            },
            rejectClose: false,
            modal: true
        });
        const name = String(result?.filterGroupName ?? "").trim();

        if (!result || !name)
            return;

        if (TableProfileStorageService.isCategoryGroupNameTaken(
            this.categoryId,
            name
        )) {
            ui.notifications.warn(game.i18n.localize(
                "COMPENDIUM_CURATOR.FilterGroupNameTakenInCategory"
            ));
            return;
        }

        await TableProfileStorageService.duplicateCategoryFilterGroup(
            this.categoryId,
            groupId,
            name
        );
        await this._refreshManager();
        await this.render({ force: true });
    }

    static async #onDeleteGroup(event, target) {
        event.preventDefault();
        event.stopPropagation();

        const groupId = String(
            target.closest("[data-category-filter-group-id]")
                ?.dataset?.categoryFilterGroupId ?? ""
        ).trim();
        const group = TableProfileStorageService.getCategoryFilterGroup(
            this.categoryId,
            groupId
        );

        if (!group)
            return;

        const confirmed = await foundry.applications.api.DialogV2.confirm({
            window: {
                title: game.i18n.localize(
                    "COMPENDIUM_CURATOR.DeleteCategoryGroup"
                )
            },
            content: `<p>${game.i18n.format(
                "COMPENDIUM_CURATOR.DeleteCategoryGroupConfirm",
                { name: foundry.utils.escapeHTML(group.name) }
            )}</p>`,
            rejectClose: false,
            modal: true
        });

        if (!confirmed)
            return;

        await TableProfileStorageService.deleteCategoryFilterGroup(
            this.categoryId,
            groupId
        );

        if (this._filterCriteriaEditor?.filterGroupId === groupId) {
            await this._filterCriteriaEditor.close();
            this._filterCriteriaEditor = null;
        }

        await this._refreshManager();
        await this.render({ force: true });
    }

    async _preClose(options) {
        if (this.managerApp?._ccCategoryContentManager === this)
            this.managerApp._ccCategoryContentManager = null;

        await super._preClose(options);
    }
}
