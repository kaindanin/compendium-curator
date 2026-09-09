import {
    TableProfileService
} from "../services/table-profile-service.js";

import {
    TableProfileStorageService
} from "../services/table-profile-storage-service.js";

import {
    TableProfileFilterGroupLinkService
} from "../services/table-profile-filter-group-link-service.js";

import {
    activateDnd5eDocumentEntries,
    prepareDnd5eIndexedEntries
} from "../ui/dnd5e-document-list.js";

const {
    ApplicationV2,
    HandlebarsApplicationMixin
} = foundry.applications.api;

const LIVE_PREVIEW_LIMIT = 300;

function prepareLivePreviewEntries(uuids) {

    const entries =
        prepareDnd5eIndexedEntries(
            uuids
        );

    return {
        entries:
            entries.slice(
                0,
                LIVE_PREVIEW_LIMIT
            ),
        total:
            entries.length
    };

}

export class TableFilterGroupApplication
    extends HandlebarsApplicationMixin(
        ApplicationV2
    ) {

    constructor(
        browserApp,
        managerApp,
        profileId,
        options = {}
    ) {

        const createMode =
            options.createMode === true;

        const editFilterGroupId =
            String(
                options.editFilterGroupId ?? ""
            ).trim() || null;

        const categoryId = String(
            options.categoryId ?? ""
        ).trim() || null;

        const editMode =
            Boolean(editFilterGroupId);

        const applicationOptions = {
            ...options
        };

        delete applicationOptions.createMode;
        delete applicationOptions.editFilterGroupId;
        delete applicationOptions.categoryId;

        if (createMode || editMode) {

            applicationOptions.id =
                editMode
                    ? "compendium-curator-table-filter-group-criteria-editor"
                    : "compendium-curator-table-filter-group-creator";

            applicationOptions.window = {
                ...(applicationOptions.window ?? {}),
                title:
                    editMode
                        ? "COMPENDIUM_CURATOR.EditFilterGroupCriteria"
                        : "COMPENDIUM_CURATOR.AddFilterGroupTitle"
            };

            applicationOptions.position = {
                width: 650,
                height: 680,
                ...(applicationOptions.position ?? {})
            };

        }

        super(applicationOptions);

        this.browserApp = browserApp;
        this.managerApp = managerApp;
        this.profileId = profileId ?? null;
        this.categoryId = categoryId;
        this.isCreateMode = createMode;
        this.isEditMode = editMode;
        this.isDraftMode =
            createMode || editMode;
        this.filterGroupId =
            editFilterGroupId;

        this._draftName = "";
        this._draft = null;

        this._previewSnapshot = null;
        this._previewGeneration = 0;
        this._previewRunning = false;
        this._previewPending = false;
        this._previewLoading = createMode;
        this._previewError = false;

        this._ccRefreshTimer = null;
        this._didInitialFocus = false;

        this._browserRenderHook = null;
        this._closeApplicationHook = null;
        this._browserFilterInputHandler = null;

        if (this.isDraftMode) {

            this._browserRenderHook =
                Hooks.on(
                    "renderApplicationV2",
                    app => {

                        if (app !== this.browserApp)
                            return;

                        this.scheduleRefresh();

                    }
                );

            this._closeApplicationHook =
                Hooks.on(
                    "closeApplicationV2",
                    app => {

                        if (
                            app !== this.browserApp &&
                            app !== this.managerApp
                        ) {
                            return;
                        }

                        if (this.rendered) {
                            void this.close();
                        }

                    }
                );

            this._browserFilterInputHandler =
                event => {

                    const target =
                        event.target;

                    if (
                        !(target instanceof Element)
                    ) {
                        return;
                    }

                    if (
                        !this.browserApp
                            ?.element
                            ?.contains(target)
                    ) {
                        return;
                    }

                    const insideFilters =
                        Boolean(
                            target.closest(
                                '[data-application-part="types"], ' +
                                '[data-application-part="filters"]'
                            )
                        );

                    const searchField =
                        target.matches(
                            'search > input[name="name"]'
                        );

                    if (
                        !insideFilters &&
                        !searchField
                    ) {
                        return;
                    }

                    if (
                        searchField &&
                        this.browserApp
                            ?.currentFilters
                    ) {
                        const name =
                            String(
                                target.value ?? ""
                            );

                        if (name) {
                            this.browserApp
                                .currentFilters
                                .name = name;
                        }
                        else {
                            delete this.browserApp
                                .currentFilters
                                .name;
                        }
                    }

                    this.scheduleRefresh();

                };

            document.addEventListener(
                "input",
                this._browserFilterInputHandler,
                true
            );

            document.addEventListener(
                "change",
                this._browserFilterInputHandler,
                true
            );

        }

    }


    static DEFAULT_OPTIONS = {
        id:
            "compendium-curator-table-filter-group",
        classes: [
            "dnd5e2",
            "cc-table-filter-group-app"
        ],
        window: {
            title:
                "COMPENDIUM_CURATOR.FilterGroups"
        },
        position: {
            width: 560,
            height: 520
        },
        actions: {
            create:
                this.#onCreate,
            update:
                this.#onUpdate,
            save:
                this.#onSave,
            cancel:
                this.#onCancel
        }
    };


    static PARTS = {
        body: {
            template:
                "modules/compendium-curator/templates/table-filter-group.hbs"
        }
    };


    static async createFromCurrentFilters(
        browserApp,
        categoryId,
        managerApp = null
    ) {

        const current =
            browserApp?._ccFilterGroupCreator;

        if (current?.rendered) {

            if (
                current.categoryId === categoryId
            ) {
                current.bringToFront();
                return null;
            }

            await current.close();

        }

        const creator =
            new TableFilterGroupApplication(
                browserApp,
                managerApp ??
                    browserApp?._ccTableManager ?? null,
                null,
                {
                    createMode: true,
                    categoryId
                }
            );

        browserApp._ccFilterGroupCreator =
            creator;

        creator.render({
            force: true
        });

        return null;

    }


    scheduleRefresh({
        immediate = false
    } = {}) {

        if (!this.isDraftMode)
            return;

        this._previewGeneration++;
        this._previewPending = true;
        this._previewError = false;

        this._setPreviewLoading(true);

        /*
         * Un render del Browser puede destruir el
         * enlace sobre el que D&D5e estaba preparando
         * un tooltip. Limpiamos cualquier tooltip
         * pendiente antes de que cambie el DOM.
         */
        game.tooltip?.clearPending?.();
        game.tooltip?.deactivate?.();

        clearTimeout(
            this._ccRefreshTimer
        );

        this._ccRefreshTimer =
            setTimeout(() => {

                this._ccRefreshTimer = null;

                if (!this.rendered)
                    return;

                void this._refreshLivePreview();

            }, immediate ? 0 : 180);

    }


    _setPreviewLoading(loading) {

        this._previewLoading =
            loading === true;

        if (!this.rendered)
            return;

        const indicator =
            this.element.querySelector(
                "[data-cc-preview-loading]"
            );

        if (indicator) {
            indicator.hidden =
                !this._previewLoading;
        }

        const preview =
            this.element.querySelector(
                "[data-cc-live-preview]"
            );

        preview?.classList.toggle(
            "is-loading",
            this._previewLoading
        );

        if (preview) {
            preview.setAttribute(
                "aria-busy",
                this._previewLoading
                    ? "true"
                    : "false"
            );

            const results =
                preview.querySelector(
                    ".cc-table-filter-group-live-results"
                );

            if (results) {
                results.style.opacity =
                    this._previewLoading
                        ? "0.45"
                        : "";
            }
        }

        const createButton =
            this.element.querySelector(
                '[data-action="create"], ' +
                '[data-action="update"]'
            );

        if (createButton) {

            createButton.disabled =
                this._previewLoading ||
                !this._previewSnapshot ||
                !this._isDraftNameValid();

        }

    }


    _isDraftNameValid() {
        const name = String(
            this._draftName ?? ""
        ).trim();

        return Boolean(name) &&
            !TableProfileStorageService
                .isCategoryGroupNameTaken(
                    this.categoryId,
                    name,
                    this.isEditMode
                        ? this.filterGroupId
                        : null
                );
    }


    async _refreshLivePreview() {

        if (
            !this.isDraftMode ||
            !this.rendered
        ) {
            return;
        }

        /*
         * Nunca ejecutamos dos consultas del
         * Browser a la vez. Si llega otro cambio
         * mientras una está trabajando, dejamos
         * marcada una nueva pasada y descartamos
         * el resultado antiguo.
         */
        if (this._previewRunning) {

            this._previewPending = true;

            return;

        }

        this._previewRunning = true;

        try {

            while (
                this.rendered &&
                this._previewPending
            ) {

                this._previewPending =
                    false;

                const generation =
                    this._previewGeneration;

                let draft;

                try {

                    draft =
                        await TableProfileService
                            .createContentDraft(
                                this.browserApp
                            );

                }
                catch (error) {

                    if (
                        generation !==
                        this._previewGeneration
                    ) {
                        this._previewPending =
                            true;

                        continue;
                    }

                    console.error(
                        "Compendium Curator | Error actualizando la vista previa del grupo de filtros.",
                        error
                    );

                    this._draft = null;
                    this._previewSnapshot = null;
                    this._previewError = true;

                    break;

                }

                if (
                    !this.rendered
                ) {
                    return;
                }

                if (
                    generation !==
                    this._previewGeneration
                ) {

                    this._previewPending =
                        true;

                    continue;

                }

                const filterGroups =
                    TableProfileService
                        .getFilterDisplayGroups(
                            this.browserApp,
                            draft?.browser
                                ?.filters ?? {}
                        );

                const browserTab = String(
                    draft?.browser?.tab ?? ""
                ).trim();
                const tabControl = browserTab
                    ? this.browserApp?.element
                        ?.querySelector(
                            `[data-application-part="tabs"] [data-tab="${CSS.escape(browserTab)}"]`
                        )
                    : null;

                if (browserTab) {
                    filterGroups.unshift({
                        key: "browserTab",
                        label: game.i18n.localize(
                            "COMPENDIUM_CURATOR.BrowserTab"
                        ),
                        single: true,
                        filterState: false,
                        value: String(
                            tabControl?.getAttribute(
                                "aria-label"
                            ) ??
                            tabControl?.getAttribute(
                                "data-tooltip"
                            ) ??
                            browserTab
                        ).trim(),
                        entries: []
                    });
                }

                filterGroups.unshift({
                    key: "browserMode",
                    label: game.i18n.localize(
                        "COMPENDIUM_CURATOR.BrowserMode"
                    ),
                    single: true,
                    filterState: false,
                    value: game.i18n.localize(
                        draft?.browser?.advanced
                            ? "COMPENDIUM_CURATOR.AdvancedMode"
                            : "COMPENDIUM_CURATOR.BasicMode"
                    ),
                    entries: []
                });

                /*
                 * Construimos las mismas filas visuales
                 * usadas por el resto de Curator, pero
                 * únicamente con los índices que el
                 * Compendium Browser ya tiene en memoria.
                 * No resolvemos cientos de documentos con
                 * fromUuid() durante la vista previa.
                 */
                const preview =
                    prepareLivePreviewEntries(
                        draft?.matches ?? []
                    );

                if (
                    generation !==
                    this._previewGeneration
                ) {

                    this._previewPending =
                        true;

                    continue;

                }

                const matchCount =
                    Number(
                        draft?.includedCount ??
                        preview.total
                    );

                this._draft =
                    draft ?? null;

                this._previewSnapshot = {
                    filterGroups,
                    hasFilters:
                        filterGroups.length > 0,
                    matches:
                        preview.entries,
                    previewCount:
                        preview.entries.length,
                    previewTruncated:
                        matchCount >
                        preview.entries.length,
                    matchCount,
                    hasMatches:
                        matchCount > 0
                };

            }

        }
        finally {

            this._previewRunning =
                false;

            if (!this.rendered)
                return;

            if (this._previewPending) {

                void this
                    ._refreshLivePreview();

                return;

            }

            this._setPreviewLoading(false);

            this.render({
                force: true
            });

        }

    }


    async _prepareContext(options) {

        const context =
            await super._prepareContext(options);

        context.isCreateMode =
            this.isCreateMode;

        context.isEditMode =
            this.isEditMode;

        context.isDraftMode =
            this.isDraftMode;

        context.draftAction =
            this.isEditMode
                ? "update"
                : "create";

        context.draftSubmitLabel =
            "COMPENDIUM_CURATOR.Save";

        if (this.isDraftMode) {

            const editedGroup =
                this.isEditMode
                    ? TableProfileStorageService
                        .getCategoryFilterGroup(
                            this.categoryId,
                            this.filterGroupId
                        )
                    : null;

            if (
                this.isEditMode &&
                !editedGroup
            ) {
                context.exists = false;
                return context;
            }

            context.exists = true;

            context.filterGroupName =
                this._draftName ||
                editedGroup?.name || "";

            if (!this._draftName && editedGroup?.name) {
                this._draftName = editedGroup.name;
            }

            context.nameValid =
                this._isDraftNameValid();

            const profile =
                this.profileId
                    ? TableProfileStorageService
                        .getProfiles()?.[
                            this.profileId
                        ]
                    : null;

            context.profileName =
                profile?.name ?? "";

            context.linkToProfile =
                Boolean(profile);

            const snapshot =
                this._previewSnapshot ?? {
                    filterGroups: [],
                    hasFilters: false,
                    matches: [],
                    previewCount: 0,
                    previewTruncated: false,
                    matchCount: 0,
                    hasMatches: false
                };

            context.filterGroups =
                snapshot.filterGroups;

            context.hasFilters =
                snapshot.hasFilters;

            context.matches =
                snapshot.matches;

            context.previewCount =
                snapshot.previewCount;

            context.previewTruncated =
                snapshot.previewTruncated;

            context.matchCount =
                snapshot.matchCount;

            context.hasMatches =
                snapshot.hasMatches;

            context.isPreviewLoading =
                this._previewLoading ||
                !this._previewSnapshot;

            return context;

        }

        const profile =
            TableProfileStorageService
                .getProfiles()?.[this.profileId];

        if (!profile) {
            context.exists = false;
            return context;
        }

        context.exists = true;
        context.profileName = profile.name;

        const selectedIds =
            new Set(
                profile.filterGroupIds ?? []
            );

        const profiles =
            Object.values(
                TableProfileStorageService
                    .getProfiles()
            );

        context.groups =
            Object.values(
                TableProfileStorageService
                    .getFilterGroups()
            )
                .map(group => {

                    const useCount =
                        profiles.filter(
                            usedProfile =>
                                Array.from(
                                    usedProfile
                                        .filterGroupIds ?? []
                                ).includes(group.id)
                        ).length;

                    return {
                        id: group.id,
                        name: group.name,
                        checked:
                            selectedIds.has(group.id),
                        matchCount:
                            new Set([
                                ...Array.from(
                                    group.groups ?? []
                                ).flatMap(filter => [
                                    ...(filter.matches ?? []),
                                    ...(filter.manualIncludes ?? [])
                                ])
                            ]).size,
                        useCount
                    };

                })
                .sort((a, b) =>
                    String(a.name ?? "")
                        .localeCompare(
                            String(b.name ?? ""),
                            game.i18n.lang,
                            {
                                sensitivity: "base"
                            }
                        )
                );

        context.hasGroups =
            context.groups.length > 0;

        context.selectedCount =
            context.groups.filter(
                group => group.checked
            ).length;

        return context;

    }


    async _onRender(context, options) {

        await super._onRender(
            context,
            options
        );

        if (this.isDraftMode) {

            const nameInput =
                this.element.querySelector(
                    '[name="filterGroupName"]'
                );

            nameInput?.addEventListener(
                "input",
                event => {
                    this._draftName = String(
                        event.target?.value ?? ""
                    );
                    this._setPreviewLoading(
                        this._previewLoading
                    );
                }
            );

            if (
                this.isCreateMode &&
                !this._didInitialFocus
            ) {
                this._didInitialFocus = true;
                nameInput?.focus();
            }

            activateDnd5eDocumentEntries(
                this.element
            );

            this._setPreviewLoading(
                context.isPreviewLoading
            );

            if (
                !this._previewSnapshot &&
                !this._previewError &&
                !this._previewRunning &&
                this._ccRefreshTimer === null
            ) {
                this.scheduleRefresh({
                    immediate: true
                });
            }

            return;

        }

        const inputs =
            Array.from(
                this.element.querySelectorAll(
                    '[name="filterGroupIds"]'
                )
            );

        const countElement =
            this.element.querySelector(
                "[data-cc-selected-count]"
            );

        const refreshCount = () => {

            if (!countElement)
                return;

            const count =
                inputs.filter(
                    input => input.checked
                ).length;

            countElement.textContent =
                game.i18n.format(
                    "COMPENDIUM_CURATOR.FilterGroupCount",
                    { count }
                );

        };

        for (const input of inputs) {
            input.addEventListener(
                "change",
                refreshCount
            );
        }

    }


    _refreshParentApplications() {

        if (this.managerApp?.rendered) {
            this.managerApp.render({
                force: true
            });
        }

        if (this.managerApp?.managerApp?.rendered) {
            this.managerApp.managerApp.render({
                force: true
            });
        }

        const groupEditor =
            this.managerApp
                ?._filterGroupEditor;

        if (
            groupEditor?.rendered &&
            groupEditor !== this &&
            groupEditor.profileId ===
                this.profileId
        ) {
            groupEditor.render({
                force: true
            });
        }

        const applications = [
            this.managerApp?._profileExclusions
        ];

        for (
            const application
            of applications
        ) {

            if (
                application?.rendered &&
                application.profileId ===
                    this.profileId
            ) {
                application.render({
                    force: true
                });
            }

        }

        const inclusions =
            this.managerApp
                ?._filterGroupInclusions;

        if (
            inclusions?.rendered &&
            inclusions.filterGroupId ===
                this.editFilterGroupId
        ) {
            inclusions.render({
                force: true
            });
        }

    }


    static async #onCreate() {

        if (!this.isCreateMode)
            return;

        const nameInput =
            this.element.querySelector(
                '[name="filterGroupName"]'
            );

        const name =
            String(
                nameInput?.value ??
                this._draftName ??
                ""
            ).trim();

        if (!name) {
            ui.notifications.warn(
                game.i18n.localize(
                    "COMPENDIUM_CURATOR.FilterGroupNameRequired"
                )
            );
            nameInput?.focus();
            return;
        }

        if (
            TableProfileStorageService
                .isCategoryGroupNameTaken(
                    this.categoryId,
                    name
                )
        ) {
            ui.notifications.warn(
                game.i18n.localize(
                    "COMPENDIUM_CURATOR.FilterGroupNameTaken"
                )
            );
            nameInput?.focus();
            nameInput?.select();
            return;
        }

        /*
         * Mientras haya una consulta pendiente
         * no permitimos guardar una instantánea
         * que ya no corresponde a los filtros
         * visibles.
         */
        if (
            this._previewLoading ||
            this._previewRunning ||
            this._previewPending ||
            !this._draft
        ) {
            return;
        }

        const draft =
            this._draft;

        const filterGroup = {
            name,
            browser:
                draft.browser,
            matches:
                draft.matches
        };

        try {

            await TableProfileStorageService
                .addCategoryFilterGroup(
                    this.categoryId,
                    filterGroup
                );

        }
        catch (error) {

            if (
                error?.message ===
                    "FILTER_GROUP_NAME_TAKEN"
            ) {
                ui.notifications.warn(
                    game.i18n.localize(
                        "COMPENDIUM_CURATOR.FilterGroupNameTaken"
                    )
                );
                nameInput?.focus();
                nameInput?.select();
                return;
            }

            throw error;

        }

        this._refreshParentApplications();

        ui.notifications.info(
            game.i18n.localize(
                "COMPENDIUM_CURATOR.FilterGroupSaved"
            )
        );

        await this.close();

    }


    static async #onUpdate() {

        if (!this.isEditMode)
            return;

        if (
            this._previewLoading ||
            this._previewRunning ||
            this._previewPending ||
            !this._draft
        ) {
            return;
        }

        const name = String(
            this.element.querySelector(
                '[name="filterGroupName"]'
            )?.value ?? this._draftName ?? ""
        ).trim();

        if (!name || !this._isDraftNameValid())
            return;

        await TableProfileStorageService
            .updateCategoryFilterGroup(
                this.categoryId,
                this.filterGroupId,
                {
                    name,
                    browser: this._draft.browser,
                    matches: this._draft.matches
                }
            );

        await this.close();

        this._refreshParentApplications();

        this.managerApp
            ?._refreshApplicationsForFilterGroup(
                this.categoryId
            );

        ui.notifications.info(
            game.i18n.localize(
                "COMPENDIUM_CURATOR.FilterGroupCriteriaSaved"
            )
        );

    }


    static async #onSave() {

        if (this.isDraftMode)
            return;

        const selectedIds =
            Array.from(
                this.element.querySelectorAll(
                    '[name="filterGroupIds"]:checked'
                )
            )
                .map(input => input.value);

        await TableProfileFilterGroupLinkService
            .setProfileFilterGroups(
                this.profileId,
                selectedIds
            );

        this._refreshParentApplications();

        await this.close();

    }


    static async #onCancel() {
        await this.close();
    }


    async _preClose(options) {

        clearTimeout(
            this._ccRefreshTimer
        );

        this._previewGeneration++;
        this._previewPending = false;

        if (
            this._browserRenderHook !== null
        ) {
            Hooks.off(
                "renderApplicationV2",
                this._browserRenderHook
            );
            this._browserRenderHook = null;
        }

        if (
            this._closeApplicationHook !== null
        ) {
            Hooks.off(
                "closeApplicationV2",
                this._closeApplicationHook
            );
            this._closeApplicationHook = null;
        }

        if (
            this._browserFilterInputHandler
        ) {

            document.removeEventListener(
                "input",
                this._browserFilterInputHandler,
                true
            );

            document.removeEventListener(
                "change",
                this._browserFilterInputHandler,
                true
            );

            this._browserFilterInputHandler =
                null;

        }

        if (
            this.browserApp
                ?._ccFilterGroupCreator ===
            this
        ) {
            this.browserApp
                ._ccFilterGroupCreator = null;
        }

        if (
            this.browserApp
                ?._ccFilterGroupCriteriaEditor ===
            this
        ) {
            this.browserApp
                ._ccFilterGroupCriteriaEditor = null;
        }

        await super._preClose(options);

    }

}
