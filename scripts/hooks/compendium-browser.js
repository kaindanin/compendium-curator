import { debug } from "../debug.js";
import { CuratorState } from "../state/curator-state.js";
import { StorageService } from "../services/storage-service.js";
import { MODULE_ID, DUPLICATE_PRIORITY_SETTING, STORAGE_CHANGED_HOOK } from "../settings.js";
import { TableManagerApplication } from "../applications/table-manager-application.js";
import { ObjectOverrideManagerApplication } from "../applications/object-override-manager-application.js";
import { ensureDnd5eDistributionIndexes } from "../ui/dnd5e-document-list.js";
import {
    OBJECT_OVERRIDES_CHANGED_HOOK
} from "../settings.js";
import {
    projectCompendiumBrowserResults
} from "../overrides/object-override-projection.js";
import {
    CompendiumBrowserContextMenuController
} from "../services/compendium-context-menu-service.js";
import {
    installCompendiumBrowserOverrideFiltering
} from "../overrides/object-override-filter-projection.js";
import {
    buildDuplicateReviewSets,
    duplicateReviewColumns,
    duplicateReviewExplanation,
    duplicateReviewFields,
    duplicateProvenance,
    duplicateRulesKey,
    duplicateIdentityFor,
    duplicateRowControl,
    matchesDuplicateProfileFilter,
    preferredReviewDuplicate,
    summarizeDuplicateTranslations
} from "../services/duplicate-review-service.js";

import { duplicateToolbarState, supportsTranslationReview } from "../ui/curator-toolbar-state.js";

const openCompendiumBrowsers = new Set();
const duplicateIdentityCache = new Map();
const duplicateTranslationCache = new Map();
const duplicateTranslatedNameCache = new Map();
const duplicateReviewIdentityCache = new Map();
const PROFILE_DIALOG_CLASSES = [ "cc-profile-dialog" ];

function canCurate() {

    return game.user.can("SETTINGS_MODIFY");

}

function refreshTableProfilePreview(app) {

    app._ccTableManager
        ?.refreshProfileEditor();

}

function localize(key) {

    return game.i18n.localize(
        `COMPENDIUM_CURATOR.${key}`
    );

}

function format(key, data) {

    return game.i18n.format(
        `COMPENDIUM_CURATOR.${key}`,
        data
    );

}

export function registerCompendiumBrowserHooks() {

    Hooks.once("ready", () => {
        installCompendiumBrowserOverrideFiltering();
    });

    for (const documentName of [ "Item", "Actor" ]) {

        for (const operation of [ "create", "update", "delete" ]) {

            Hooks.on(`${operation}${documentName}`, document => {

                invalidateDuplicateCaches(document?.uuid);

            });

        }

    }

    Hooks.on("renderApplicationV2", app => {

        restrictCheckboxItemTooltips(app.element);

        if (app.constructor.name !== "CompendiumBrowser")
            return;

        openCompendiumBrowsers.add(app);

        debug("Compendium Browser renderizado");

        onRenderCompendiumBrowser(app);

    });

    Hooks.on("closeApplicationV2", app => {

        if (app.constructor.name !== "CompendiumBrowser")
            return;

        app._ccResultsObserver?.disconnect();
        app._ccResultsObserver = null;
        app._ccContextMenuController?.dispose();
        app._ccContextMenuController = null;

        if (app._ccProfileMenuOutsideHandler) {

            document.removeEventListener(
                "pointerdown",
                app._ccProfileMenuOutsideHandler,
                true
            );

            app._ccProfileMenuOutsideHandler =
                null;

        }

        /*
        * Las ventanas de gestión pertenecen
        * al Navegador de Compendios.
        */
        const tableManager =
            app._ccTableManager;

        app._ccTableManager = null;

        if (tableManager?.rendered)
            void tableManager.close();

        openCompendiumBrowsers.delete(app);

        debug("Compendium Browser cerrado");

    });

    Hooks.on(STORAGE_CHANGED_HOOK, () => {

        refreshOpenCompendiumBrowsers();

    });

    Hooks.on(OBJECT_OVERRIDES_CHANGED_HOOK, () => {
        for (const app of openCompendiumBrowsers) {
            void app.render({
                parts: ["filters", "results"]
            });
        }
    });

}

function refreshOpenCompendiumBrowsers() {

    for (const app of openCompendiumBrowsers) {

        if (!app.element?.isConnected) {

            openCompendiumBrowsers.delete(app);

            continue;

        }

        const previous = app._ccHiddenUuids ?? new Set();
        const next = new Set(StorageService.getHiddenUuids());
        app._ccHiddenUuids = next;
        const scopeChanged = app._ccHiddenFilter !== 0 &&
            (previous.size !== next.size || [...previous].some(uuid => !next.has(uuid)));

        refreshCompendiumBrowser(app);
        if (scopeChanged && app._ccDuplicatesOnly && canCurate()) void refreshDuplicateFilter(app);

    }

}

function refreshCompendiumBrowser(app) {

    /*
     * Los usuarios sin permisos nunca pueden conservar
     * estados que revelen contenido oculto.
     */
    if (!canCurate()) {

        app._ccHiddenFilter = -1;
        app._ccCuratorMode = false;

        app.element
            .querySelector(".cc-toolbar-container")
            ?.remove();

    }

    clearSelection(app);

    if (canCurate())
        createModeToolbar(app);

    if (canCurate())
        createHiddenFilter(app);

    if (canCurate())
        registerDuplicateFilterDeactivation(app);

    updateCuratorMode(app);

    if (canCurate())
        refreshToolbar(app);

}

function waitForPaint() {

    return new Promise(resolve => {

        requestAnimationFrame(() => {
            requestAnimationFrame(resolve);
        });

    });

}

function yieldDuplicateScan() {
    // Let input and rendering run without tying each batch to the frame rate.
    const scheduler = globalThis.scheduler;
    return typeof scheduler?.yield === "function"
        ? scheduler.yield()
        : new Promise(resolve => setTimeout(resolve, 0));
}

function onRenderCompendiumBrowser(app) {

    app._ccHiddenFilter ??= -1;
    app._ccHiddenUuids ??= new Set(
        StorageService.getHiddenUuids()
    );
    app._ccCuratorMode ??= false;

    app._ccDuplicatesOnly ??= false;
    app._ccDuplicatesReady ??= false;
    app._ccDuplicateUuids ??= new Set();
    app._ccPossibleDuplicatesOnly ??= false;
    app._ccPossibleDuplicateUuids ??= new Set();
    app._ccPossibleDuplicateGroupByUuid ??= new Map();
    app._ccPossiblePreferredUuids ??= new Set();
    app._ccTranslationConflictsOnly ??= false;
    app._ccTranslationReviewKind ??= "different";
    app._ccTranslationConflictUuids ??= new Set();
    app._ccTranslationOriginalUuids ??= new Set();
    app._ccDuplicateGeneration ??= 0;
    app._ccDuplicateRefreshTimer ??= null;
    app._ccCalculatingDuplicates ??= false;
    app._ccSelectingAll ??= false;
    app._ccFillingVisibleResults ??= false;
    app._ccFillVisiblePromise ??= null;
    app._ccVisibleFillTimer ??= null;
    app._ccFillVisibleResultsElement ??= null;
    app._ccDuplicateOriginalOrder = new Map();
    app._ccTableManagerLocked ??= false;
    app._ccRefreshToolbar ??=
        () => {

            if (!app.element?.isConnected)
                return;

            refreshToolbar(app);

        };

    /*
     * Un render completo indica que el navegador ha cambiado
     * de tipo, pestaña o filtros. Duplicados es deliberadamente
     * una acción manual y nunca se recalcula a espaldas del usuario.
     */
    if (app._ccDuplicatesOnly)
        deactivateDuplicateMode(app);

    app._ccResultsFullyLoaded = false;
    app._ccLoadingAllResults ??= false;
    app._ccLoadAllPromise ??= null;

    /*
     * Un usuario sin permisos nunca puede revelar ocultos
     * ni entrar en modo Curador.
     */
    if (!canCurate()) {

        app._ccHiddenFilter = -1;
        app._ccCuratorMode = false;

        app.element
            .querySelector(".cc-toolbar-container")
            ?.remove();

    }

    clearSelection(app);

    app._ccContextMenuController ??=
        new CompendiumBrowserContextMenuController(app);
    app._ccContextMenuController.bind(app.element);

    observeCompendiumResults(app);
    projectCompendiumBrowserResults(app.element);

    if (canCurate())
        createModeToolbar(app);

    if (canCurate())
        createHiddenFilter(app);

    if (canCurate())
        registerDuplicateFilterDeactivation(app);

    updateCuratorMode(app);

    if (canCurate())
        refreshToolbar(app);

    refreshDuplicateBusyState(app);

    refreshTableProfilePreview(app);

}

function observeCompendiumResults(app) {

    /*
     * Evita crear varios observadores sobre la misma aplicación.
     */
    app._ccResultsObserver?.disconnect();

    const observer = new MutationObserver(mutations => {

        let itemsChanged = false;

        for (const mutation of mutations) {

            for (const node of mutation.addedNodes) {

                if (!(node instanceof Element))
                    continue;

                /*
                 * Se ha añadido directamente una entrada.
                 */
                if (node.matches(
                    ".item-list > .item[data-uuid]"
                )) {

                    updateItem(app, node);
                    itemsChanged = true;

                }

                /*
                 * Se ha añadido un contenedor con varias entradas.
                 */
                const items = node.querySelectorAll(
                    ".item-list > .item[data-uuid]"
                );

                if (items.length > 0)
                    itemsChanged = true;

                for (const item of items)
                    updateItem(app, item);

            }

            /*
             * Si desaparecen entradas al filtrar o cambiar
             * de categoría, actualizamos el checkbox maestro.
             */
            for (const node of mutation.removedNodes) {

                if (!(node instanceof Element))
                    continue;

                if (
                    node.matches(
                        ".item-list > .item[data-uuid]"
                    ) ||
                    node.querySelector(
                        ".item-list > .item[data-uuid]"
                    )
                ) {
                    itemsChanged = true;
                }

            }

        }

        if (
            itemsChanged &&
            !app._ccLoadingAllResults
        ) {

            app._ccResultsFullyLoaded = false;

            if (app._ccDuplicatesOnly)
                deactivateDuplicateMode(app, { restoreOrder: true });

            scheduleVisibleResultsFill(app);

        }

        /*
         * No reaccionamos a los cambios provocados por nuestros
         * propios checkboxes, botones o barras.
         */
        if (!itemsChanged)
            return;

        projectCompendiumBrowserResults(app.element);
        createMasterCheckbox(app);
        refreshMasterCheckbox(app);

    });

    observer.observe(app.element, {
        childList: true,
        subtree: true
    });

    app._ccResultsObserver = observer;

}

function updateCuratorMode(app) {

    const items = app.element.querySelectorAll(
        ".item-list > .item"
    );

    for (const item of items)
        updateItem(app, item);

    createMasterCheckbox(app);
    refreshMasterCheckbox(app);
    scheduleVisibleResultsFill(app);
    refreshTableProfilePreview(app);

}

function restrictCheckboxItemTooltips(root) {

    if (!root)
        return;

    const items = root.querySelectorAll(
        ".item-list > .item"
    );

    for (const item of items) {

        const checkbox = item.querySelector(
            '.item-controls dnd5e-checkbox, ' +
            '.item-controls input[type="checkbox"]'
        );

        if (!checkbox)
            continue;

        restrictItemTooltip(item);

    }

}

function restrictItemTooltip(item) {

    const itemName = item.querySelector(".item-name");

    if (!itemName)
        return;

    const tooltipSources = [
        item,
        item.querySelector(".item-row")
    ].filter(Boolean);

    for (const source of tooltipSources) {

        for (const attribute of [...source.attributes]) {

            if (!attribute.name.startsWith("data-tooltip"))
                continue;

            itemName.setAttribute(
                attribute.name,
                attribute.value
            );

            source.removeAttribute(attribute.name);

        }

    }

    /*
     * Cancela cualquier tooltip pendiente al entrar
     * en la columna de controles.
     */
    const controls = item.querySelector(".item-controls");

    if (
        controls &&
        !controls.dataset.ccTooltipGuard
    ) {

        controls.dataset.ccTooltipGuard = "true";

        controls.addEventListener("pointerenter", () => {

            game.tooltip.clearPending();
            game.tooltip.deactivate();

        });

    }

}

function translationAuditActive(app) {
    return Boolean(app._ccDuplicatesOnly && app._ccTranslationConflictsOnly && canCurate() &&
        supportsTranslationReview(game.i18n.lang));
}

function translationAuditUuids(app) {
    return app._ccTranslationReviewKind === "original"
        ? app._ccTranslationOriginalUuids
        : app._ccTranslationConflictUuids;
}

function updateItem(app, item) {

    restrictItemTooltip(item);

    item.querySelector(".cc-checkbox")?.remove();

    const uuid = item.dataset.uuid;
    const hidden = app._ccHiddenUuids?.has(uuid) ??
        StorageService.isHidden(uuid);

    item.classList.toggle(
        "cc-hidden-entry",
        hidden
    );

    const translationAudit = translationAuditActive(app);
    const hiddenByProfile = !matchesDuplicateProfileFilter(hidden, app._ccHiddenFilter);

    const hiddenByDuplicates = app._ccDuplicatesOnly && app._ccDuplicatesReady &&
        !app._ccDuplicateUuids.has(uuid) && !app._ccPossibleDuplicateUuids.has(uuid);
    const hiddenByTranslationConflict = translationAudit && app._ccDuplicatesReady &&
        !translationAuditUuids(app).has(uuid);

    item.hidden =
        hiddenByProfile ||
        hiddenByDuplicates ||
        hiddenByTranslationConflict;

    const control = duplicateRowControl({
        curating: app._ccCuratorMode && canCurate() && !translationAudit,
        reviewing: app._ccDuplicatesOnly && app._ccDuplicatesReady && app._ccPossibleDuplicateUuids.has(uuid),
        visible: !item.hidden, hidden
    });

    if (control !== "checkbox") CuratorState.getSelection(app).delete(uuid);
    updatePossibleDuplicateItem(app, item, uuid, control === "review");
    if (control !== "checkbox") return;

    const checkbox = document.createElement("input");

    checkbox.type = "checkbox";
    checkbox.className = "cc-checkbox";

    checkbox.checked = CuratorState.getSelection(app).has(uuid);

    checkbox.disabled = app._ccTableManagerLocked === true;

    checkbox.addEventListener("change", () => {

        const selection =
            CuratorState.getSelection(app);

        if (checkbox.checked)
            selection.add(uuid);
        else
            selection.delete(uuid);

        refreshToolbar(app);
        refreshMasterCheckbox(app);
        refreshTableProfilePreview(app);

        debug(selection);

    });

    const controls = item.querySelector(".item-controls");

    controls?.appendChild(checkbox);

}

function updatePossibleDuplicateItem(app, item, uuid, needsReview) {
    const existing = item.querySelector(".cc-duplicate-review-inline");
    if (!needsReview) {
        existing?.remove();
        return;
    }
    const host = item.querySelector(".item-controls");
    if (!host || existing) return;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "cc-duplicate-review-inline cc-compact-toolbar-button";
    button.title = localize("DuplicateReviewTitle");
    button.setAttribute("aria-label", button.title);
    const icon = document.createElement("i");
    icon.className = "fa-solid fa-magnifying-glass";
    icon.setAttribute("aria-hidden", "true");
    button.append(icon);
    button.addEventListener("click", event => {
        event.preventDefault();
        event.stopPropagation();
        if (!app._ccSelectingAll && !app._ccTableManagerLocked) {
            void openDuplicateReviewDialog(app, uuid).catch(reportDuplicateReviewError);
        }
    });
    host.append(button);
}

function clearSelection(app) {

    CuratorState.getSelection(app).clear();

    app.element
        .querySelectorAll(".cc-checkbox")
        .forEach(checkbox => {
            checkbox.checked = false;
        });

    const toolbar =
        app.element.querySelector(".cc-toolbar");

    if (toolbar)
        refreshToolbar(app);

    refreshMasterCheckbox(app);

}

function getToolbarContainer(app) {

    let container = app.element.querySelector(
        ".cc-toolbar-container"
    );

    if (container)
        return container;

    const scrollContainer = app.element.querySelector(
        ".items-list.browser-results"
    );

    if (!scrollContainer)
        return null;

    container = document.createElement("div");
    container.className = "cc-toolbar-container";

    /*
     * Se inserta fuera del contenedor que tiene el scroll,
     * pero dentro del panel de resultados.
     */
    scrollContainer.insertAdjacentElement(
        "beforebegin",
        container
    );

    return container;

}

function normalizeDuplicateName(name) {

    return String(name ?? "")
        .normalize("NFKC")
        .trim()
        .replace(/\s+/g, " ")
        .toLocaleLowerCase("en");

}

function invalidateDuplicateCaches(uuid = null) {

    if (!uuid) {

        duplicateIdentityCache.clear();
        duplicateTranslationCache.clear();
        duplicateTranslatedNameCache.clear();
        duplicateReviewIdentityCache.clear();

        return;

    }

    duplicateIdentityCache.delete(uuid);
    duplicateTranslationCache.delete(uuid);
    duplicateTranslatedNameCache.delete(uuid);
    duplicateReviewIdentityCache.delete(uuid);

}

async function getDuplicateIdentity(uuid) {

    if (
        duplicateIdentityCache.has(uuid) &&
        duplicateTranslationCache.has(uuid) &&
        duplicateTranslatedNameCache.has(uuid) &&
        duplicateReviewIdentityCache.has(uuid)
    ) {
        return duplicateIdentityCache.get(uuid);
    }

    const document = await fromUuid(uuid);

    if (!document) {

        duplicateIdentityCache.set(uuid, null);
        duplicateTranslationCache.set(uuid, false);
        duplicateTranslatedNameCache.set(uuid, null);
        duplicateReviewIdentityCache.set(uuid, null);

        return null;

    }

    const originalName =
        document.flags?.babele?.originalName ??
        document.name;

    duplicateReviewIdentityCache.set(uuid, {
        originalName,
        displayName: document.name,
        documentName: document.documentName,
        type: document.type,
        ...duplicateProvenance(document, uuid, getDuplicateSourceInfo(uuid)?.id),
        rulesKey: duplicateRulesKey(document, originalName),
        sourceLabel: document.system?.source?.book || document.system?.source?.custom,
        fields: duplicateReviewFields(document),
        typeLabel: document.system?.type?.label || game.i18n.localize(CONFIG[document.documentName]?.typeLabels?.[document.type] || document.type || ""),
        rangeUnit: document.system?.range?.units
    });

    const hasTranslation =
        Boolean(document.flags?.babele?.originalName) &&
        normalizeDuplicateName(document.name) !==
            normalizeDuplicateName(originalName);

    duplicateTranslationCache.set(
        uuid,
        hasTranslation
    );

    duplicateTranslatedNameCache.set(
        uuid,
        hasTranslation
            ? normalizeDuplicateName(document.name)
            : null
    );

    const identity = duplicateIdentityFor(document, originalName, uuid);

    duplicateIdentityCache.set(uuid, identity);

    return identity;

}

async function calculateDuplicateUuids(app, generation) {

    const items = Array.from(
        app.element.querySelectorAll(
            ".item-list > .item[data-uuid]"
        )
    );

    /*
     * Solo participan en el cálculo las entradas que el
     * usuario podría ver según el estado de "Mostrar ocultos".
     */
    const candidates = items.filter(item => {
        const uuid = item.dataset.uuid;
        const hidden = app._ccHiddenUuids?.has(uuid) ?? StorageService.isHidden(uuid);
        return matchesDuplicateProfileFilter(hidden, app._ccHiddenFilter);
    });

    const reviewEntries = [];

    app._ccDuplicateScanProgress = { processed: 0, total: candidates.length };
    refreshLoadingIndicator(app);

    /*
     * Procesamos por bloques para no lanzar cientos o miles
     * de lecturas de compendio simultáneamente.
     */
    const batchSize = 50;

    for (
        let index = 0;
        index < candidates.length;
        index += batchSize
    ) {

        if (
            !app._ccDuplicatesOnly ||
            app._ccDuplicateGeneration !== generation
        ) {
            return null;
        }

        const batch =
            candidates.slice(
                index,
                index + batchSize
            );

        const identities =
            await Promise.all(
                batch.map(async item => ({
                    uuid: item.dataset.uuid,
                    displayName: item.querySelector(".item-name .title")?.textContent?.trim(),
                    identity:
                        await getDuplicateIdentity(
                            item.dataset.uuid
                        )
                }))
            );

        if (
            !app._ccDuplicatesOnly ||
            app._ccDuplicateGeneration !== generation
        ) {
            return null;
        }

        for (const { uuid, displayName, identity } of identities) {

            if (!identity)
                continue;

            const review = duplicateReviewIdentityCache.get(uuid);
            if (review) reviewEntries.push({ ...review,
                displayName: displayName || review.displayName,
                uuid,
                identity
            });

        }

        app._ccDuplicateScanProgress.processed += batch.length;
        refreshLoadingIndicator(app);

        if (index + batchSize < candidates.length) await yieldDuplicateScan();

    }

    return buildDuplicateReviewSets(reviewEntries, StorageService.getDuplicateExclusions());

}

function calculateTranslationAudit(app) {
    const rows = Array.from(app._ccDuplicateUuids, uuid => ({
        ...duplicateReviewIdentityCache.get(uuid),
        uuid,
        identity: duplicateIdentityCache.get(uuid),
        translatedName: duplicateTranslatedNameCache.get(uuid)
    }));
    return summarizeDuplicateTranslations(rows, app._ccDuplicateUuids);
}

function rememberDuplicateItemOrder(app) {

    const order =
        app._ccDuplicateOriginalOrder ??= new Map();

    const lists =
        app.element.querySelectorAll(".item-list");

    for (const list of lists) {

        const items = Array.from(
            list.querySelectorAll(
                ":scope > .item[data-uuid]"
            )
        );

        for (
            let index = 0;
            index < items.length;
            index++
        ) {

            const uuid = items[index].dataset.uuid;

            if (!order.has(uuid))
                order.set(uuid, index);

        }

    }

}

function restoreDuplicateItemOrder(
    app,
    clear = false
) {

    const order =
        app._ccDuplicateOriginalOrder;

    if (!order?.size) {

        if (clear)
            app._ccDuplicateOriginalOrder = new Map();

        return;

    }

    app._ccResultsObserver?.disconnect();

    try {

        const lists =
            app.element.querySelectorAll(".item-list");

        for (const list of lists) {

            const items = Array.from(
                list.querySelectorAll(
                    ":scope > .item[data-uuid]"
                )
            );

            items.sort((a, b) => {

                const aOrder =
                    order.get(a.dataset.uuid);

                const bOrder =
                    order.get(b.dataset.uuid);

                if (
                    aOrder === undefined &&
                    bOrder === undefined
                ) {
                    return 0;
                }

                if (aOrder === undefined)
                    return 1;

                if (bOrder === undefined)
                    return -1;

                return aOrder - bOrder;

            });

            for (const item of items)
                list.appendChild(item);

        }

    }
    finally {

        if (clear)
            app._ccDuplicateOriginalOrder = new Map();

        observeCompendiumResults(app);

    }

}

function groupDuplicateItems(app) {

    if (
        !app._ccDuplicatesOnly ||
        !app._ccDuplicatesReady
    ) {
        return;
    }

    rememberDuplicateItemOrder(app);

    const lists =
        app.element.querySelectorAll(".item-list");

    app._ccResultsObserver?.disconnect();

    try {

        for (const list of lists) {

            /*
             * En este punto la lista está todavía en el
             * orden alfabético original de Foundry.
             */
            const items = Array.from(
                list.querySelectorAll(
                    ":scope > .item[data-uuid]"
                )
            );

            const groups = new Map();

            for (const item of items) {

                const uuid = item.dataset.uuid;

                const identity = app._ccDuplicateUuids.has(uuid)
                    ? duplicateIdentityCache.get(uuid)
                    : app._ccPossibleDuplicateGroupByUuid.get(uuid);

                if (!identity)
                    continue;

                let group = groups.get(identity);

                if (!group) {

                    group = [];
                    groups.set(identity, group);

                }

                group.push(item);

            }

            /*
             * Relaciona cada entrada duplicada con
             * el grupo al que pertenece.
             */
            const itemGroups = new Map();
            const groupData = new Map();

            for (
                const [identity, group]
                of groups
            ) {

                if (group.length < 2)
                    continue;

                /*
                 * Las traducciones van primero.
                 * Dentro de cada bloque conservamos
                 * el orden alfabético de Foundry.
                 */
                const translated =
                    group.filter(item =>
                        duplicateTranslationCache.get(
                            item.dataset.uuid
                        ) === true
                    );

                const untranslated =
                    group.filter(item =>
                        duplicateTranslationCache.get(
                            item.dataset.uuid
                        ) !== true
                    );

                const orderedGroup = [
                    ...translated,
                    ...untranslated
                ];

                /*
                 * Si existe alguna traducción, la primera
                 * traducción en el orden alfabético normal
                 * determina dónde aparecerá todo el grupo.
                 *
                 * Si no existe ninguna, usamos la primera
                 * copia original.
                 */
                const anchor =
                    translated[0] ??
                    group[0];

                groupData.set(identity, {
                    anchor,
                    items: orderedGroup
                });

                for (const item of group)
                    itemGroups.set(item, identity);

            }

            const finalOrder = [];
            const emittedGroups = new Set();

            /*
             * Reconstruimos el orden general.
             *
             * Las copias que aparecían antes que la
             * traducción se omiten temporalmente.
             * Cuando alcanzamos la traducción principal,
             * insertamos todo el grupo junto.
             */
            for (const item of items) {

                const identity =
                    itemGroups.get(item);

                if (!identity) {

                    finalOrder.push(item);

                    continue;

                }

                if (emittedGroups.has(identity))
                    continue;

                const data =
                    groupData.get(identity);

                if (!data)
                    continue;

                if (item !== data.anchor)
                    continue;

                finalOrder.push(
                    ...data.items
                );

                emittedGroups.add(identity);

            }

            for (const item of finalOrder)
                list.appendChild(item);

        }

    }
    finally {

        observeCompendiumResults(app);

    }

}

async function refreshDuplicateFilter(app) {

    if (!app._ccDuplicatesOnly)
        return false;

    restoreDuplicateItemOrder(app);

    const generation =
        (app._ccDuplicateGeneration ?? 0) + 1;

    app._ccDuplicateGeneration = generation;
    app._ccCalculatingDuplicates = true;
    app._ccDuplicatesReady = false;
    app._ccDuplicateScanProgress = null;
    app._ccDuplicateLoadedCount = null;
    app._ccDuplicateUuids = new Set();
    app._ccTranslationConflictUuids = new Set();
    app._ccTranslationOriginalUuids = new Set();
    app._ccPossibleDuplicatesOnly = false;
    app._ccPossibleDuplicateUuids = new Set();
    app._ccPossibleDuplicateGroupByUuid = new Map();
    app._ccPossiblePreferredUuids = new Set();

    updateCuratorMode(app);
    refreshToolbar(app);
    refreshMasterCheckbox(app);
    refreshLoadingIndicator(app);
    refreshDuplicateBusyState(app);

    let result;
    const active = () => app._ccDuplicatesOnly && app._ccDuplicateGeneration === generation
        && app.element?.isConnected;
    try {
        await yieldDuplicateScan();
        if (!active()) return false;
        if (!await ensureAllResultsLoaded(app, generation)) {
            if (active()) {
                deactivateDuplicateMode(app, { restoreOrder: true });
                ui.notifications.warn(localize("DuplicateCalculationFailed"));
            }
            return false;
        }
        if (!active()) return false;
        result = await calculateDuplicateUuids(app, generation);
    } catch (error) {
        if (active()) {
            deactivateDuplicateMode(app, { restoreOrder: true });
            console.error(`${MODULE_ID} | Duplicate review`, error);
            ui.notifications.error(localize("DuplicateCalculationFailed"));
        }
        return false;
    }

    if (!result || !active()) return false;

    app._ccDuplicateUuids = result.duplicateUuids;
    if (translationAuditActive(app)) {
        const audit = calculateTranslationAudit(app);
        app._ccTranslationConflictUuids = audit.different;
        app._ccTranslationOriginalUuids = audit.original;
    }
    app._ccPossibleDuplicateGroups = result.possibleGroups;
    app._ccPossibleDuplicateUuids = new Set(result.possibleGroups.flat());
    app._ccPossibleDuplicateGroupByUuid = new Map(result.possibleGroups.flatMap(
        (group, index) => group.map(uuid => [uuid, `possible-${index}`])
    ));
    app._ccDuplicatesReady = true;
    app._ccCalculatingDuplicates = false;

    clearSelection(app);

    updateCuratorMode(app);
    groupDuplicateItems(app);
    refreshDuplicatesButton(app);
    refreshDuplicateActions(app);
    refreshToolbar(app);
    refreshLoadingIndicator(app);
    refreshDuplicateBusyState(app);

    return true;

}

function deactivateDuplicateMode(
    app,
    { restoreOrder = false } = {}
) {

    clearTimeout(app._ccDuplicateRefreshTimer);

    app._ccDuplicateGeneration =
        Number(app._ccDuplicateGeneration ?? 0) + 1;
    const wasPossible = app._ccPossibleDuplicatesOnly;
    app._ccPossibleDuplicateGroups = [];
    app._ccDuplicatesOnly = false;
    app._ccDuplicatesReady = false;
    app._ccDuplicateUuids = new Set();
    app._ccTranslationConflictsOnly = false;
    app._ccTranslationConflictUuids = new Set();
    app._ccTranslationOriginalUuids = new Set();
    app._ccPossibleDuplicatesOnly = false;
    app._ccPossibleDuplicateUuids = new Set();
    app._ccPossibleDuplicateGroupByUuid = new Map();
    app._ccPossiblePreferredUuids = new Set();
    app._ccCalculatingDuplicates = false;
    app._ccDuplicateScanProgress = null;
    app._ccDuplicateLoadedCount = null;

    if (wasPossible) clearSelection(app);

    if (restoreOrder)
        restoreDuplicateItemOrder(app, true);

    updateCuratorMode(app);
    refreshDuplicatesButton(app);
    refreshDuplicateActions(app);
    refreshToolbar(app);
    refreshLoadingIndicator(app);
    refreshDuplicateBusyState(app);

}

function refreshPossibleSourceRecommendations(app) {
    app._ccPossiblePreferredUuids.clear();
    const order = game.settings.get(MODULE_ID, DUPLICATE_PRIORITY_SETTING)?.sources;
    if (!Array.isArray(order) || !order.length) return;

    const groups = new Map();
    for (const [uuid, key] of app._ccPossibleDuplicateGroupByUuid) {
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(uuid);
    }

    const sources = new Map([...app._ccPossibleDuplicateUuids]
        .map(uuid => [uuid, getDuplicateSourceInfo(uuid)?.id]));
    for (const group of groups.values()) {
        const winner = preferredReviewDuplicate(group, uuid => sources.get(uuid), order);
        if (winner) app._ccPossiblePreferredUuids.add(winner);
    }
}

function waitForNextResultsBatch(
    itemList,
    previousCount,
    timeout = 1000
) {

    return new Promise(resolve => {

        let timer;

        const finish = loaded => {

            observer.disconnect();
            clearTimeout(timer);

            resolve(loaded);

        };

        const observer = new MutationObserver(() => {

            const currentCount =
                itemList.querySelectorAll(
                    ":scope > .item[data-uuid]"
                ).length;

            if (currentCount > previousCount)
                finish(true);

        });

        observer.observe(itemList, {
            childList: true
        });

        timer = setTimeout(
            () => finish(false),
            timeout
        );

    });

}

function waitForInitialResultsBatch(
    results,
    timeout = 1500
) {

    return new Promise(resolve => {

        const itemList =
            results?.querySelector(
                ".item-list"
            );

        const loading =
            results?.querySelector(
                ".results-loading"
            );

        if (
            !results ||
            !itemList ||
            !loading
        ) {
            resolve(false);
            return;
        }

        /*
         * El lote inicial ya está completamente
         * insertado en el DOM.
         */
        if (
            loading.hidden &&
            itemList.querySelector(
                ":scope > .item[data-uuid]"
            )
        ) {
            resolve(true);
            return;
        }

        let timer;

        const finish = ready => {

            observer.disconnect();
            clearTimeout(timer);

            resolve(ready);

        };

        /*
         * D&D5e usa replaceChildren() cuando termina
         * de renderizar el primer lote.
         *
         * Cuando observamos esa mutación, su índice
         * interno de resultados queda actualizado en
         * la misma tarea antes de que este observer
         * llegue a ejecutarse.
         */
        const observer =
            new MutationObserver(() => {

                if (!results.isConnected) {

                    finish(false);
                    return;

                }

                if (
                    loading.hidden &&
                    itemList.querySelector(
                        ":scope > .item[data-uuid]"
                    )
                ) {
                    finish(true);
                }

            });

        observer.observe(itemList, {
            childList: true
        });

        timer = setTimeout(
            () => finish(false),
            timeout
        );

    });

}

function scheduleVisibleResultsFill(app) {

    clearTimeout(
        app._ccVisibleFillTimer
    );

    /*
     * Si mostramos los ocultos no hay huecos que rellenar.
     *
     * El modo Duplicados ya carga todos los resultados
     * necesarios mediante su propio proceso.
     */
    if (
        app._ccHiddenFilter === 0 ||
        app._ccDuplicatesOnly ||
        app._ccResultsFullyLoaded ||
        app._ccLoadingAllResults
    ) {
        return;
    }

    app._ccVisibleFillTimer =
        setTimeout(() => {

            void ensureVisibleResultsFilled(app);

        }, 50);

}

async function ensureVisibleResultsFilled(app) {

    if (
        app._ccHiddenFilter === 0 ||
        app._ccDuplicatesOnly ||
        app._ccResultsFullyLoaded
    ) {
        return true;
    }

    const results =
        app.element.querySelector(
            '[data-application-part="results"]'
        );

    if (!results)
        return false;

    /*
     * Solo reutilizamos la promesa si pertenece
     * exactamente a esta lista de resultados.
     *
     * Un cambio de filtros sustituye esta parte del DOM,
     * por lo que una carga antigua nunca debe bloquear
     * la nueva.
     */
    if (
        app._ccFillVisiblePromise &&
        app._ccFillVisibleResultsElement ===
            results
    ) {
        return app._ccFillVisiblePromise;
    }

    const promise = (async () => {

        /*
         * Esperamos a que D&D5e termine realmente
         * de insertar su primer lote antes de intentar
         * provocar el siguiente scroll.
         */
        const ready =
            await waitForInitialResultsBatch(
                results
            );

        if (
            !ready ||
            !results.isConnected
        ) {
            return false;
        }

        const itemList =
            results.querySelector(
                ".item-list"
            );

        if (!itemList)
            return false;

        /*
         * Usamos el tamaño de lote real definido por D&D5e.
         * Actualmente son 50 entradas.
         */
        const configuredBatchSize =
            Number(
                app.constructor?.BATCHING?.SIZE
            );

        const targetVisibleCount =
            Number.isFinite(configuredBatchSize) &&
            configuredBatchSize > 0
                ? configuredBatchSize
                : 50;

        const originalScrollTop =
            results.scrollTop;

        app._ccFillingVisibleResults = true;

        try {

            await waitForPaint();

            while (
                results.isConnected &&
                itemList.isConnected
            ) {

                /*
                 * Si otro proceso toma el control,
                 * dejamos de rellenar la lista.
                 */
                if (
                    app._ccHiddenFilter === 0 ||
                    app._ccDuplicatesOnly ||
                    app._ccLoadingAllResults
                ) {
                    return true;
                }

                /*
                 * Contamos únicamente las entradas
                 * realmente visibles después de aplicar
                 * las reglas de Curator.
                 */
                const visibleCount =
                    Array.from(
                        itemList.querySelectorAll(
                            ":scope > .item[data-uuid]"
                        )
                    ).filter(item =>
                        !item.hidden
                    ).length;

                /*
                 * Ya hemos recuperado el tamaño normal
                 * del primer lote de D&D5e.
                 */
                if (
                    visibleCount >=
                    targetVisibleCount
                ) {
                    return true;
                }

                const previousCount =
                    itemList.querySelectorAll(
                        ":scope > .item[data-uuid]"
                    ).length;

                const batchPromise =
                    waitForNextResultsBatch(
                        itemList,
                        previousCount
                    );

                /*
                 * Pedimos únicamente el siguiente lote
                 * mediante el lazy loading normal de D&D5e.
                 */
                results.scrollTop =
                    results.scrollHeight;

                results.dispatchEvent(
                    new Event("scroll")
                );

                results.scrollTop =
                    originalScrollTop;

                const loadedBatch =
                    await batchPromise;

                /*
                 * No quedan más resultados.
                 */
                if (!loadedBatch) {

                    app._ccResultsFullyLoaded = true;

                    return true;

                }

                /*
                 * Esperamos a que Curator oculte las
                 * entradas correspondientes del nuevo lote
                 * antes de volver a contar.
                 */
                await waitForPaint();

            }

            return false;

        }
        finally {

            if (results.isConnected) {

                results.scrollTop =
                    Math.min(
                        originalScrollTop,
                        Math.max(
                            0,
                            results.scrollHeight -
                                results.clientHeight
                        )
                    );

            }

            app._ccFillingVisibleResults =
                false;

        }

    })();

    app._ccFillVisiblePromise = promise;

    app._ccFillVisibleResultsElement =
        results;

    try {

        return await promise;

    }
    finally {

        if (
            app._ccFillVisiblePromise ===
            promise
        ) {

            app._ccFillVisiblePromise = null;
            app._ccFillVisibleResultsElement =
                null;

        }

    }

}

async function ensureAllResultsLoaded(app, generation) {

    if (app._ccFillVisiblePromise)
        await app._ccFillVisiblePromise;

    if (app._ccResultsFullyLoaded)
        return true;

    if (app._ccLoadAllPromise) {
        const loaded = await app._ccLoadAllPromise;
        if (loaded || generation === undefined) return loaded;
        // A cancelled scan may still be unwinding. Don't reuse its cancellation
        // result for a freshly started review.
        if (!app._ccDuplicatesOnly || app._ccDuplicateGeneration !== generation) return false;
        return ensureAllResultsLoaded(app, generation);
    }

    const promise = (async () => {

        const results =
            app.element.querySelector(
                '[data-application-part="results"]'
            );

        const itemList =
            results?.querySelector(".item-list");

        if (!results || !itemList)
            return false;

        const originalScrollTop =
            results.scrollTop;

        app._ccLoadingAllResults = true;

        refreshMasterCheckbox(app);
        refreshDuplicatesButton(app);
        refreshLoadingIndicator(app);

        /*
        * Permitimos que el navegador pinte el estado
        * de carga antes de empezar a cargar lotes.
        */
        if (generation !== undefined) await yieldDuplicateScan();
        else await new Promise(resolve => requestAnimationFrame(resolve));

        try {

            while (
                results.isConnected &&
                itemList.isConnected
            ) {

                if (
                    generation !== undefined &&
                    (
                        !app._ccDuplicatesOnly ||
                        app._ccDuplicateGeneration !== generation
                    )
                ) {
                    return false;
                }

                const previousCount =
                    itemList.querySelectorAll(
                        ":scope > .item[data-uuid]"
                    ).length;

                if (generation !== undefined) {
                    app._ccDuplicateLoadedCount = previousCount;
                    refreshLoadingIndicator(app);
                }

                const batchPromise =
                    waitForNextResultsBatch(
                        itemList,
                        previousCount
                    );

                /*
                 * D&D5e carga el siguiente lote al alcanzar
                 * el final del contenedor de resultados.
                 */
                results.scrollTop =
                    results.scrollHeight;

                results.dispatchEvent(
                    new Event("scroll")
                );

                /*
                 * Restauramos inmediatamente la posición
                 * para que el usuario no sea enviado al final.
                 */
                results.scrollTop =
                    originalScrollTop;

                const loadedBatch =
                    await batchPromise;

                if (
                    generation !== undefined &&
                    (
                        !app._ccDuplicatesOnly ||
                        app._ccDuplicateGeneration !== generation
                    )
                ) {
                    return false;
                }

                if (!loadedBatch) {

                    app._ccResultsFullyLoaded = true;

                    debug(
                        "Todos los resultados cargados:",
                        previousCount
                    );

                    return true;

                }

            }

            return false;

        }
        finally {

            if (results.isConnected)
                results.scrollTop = originalScrollTop;

            app._ccLoadingAllResults = false;

            refreshMasterCheckbox(app);
            refreshDuplicatesButton(app);
            refreshLoadingIndicator(app);

        }

    })();

    app._ccLoadAllPromise = promise;

    try {

        return await promise;

    }
    finally {

        if (app._ccLoadAllPromise === promise)
            app._ccLoadAllPromise = null;

    }

}

function getVisibleItems(app) {

    return Array.from(
        app.element.querySelectorAll(
            ".item-list > .item[data-uuid]"
        )
    ).filter(item =>
        !item.hidden &&
        item.querySelector(".cc-checkbox")
    );

}

function createMasterCheckbox(app) {

    if (!canCurate())
        return null;

    let checkbox = app.element.querySelector(
        ".cc-master-checkbox"
    );

    /*
     * Fuera del modo Curador no debe aparecer.
     */
    if (!app._ccCuratorMode || app._ccPossibleDuplicatesOnly || translationAuditActive(app)) {

        checkbox?.remove();

        return null;

    }

    if (checkbox) {

        refreshMasterCheckbox(app);

        return checkbox;

    }

    const headerControls = app.element.querySelector(
        ".items-header .item-controls"
    );

    if (!headerControls)
        return null;

    checkbox = document.createElement("input");

    checkbox.type = "checkbox";
    checkbox.className =
        "cc-checkbox cc-master-checkbox";

    checkbox.title = localize("SelectAllVisible");
    checkbox.checked = false;
    checkbox.disabled = app._ccTableManagerLocked === true;

    checkbox.addEventListener("change", async () => {

        const selectAll = checkbox.checked;

        app._ccSelectingAll = true;

        refreshMasterCheckbox(app);
        refreshDuplicatesButton(app);
        refreshLoadingIndicator(app);

        /*
        * Garantiza que el usuario vea el spinner y los
        * controles deshabilitados antes del trabajo pesado.
        */
        await waitForPaint();

        try {

            if (selectAll) {

                const loaded =
                    await ensureAllResultsLoaded(app);

                if (!loaded) {

                    checkbox.checked = false;

                    return;

                }

            }

            const selection =
                CuratorState.getSelection(app);

            const items = getVisibleItems(app);

            for (const item of items) {

                const uuid = item.dataset.uuid;

                const itemCheckbox =
                    item.querySelector(".cc-checkbox");

                itemCheckbox.checked = selectAll;

                if (selectAll)
                    selection.add(uuid);
                else
                    selection.delete(uuid);

            }

            refreshToolbar(app);

        }
        finally {

            app._ccSelectingAll = false;

            refreshMasterCheckbox(app);
            refreshDuplicatesButton(app);
            refreshToolbar(app);
            refreshLoadingIndicator(app);
            refreshTableProfilePreview(app);

        }

    });

    headerControls.appendChild(checkbox);

    refreshMasterCheckbox(app);

    return checkbox;

}

function refreshMasterCheckbox(app) {

    const checkbox = app.element.querySelector(
        ".cc-master-checkbox"
    );

    if (!checkbox)
        return;

    const busy =
        app._ccLoadingAllResults ||
        app._ccCalculatingDuplicates ||
        app._ccSelectingAll;

    checkbox.indeterminate = false;

    if (busy) {

        checkbox.disabled = true;

        return;

    }

    const items = getVisibleItems(app);

    checkbox.disabled = items.length === 0;

    checkbox.checked =
        items.length > 0 &&
        items.every(item =>
            item.querySelector(".cc-checkbox")?.checked
        );

}

function getDuplicateSourceInfo(uuid) {

    const parts =
        String(uuid ?? "").split(".");

    if (
        parts[0] !== "Compendium" ||
        parts.length < 4
    ) {
        return null;
    }

    const packageId = parts[1];
    const packId = `${parts[1]}.${parts[2]}`;

    const pack =
        game.packs.get(packId);

    let title;

    /*
     * Los compendios incluidos directamente en
     * D&D5e corresponden principalmente al contenido SRD.
     */
    if (packageId === game.system.id) {

        const packName = parts[2];

        const systemPack =
            (game.system.toObject().packs ?? [])
                .find(pack =>
                    pack.name === packName
                );

        const sourceBook =
            systemPack?.flags?.dnd5e?.sourceBook;

        if (sourceBook === "SRD 5.1") {

            return {
                id: `${game.system.id}:srd51`,
                title: "SRD 5.1"
            };

        }

        if (sourceBook === "SRD 5.2") {

            return {
                id: `${game.system.id}:srd52`,
                title: "SRD 5.2"
            };

        }

        title = game.system.title;

    }
    else {

        title =
            game.modules.get(packageId)?.title ??
            pack?.title ??
            packageId;

    }

    return {
        id: packageId,
        title
    };

}

function getDuplicatePrioritySources() {

    const sources = new Map();

    /*
     * Sistema actual.
     * En D&D5e representa los compendios incluidos
     * directamente con el sistema.
     */
    const systemPacks =
        game.system.toObject().packs ?? [];

    const srdVersions = new Set(
        systemPacks
            .map(pack =>
                pack.flags?.dnd5e?.sourceBook
            )
            .filter(Boolean)
    );

    if (srdVersions.has("SRD 5.1")) {

        sources.set(
            `${game.system.id}:srd51`,
            {
                id: `${game.system.id}:srd51`,
                title: "SRD 5.1"
            }
        );

    }

    if (srdVersions.has("SRD 5.2")) {

        sources.set(
            `${game.system.id}:srd52`,
            {
                id: `${game.system.id}:srd52`,
                title: "SRD 5.2"
            }
        );

    }

    /*
     * Todos los módulos instalados/disponibles que
     * declaran al menos un compendio.
     *
     * No depende de qué categoría o filtro esté
     * abierto actualmente en el navegador.
     */
    for (const module of game.modules.values()) {

        const moduleData =
            module.toObject();

        const packs =
            moduleData.packs ?? [];

        if (packs.length === 0)
            continue;

        sources.set(
            module.id,
            {
                id: module.id,
                title: module.title
            }
        );

    }

    const setting =
        game.settings.get(
            MODULE_ID,
            DUPLICATE_PRIORITY_SETTING
        );

    const savedPriority =
        Array.isArray(setting?.sources)
            ? setting.sources
            : [];

    const ordered = [];

    /*
     * Primero respetamos la prioridad ya guardada.
     */
    for (const sourceId of savedPriority) {

        const source =
            sources.get(sourceId);

        if (!source)
            continue;

        ordered.push(source);
        sources.delete(sourceId);

    }

    /*
     * Los módulos nuevos que todavía no estén
     * guardados se añaden al final alfabéticamente.
     */
    const remaining =
        Array.from(sources.values())
            .sort((a, b) =>
                a.title.localeCompare(
                    b.title,
                    game.i18n.lang,
                    {
                        sensitivity: "base"
                    }
                )
            );

    return [
        ...ordered,
        ...remaining
    ];

}

async function openDuplicatePriorityDialog(app) {

    if (
        !app._ccDuplicatesOnly ||
        !app._ccDuplicatesReady
    ) {
        return;
    }

    const sources =
        getDuplicatePrioritySources();

    if (sources.length === 0)
        return;

    const content =
    document.createElement("div");

    const wrapper =
        document.createElement("div");

    wrapper.className =
        "cc-duplicate-priority-dialog";

    const hint =
        document.createElement("p");

    hint.textContent =
        localize("DuplicatePriorityHint");

    wrapper.appendChild(hint);

    const list =
        document.createElement("div");

    list.className =
        "cc-duplicate-priority-list";

    for (const source of sources) {

        const row =
            document.createElement("div");

        row.className =
            "cc-duplicate-priority-source";

        row.dataset.sourceId =
            source.id;

        const position =
            document.createElement("span");

        position.className =
            "cc-duplicate-priority-position";

        const name =
            document.createElement("span");

        name.className =
            "cc-duplicate-priority-name";

        name.textContent =
            source.title;

        const controls =
            document.createElement("span");

        controls.className =
            "cc-duplicate-priority-controls";

        const up =
            document.createElement("button");

        up.type = "button";
        up.className =
            "cc-duplicate-priority-up";

        up.title =
            localize("MoveUp");

        up.innerHTML =
            '<i class="fa-solid fa-arrow-up"></i>';

        const down =
            document.createElement("button");

        down.type = "button";
        down.className =
            "cc-duplicate-priority-down";

        down.title =
            localize("MoveDown");

        down.innerHTML =
            '<i class="fa-solid fa-arrow-down"></i>';

        controls.append(
            up,
            down
        );

        row.append(
            position,
            name,
            controls
        );

        list.appendChild(row);

    }

    wrapper.appendChild(list);
    content.appendChild(wrapper);

    const result =
        await foundry.applications.api.DialogV2.wait({

            classes: [
                "cc-duplicate-priority-window"
            ],

            window: {
                title:
                    localize(
                        "DuplicatePriorityTitle"
                    )
            },

            content,

            buttons: [
                {
                    action: "save",
                    label: localize("Save"),
                    icon:
                        "fa-solid fa-floppy-disk",
                    default: true,

                    callback: (
                        _event,
                        _button,
                        dialog
                    ) => {

                        return Array.from(
                            dialog.window.content
                                .querySelectorAll(
                                    ".cc-duplicate-priority-source"
                                )
                        ).map(row =>
                            row.dataset.sourceId
                        );

                    }
                },
                {
                    action: "cancel",
                    label: localize("Cancel"),
                    icon: "fa-solid fa-xmark"
                }
            ],

            render: (_event, dialog) => {

                const dialogList =
                    dialog.window.content
                        .querySelector(
                            ".cc-duplicate-priority-list"
                        );

                if (!dialogList)
                    return;

                const refreshRows = () => {

                    const rows =
                        Array.from(
                            dialogList.children
                        );

                    for (
                        let index = 0;
                        index < rows.length;
                        index++
                    ) {

                        const row = rows[index];

                        row.querySelector(
                            ".cc-duplicate-priority-position"
                        ).textContent =
                            `${index + 1}.`;

                        row.querySelector(
                            ".cc-duplicate-priority-up"
                        ).disabled =
                            index === 0;

                        row.querySelector(
                            ".cc-duplicate-priority-down"
                        ).disabled =
                            index ===
                            rows.length - 1;

                    }

                };

                dialogList.addEventListener(
                    "click",
                    event => {

                        const button =
                            event.target.closest(
                                "button"
                            );

                        if (!button)
                            return;

                        const row =
                            button.closest(
                                ".cc-duplicate-priority-source"
                            );

                        if (!row)
                            return;

                        if (
                            button.classList.contains(
                                "cc-duplicate-priority-up"
                            )
                        ) {

                            const previous =
                                row.previousElementSibling;

                            if (previous)
                                dialogList.insertBefore(
                                    row,
                                    previous
                                );

                        }
                        else if (
                            button.classList.contains(
                                "cc-duplicate-priority-down"
                            )
                        ) {

                            const next =
                                row.nextElementSibling;

                            if (next)
                                dialogList.insertBefore(
                                    next,
                                    row
                                );

                        }

                        refreshRows();

                    }
                );

                refreshRows();

            },

            rejectClose: false,
            modal: true

        });

    if (!Array.isArray(result))
        return;

    await game.settings.set(
        MODULE_ID,
        DUPLICATE_PRIORITY_SETTING,
        {
            sources: result
        }
    );

    if (app._ccPossibleDuplicatesOnly) {
        refreshPossibleSourceRecommendations(app);
        updateCuratorMode(app);
    }

    debug(
        "Prioridad de duplicados guardada:",
        result
    );

}

function reportDuplicateReviewError(error) {
    console.error(MODULE_ID + " | Duplicate review", error);
    ui.notifications.error(localize("DuplicateReviewSaveFailed"));
}

function formatDuplicateReviewField(row, field, { showDocumentType = false } = {}) {
    if (field === "originalName") return row.originalName;
    const config = CONFIG.DND5E;
    const value = row.fields?.[field];
    const label = (options, key) => {
        const option = options?.[key];
        const text = option?.label || option;
        return typeof text === "string" ? game.i18n.localize(text) : key;
    };
    const join = (values, separator = " ") => values.filter(part => part != null && part !== "").join(separator);
    switch (field) {
        case "type": {
            const type = label(CONFIG.Item.typeLabels, value?.[0]);
            return showDocumentType && type !== row.typeLabel ? join([type, row.typeLabel], " · ") : row.typeLabel;
        }
        case "rarity": return label(config.itemRarity, value);
        case "school": return label(config.spellSchools, value);
        case "properties": return value?.map(key => label(config.itemProperties, key)).join(", ");
        case "damage": {
            const [number, denomination, bonus, types] = value ?? [];
            const roll = number && denomination ? `${number}d${denomination}` : "";
            const modifier = bonus == null || bonus === "" ? "" : `${roll ? "+ " : ""}${bonus}`;
            return join([roll, modifier, types?.map(key => label(config.damageTypes, key)).join(", ")]);
        }
        case "price": return value?.[0] == null ? "" : join([value[0], label(config.currencies, value[1])]);
        case "weight": return value?.[0] == null ? "" : join([value[0], label(config.weightUnits, value[1])]);
        case "armor": return join([value?.[0], value?.[1] == null ? null : format("DuplicateReviewDexCap", { limit: value[1] })]);
        case "range": return join([join(value ?? [], "/"), value?.some(part => part != null) ? label(config.distanceUnits, row.rangeUnit) : ""]);
        default: return value;
    }
}

async function openDuplicateReviewDialog(app, focusUuid) {
    if (!canCurate() || !app._ccDuplicatesOnly || !app._ccDuplicatesReady) return;
    const groups = (app._ccPossibleDuplicateGroups ?? [])
        .filter(group => group.includes(focusUuid))
        .map(group => group.filter(uuid => !StorageService.isHidden(uuid)))
        .filter(group => group.length > 1 && group.includes(focusUuid));
    if (!groups.length) return;
    const uniqueGroups = [...new Map(groups.map(group => [JSON.stringify([...group].sort()), group])).values()];
    const profileId = StorageService.getActiveProfileId();
    const generation = app._ccDuplicateGeneration;
    const stillCurrent = () => canCurate() && app._ccDuplicatesOnly && app._ccDuplicatesReady &&
        !app._ccTableManagerLocked && generation === app._ccDuplicateGeneration &&
        profileId === StorageService.getActiveProfileId();
    const uuids = [...new Set(uniqueGroups.flat())];
    const documents = new Map(await Promise.all(uuids.map(async uuid => {
        try { return [uuid, await fromUuid(uuid)]; }
        catch { return [uuid, null]; }
    })));
    if (!stillCurrent()) return;
    const content = document.createElement("div");
    const hint = document.createElement("p");
    hint.textContent = localize("DuplicateReviewChoiceHint");
    content.append(hint);
    const exclude = async group => {
        if (!stillCurrent() || group.some(uuid => StorageService.isHidden(uuid))) return;
        const pairs = group.filter(uuid => uuid !== focusUuid).map(uuid => [focusUuid, uuid]);
        if (await StorageService.addDuplicateExclusions(profileId, pairs)) {
            ui.notifications.info(localize("DuplicateReviewExcluded"));
            if (stillCurrent()) await refreshDuplicateFilter(app);
        }
    };

    for (const [index, group] of uniqueGroups.entries()) {
        const options = document.createElement("fieldset");
        const legend = document.createElement("legend");
        legend.textContent = localize("DuplicateReviewChoose");
        const explanation = document.createElement("p");
        explanation.className = "cc-duplicate-review-reason";
        const rows = group.map(uuid => duplicateReviewIdentityCache.get(uuid) ?? {});
        const { match, difference } = duplicateReviewExplanation(rows);
        const columns = duplicateReviewColumns(rows);
        const showDocumentType = new Set(rows.map(row => row.typeLabel)).size === 1;
        explanation.textContent = format("DuplicateReviewReason", {
            match: localize(`DuplicateReviewMatch${match}`),
            difference: localize(`DuplicateReviewDifference${difference}`)
        });
        options.append(legend, explanation);
        const scroller = document.createElement("div");
        scroller.className = "cc-duplicate-review-scroll";
        const table = document.createElement("table");
        table.className = "cc-duplicate-review-table";
        const headers = table.createTHead().insertRow();
        for (const key of ["copy", "source", ...columns]) {
            const header = document.createElement("th");
            header.scope = "col";
            header.textContent = localize(`DuplicateReviewColumn_${key}`);
            headers.append(header);
        }
        const body = table.createTBody();
        for (const [position, uuid] of group.entries()) {
            const row = rows[position];
            const input = document.createElement("input");
            input.type = "radio";
            input.name = "cc-duplicate-review-choice";
            input.value = uuid;
            input.dataset.comparison = String(index);
            const source = row.sourceLabel || getDuplicateSourceInfo(uuid)?.title || game.packs.get(row.packId)?.title;
            const name = row.displayName || uuid;
            input.setAttribute("aria-label", format("DuplicateReviewSelectCopy", { name: [name, source].filter(Boolean).join(" · ") }));
            // This is the same Foundry content link produced by @UUID[uuid]{name}.
            const link = documents.get(uuid)?.toAnchor?.({
                name,
                classes: ["cc-duplicate-review-sheet"],
                attrs: { role: "link", tabindex: "0", "aria-label": name }
            });
            const tr = body.insertRow();
            const copy = tr.insertCell();
            copy.className = "cc-duplicate-review-copy";
            copy.append(input, link ?? document.createTextNode(name));
            tr.insertCell().textContent = source || localize("DuplicateReviewNoValue");
            for (const key of columns) {
                const formatted = formatDuplicateReviewField(row, key, { showDocumentType });
                tr.insertCell().textContent = formatted == null || formatted === "" ? localize("DuplicateReviewNoValue") : formatted;
            }
        }
        scroller.append(table);
        options.append(scroller);
        if (uniqueGroups.length > 1) {
            const excludeButton = document.createElement("button");
            excludeButton.type = "button";
            excludeButton.textContent = localize("DuplicateReviewExclude");
            excludeButton.dataset.ccExcludeGroup = String(index);
            options.append(excludeButton);
        }
        content.append(options);
    }

    const chosen = await foundry.applications.api.DialogV2.wait({
        window: { title: localize("DuplicateReviewTitle") },
        content, modal: false, rejectClose: false,
        // DialogV2 renders a copy of the HTML. Bind to the live controls, not the original nodes.
        render: (_event, application) => {
            for (const link of application.element.querySelectorAll(".cc-duplicate-review-sheet")) {
                link.addEventListener("keydown", event => {
                    if (event.key !== "Enter" && event.key !== " ") return;
                    event.preventDefault();
                    link.click();
                });
            }
            for (const button of application.element.querySelectorAll("[data-cc-exclude-group]")) {
                button.addEventListener("click", async () => {
                    const group = uniqueGroups[Number(button.dataset.ccExcludeGroup)];
                    if (!group || !stillCurrent()) return;
                    try {
                        button.disabled = true;
                        await exclude(group);
                        await application.close();
                    } catch (error) {
                        reportDuplicateReviewError(error);
                        button.disabled = false;
                    }
                });
            }
        },
        buttons: [
            { action: "cancel", label: localize("Cancel"), default: true },
            ...(uniqueGroups.length === 1 ? [{ action: "exclude", label: localize("DuplicateReviewExclude"),
                callback: () => ({ exclude: uniqueGroups[0] }) }] : []),
            { action: "hide", label: localize("DuplicateReviewHideAlternatives"), callback: (_event, _button, application) => {
                const selected = application.element.querySelector('input[name="cc-duplicate-review-choice"]:checked');
                const group = uniqueGroups[Number(selected?.dataset.comparison)];
                return group?.includes(selected?.value) ? { group, selected: selected.value } : null;
            } }
        ]
    });
    if (!stillCurrent()) return;
    if (chosen?.exclude) return exclude(chosen.exclude);
    if (!chosen?.selected || chosen.group.some(uuid => StorageService.isHidden(uuid))) return;
    await StorageService.hideMany(chosen.group.filter(uuid => uuid !== chosen.selected));
    if (stillCurrent()) {
        clearSelection(app);
        await refreshDuplicateFilter(app);
    }
}

async function openDuplicateExclusionsDialog(app) {
    if (!canCurate()) return;
    const profileId = StorageService.getActiveProfileId();
    const stillCurrent = () => canCurate() && StorageService.getActiveProfileId() === profileId;
    const pairs = StorageService.getDuplicateExclusions(profileId);
    const names = await Promise.all(pairs.map(pair => Promise.all(pair.map(async uuid => {
        const cached = duplicateReviewIdentityCache.get(uuid);
        const source = cached?.sourceLabel || getDuplicateSourceInfo(uuid)?.title;
        if (cached?.displayName) return [cached.displayName, source].filter(Boolean).join(" · ");
        try {
            const doc = await fromUuid(uuid);
            return doc?.name ? [doc.name, doc.system?.source?.book || source].filter(Boolean).join(" · ") : uuid;
        } catch { return uuid; }
    }))));
    if (!stillCurrent()) return;
    const content = document.createElement("div");
    const panel = document.createElement("div");
    panel.className = "cc-duplicate-exclusions";
    content.append(panel);
    const empty = document.createElement("p");
    empty.className = "cc-duplicate-exclusions-empty";
    empty.textContent = localize("DuplicateExclusionsEmpty");
    const list = document.createElement("ul");
    panel.append(list, empty);
    empty.hidden = pairs.length > 0;
    for (const [index, pair] of pairs.entries()) {
        const row = document.createElement("li");
        const label = document.createElement("span");
        label.textContent = names[index].join(" / ");
        label.title = pair.join(" / ");
        const restore = document.createElement("button");
        restore.type = "button";
        restore.dataset.ccRestoreExclusion = String(index);
        restore.textContent = localize("DuplicateExclusionRestore");
        row.append(label, restore);
        list.append(row);
    }
    await foundry.applications.api.DialogV2.wait({
        window: { title: localize("DuplicateExclusionsTitle") },
        content, rejectClose: false,
        render: (_event, application) => {
            const root = application.element.querySelector(".cc-duplicate-exclusions");
            for (const restore of root.querySelectorAll("[data-cc-restore-exclusion]")) {
                restore.addEventListener("click", async () => {
                    if (!stillCurrent() || restore.disabled) return;
                    const pair = pairs[Number(restore.dataset.ccRestoreExclusion)];
                    try {
                        restore.disabled = true;
                        if (pair && await StorageService.removeDuplicateExclusion(profileId, pair)) {
                            restore.closest("li").remove();
                            root.querySelector(".cc-duplicate-exclusions-empty").hidden = Boolean(root.querySelector("li"));
                            if (stillCurrent() && app._ccDuplicatesOnly) await refreshDuplicateFilter(app);
                        } else restore.disabled = false;
                    } catch (error) {
                        reportDuplicateReviewError(error);
                        restore.disabled = false;
                    }
                });
            }
        },
        buttons: [{ action: "close", label: game.i18n.localize("Close"), default: true }]
    });
}

async function applyDuplicatePriority(app) {

    if (
        !app._ccDuplicatesOnly ||
        translationAuditActive(app) ||
        app._ccPossibleDuplicatesOnly ||
        !app._ccDuplicatesReady
    ) {
        return;
    }

    app._ccSelectingAll = true;

    refreshMasterCheckbox(app);
    refreshDuplicatesButton(app);
    refreshDuplicateActions(app);
    refreshLoadingIndicator(app);

    await waitForPaint();

    try {

        const order = getDuplicatePrioritySources().map(source => source.id);

        const items = Array.from(
            app.element.querySelectorAll(
                ".item-list > .item[data-uuid]"
            )
        ).filter(item => {

            const uuid = item.dataset.uuid;

            if (!app._ccDuplicateUuids.has(uuid))
                return false;

            if (
                app._ccTranslationConflictsOnly &&
                !app._ccTranslationConflictUuids.has(uuid)
            ) {
                return false;
            }

            return true;

        });

        const groups = new Map();

        for (const item of items) {

            const uuid =
                item.dataset.uuid;

            const identity =
                duplicateIdentityCache.get(uuid);

            if (!identity)
                continue;

            let group =
                groups.get(identity);

            if (!group) {

                group = [];
                groups.set(identity, group);

            }

            group.push(item);

        }

        const selection =
            CuratorState.getSelection(app);

        /*
         * Aplicar prioridad sustituye la selección
         * actual. Después el usuario puede corregirla
         * manualmente.
         */
        selection.clear();

        for (const group of groups.values()) {

            if (group.length < 2)
                continue;

            const uuids = group.map(item => item.dataset.uuid);
            if (uuids.some(uuid => app._ccPossibleDuplicateUuids.has(uuid))) continue;
            const keepUuid = preferredReviewDuplicate(uuids, uuid => getDuplicateSourceInfo(uuid)?.id, order);
            if (!keepUuid) continue;
            const keepItem = group.find(item => item.dataset.uuid === keepUuid);

            for (const item of group) {

                if (item === keepItem)
                    continue;

                selection.add(
                    item.dataset.uuid
                );

            }

        }

        /*
         * Necesitamos mostrar los checkboxes para
         * que el usuario pueda revisar el resultado.
         */
        if (!app._ccCuratorMode)
            app._ccCuratorMode = true;

        const curatorButton =
            app.element.querySelector(
                ".cc-curator-button"
            );

        if (curatorButton)
            refreshCuratorButton(
                curatorButton,
                app
            );

        updateCuratorMode(app);
        refreshToolbar(app);

        debug(
            "Prioridad aplicada. Seleccionados:",
            [...selection]
        );

    }
    finally {

        app._ccSelectingAll = false;

        refreshMasterCheckbox(app);
        refreshDuplicatesButton(app);
        refreshDuplicateActions(app);
        refreshLoadingIndicator(app);

    }

}

function createModeToolbar(app) {

    if (!canCurate())
        return null;

    let toolbar = app.element.querySelector(".cc-mode-toolbar");

    if (toolbar) {

        refreshProfileSelect(
            toolbar.querySelector(".cc-profile-select")
        );

        refreshProfileButtons(toolbar);
        refreshPublicProfileButton(toolbar);
        refreshDuplicatesButton(app);
        refreshDuplicateActions(app);

        return toolbar;

    }

    const container = getToolbarContainer(app);

    if (!container)
        return null;

    toolbar = document.createElement("div");
    toolbar.className = "cc-mode-toolbar";

    toolbar.innerHTML = `
        <div class="cc-profile-control">

            <span>${localize("EditingProfile")}</span>

            <select class="cc-profile-select" aria-label="${localize("EditingProfile")}"></select>

            <div class="cc-profile-menu-wrapper">

                <button
                    type="button"
                    class="cc-profile-menu-toggle cc-compact-toolbar-button"
                    title="${localize("ProfileManage")}"
                    aria-label="${localize("ProfileManage")}"
                >
                    <i class="fa-solid fa-gear"></i>
                </button>

                <div
                    class="cc-profile-menu"
                    hidden
                >

                    <button
                        type="button"
                        class="cc-profile-create"
                    >
                        <i class="fa-solid fa-plus"></i>
                        <span>${localize("CreateProfile")}</span>
                    </button>

                    <button
                        type="button"
                        class="cc-profile-rename"
                    >
                        <i class="fa-solid fa-pen"></i>
                        <span>${localize("RenameProfile")}</span>
                    </button>

                    <button
                        type="button"
                        class="cc-profile-duplicate"
                    >
                        <i class="fa-solid fa-copy"></i>
                        <span>${localize("DuplicateProfile")}</span>
                    </button>

                    <div class="cc-profile-menu-separator"></div>

                    <button
                        type="button"
                        class="cc-profile-export"
                    >
                        <i class="fa-solid fa-file-export"></i>
                        <span>${localize("ExportProfile")}</span>
                    </button>

                    <button
                        type="button"
                        class="cc-profile-import"
                    >
                        <i class="fa-solid fa-file-import"></i>
                        <span>${localize("ImportProfile")}</span>
                    </button>

                    <div class="cc-profile-menu-separator"></div>

                    <button type="button" class="cc-profile-duplicate-exclusions">
                        <i class="fa-solid fa-filter-circle-xmark"></i>
                        <span>${localize("DuplicateExclusionsTitle")}</span>
                    </button>

                    <button
                        type="button"
                        class="cc-profile-public"
                    >
                        <i class="fa-solid fa-globe"></i>
                        <span>${localize("MarkPublic")}</span>
                    </button>

                    <button
                        type="button"
                        class="cc-profile-delete"
                    >
                        <i class="fa-solid fa-trash"></i>
                        <span>${localize("DeleteProfile")}</span>
                    </button>

                </div>

            </div>

        </div>

        <div class="cc-mode-controls">

            <button
                type="button"
                class="cc-curator-button cc-compact-toolbar-button"
                aria-label="${localize("Curator")}"
                title="${localize("Curator")}">
                <i class="fa-solid fa-heart-pulse"></i>
            </button>

        </div>

        <div class="cc-mode-actions">

            <button
                type="button"
                class="cc-table-manager-button cc-compact-toolbar-button"
                aria-label="${localize("ManageTables")}" title="${localize("ManageTables")}">
                <i class="fa-solid fa-table-list"></i>
            </button>

            <button
                type="button"
                class="cc-modified-objects-button cc-compact-toolbar-button"
                aria-label="${localize("ModifiedObjectsTitle")}" title="${localize("ModifiedObjectsTitle")}">
                <i class="fa-solid fa-file-pen"></i>
            </button>

        </div>

        <span class="cc-loading-indicator" role="status" aria-live="polite" hidden>
            <i class="fa-solid fa-spinner fa-spin"></i>
            <span class="cc-loading-text"></span>
        </span>
    `;

    const curatorButton = toolbar.querySelector(".cc-curator-button");
    const tableManagerButton = toolbar.querySelector(".cc-table-manager-button");
    const publicProfileButton = toolbar.querySelector(".cc-profile-public");

    toolbar.querySelector(".cc-modified-objects-button").addEventListener("click", () => {
        void ObjectOverrideManagerApplication.open().catch(error => {
            console.error(`${MODULE_ID} | Object override manager`, error);
            ui.notifications.error(localize("ModifiedOperationFailed"));
        });
    });

    curatorButton.addEventListener("click", () => {

        if (app._ccTableManagerLocked)
            return;

        app._ccCuratorMode = !app._ccCuratorMode;

        debug("Modo Curador:", app._ccCuratorMode);

        clearSelection(app);

        refreshCuratorButton(curatorButton, app);
        if (!app._ccCuratorMode && app._ccDuplicatesOnly) {
            deactivateDuplicateMode(app, { restoreOrder: true });
        } else {
            updateCuratorMode(app);
            refreshToolbar(app);
        }

    });

    tableManagerButton.addEventListener(
        "click",
        async () => {

            if (
                app._ccTableManager?.rendered
            ) {

                app._ccTableManager
                    .bringToFront();

                return;

            }

            tableManagerButton.disabled = true;

            try {

                /*
                 * El Compendium Browser puede solicitar índices
                 * parciales al cambiar filtros. Antes de construir
                 * el gestor garantizamos que rareza, fuente y CR
                 * estén presentes en todos los compendios.
                 */
                await ensureDnd5eDistributionIndexes({
                    force: true
                });

                if (!app.element?.isConnected)
                    return;

                if (
                    app._ccTableManager?.rendered
                ) {

                    app._ccTableManager
                        .bringToFront();

                    return;

                }

                app._ccTableManager ??=
                    new TableManagerApplication(app);

                app._ccTableManagerLocked =
                    true;

                if (app._ccCuratorMode) {

                    app._ccCuratorMode =
                        false;

                    clearSelection(app);
                    updateCuratorMode(app);

                }

                refreshToolbar(app);

                app._ccTableManager.render({
                    force: true
                });

            }
            finally {

                if (tableManagerButton.isConnected)
                    tableManagerButton.disabled = false;

            }

        }
    );

    const profileSelect = toolbar.querySelector(
        ".cc-profile-select"
    );

    const profileMenuWrapper =
        toolbar.querySelector(
            ".cc-profile-menu-wrapper"
        );

    const profileMenuToggle =
        toolbar.querySelector(
            ".cc-profile-menu-toggle"
        );

    const profileMenu =
        toolbar.querySelector(
            ".cc-profile-menu"
        );

    const createProfileButton = toolbar.querySelector(
        ".cc-profile-create"
    );

    const renameProfileButton = toolbar.querySelector(
        ".cc-profile-rename"
    );

    const duplicateProfileButton = toolbar.querySelector(
        ".cc-profile-duplicate"
    );

    const exportProfileButton = toolbar.querySelector(
        ".cc-profile-export"
    );

    const importProfileButton = toolbar.querySelector(
        ".cc-profile-import"
    );

    const deleteProfileButton = toolbar.querySelector(
        ".cc-profile-delete"
    );

    refreshProfileSelect(profileSelect);
    refreshProfileButtons(toolbar);
    refreshPublicProfileButton(toolbar);

    toolbar.querySelector(".cc-profile-duplicate-exclusions").addEventListener("click", () => {
        profileMenu.hidden = true;
        void openDuplicateExclusionsDialog(app).catch(reportDuplicateReviewError);
    });

    profileMenuToggle.addEventListener(
        "click",
        () => {

            profileMenu.hidden =
                !profileMenu.hidden;

        }
    );

    /*
    * Cerrar el menú de perfiles al hacer
    * clic fuera de él.
    */
    /*
    * Evita acumular listeners globales
    * cuando el Compendium Browser
    * vuelve a renderizarse.
    */
    if (app._ccProfileMenuOutsideHandler) {

        document.removeEventListener(
            "pointerdown",
            app._ccProfileMenuOutsideHandler,
            true
        );

    }


    app._ccProfileMenuOutsideHandler =
        event => {

            if (profileMenu.hidden)
                return;

            /*
            * Un clic en el selector, engranaje
            * o propio menú no lo cierra.
            */
            if (
                profileMenuWrapper.contains(
                    event.target
                )
            ) {
                return;
            }

            profileMenu.hidden = true;

        };


    document.addEventListener(
        "pointerdown",
        app._ccProfileMenuOutsideHandler,
        true
    );

    profileMenu.addEventListener(
        "click",
        event => {

            if (event.target.closest("button"))
                profileMenu.hidden = true;

        }
    );

    createProfileButton.addEventListener("click", async () => {

        const result =
            await foundry.applications.api.DialogV2.input({

                classes:
                    PROFILE_DIALOG_CLASSES,

                window: {
                    title:
                        localize(
                            "CreateProfile"
                        )
                },

                content: `
                    <div class="form-group cc-profile-dialog-field">

                        <label>
                            ${localize("ProfileName")}
                        </label>

                        <input
                            type="text"
                            name="profileName"
                            autocomplete="off"
                            autofocus
                        >

                    </div>
                `,

                ok: {
                    label:
                        localize(
                            "Create"
                        )
                },

                rejectClose: false,
                modal: true
            });

        if (!result)
            return;

        const profileName =
            String(result.profileName ?? "").trim();

        if (!profileName) {

            ui.notifications.warn(
                localize("ProfileNameRequired")
            );

            return;

        }

        const created =
            await StorageService.createProfile(profileName);

        if (!created) {

            ui.notifications.warn(
                localize("ProfileNameInvalid")
            );

            return;

        }

        clearSelection(app);

        debug("Perfil creado:", profileName);

    });

    renameProfileButton.addEventListener("click", async () => {

        const activeProfile =
            StorageService.getActiveProfileId();

        const activeProfileName =
            StorageService.getProfileName(activeProfile);

        const field =
            document.createElement("div");

        field.className =
            "form-group cc-profile-dialog-field";

        const label = document.createElement("label");
        label.textContent = localize("ProfileName");

        const input = document.createElement("input");
        input.type = "text";
        input.name = "profileName";
        input.autocomplete = "off";
        input.autofocus = true;
        input.value = activeProfileName;

        field.append(label, input);

        const result =
            await foundry.applications.api.DialogV2.input({

                classes:
                    PROFILE_DIALOG_CLASSES,

                window: {
                    title: localize("RenameProfile")
                },

                content: field.outerHTML,

                ok: {
                    label: localize("Rename")
                },

                rejectClose: false,
                modal: true
            });

        if (!result)
            return;

        const profileName =
            String(result.profileName ?? "").trim();

        if (!profileName) {

            ui.notifications.warn(
                localize("ProfileNameRequired")
            );

            return;

        }

        if (profileName === activeProfileName)
            return;

        const renamed =
            await StorageService.renameProfile(
                activeProfile,
                profileName
            );

        if (!renamed) {

            ui.notifications.warn(
                localize("ProfileNameInvalid")
            );

            return;

        }

        clearSelection(app);

        debug(
            "Perfil renombrado:",
            activeProfile,
            profileName
        );

    });

    duplicateProfileButton.addEventListener("click", async () => {

        const activeProfile =
            StorageService.getActiveProfileId();

        const activeProfileName =
            StorageService.getProfileName(activeProfile);

        const suggestedName = format(
            "ProfileCopyName",
            { profile: activeProfileName }
        );

        const field = document.createElement("div");
        field.className =
            "form-group cc-profile-dialog-field";

        const label = document.createElement("label");
        label.textContent = localize("ProfileName");

        const input = document.createElement("input");
        input.type = "text";
        input.name = "profileName";
        input.autocomplete = "off";
        input.autofocus = true;
        input.value = suggestedName;

        field.append(label, input);

        const result =
            await foundry.applications.api.DialogV2.input({

                classes:
                    PROFILE_DIALOG_CLASSES,

                window: {
                    title: localize("DuplicateProfile")
                },

                content: field.outerHTML,

                ok: {
                    label: localize("Duplicate")
                },

                rejectClose: false,
                modal: true
            });

        if (!result)
            return;

        const profileName =
            String(result.profileName ?? "").trim();

        if (!profileName) {

            ui.notifications.warn(
                localize("ProfileNameRequired")
            );

            return;

        }

        const duplicated =
            await StorageService.duplicateProfile(
                activeProfile,
                profileName
            );

        if (!duplicated) {

            ui.notifications.warn(
                localize("ProfileNameInvalid")
            );

            return;

        }

        clearSelection(app);

        debug(
            "Perfil duplicado:",
            activeProfile,
            profileName
        );

    });

    exportProfileButton.addEventListener("click", () => {

        const activeProfile =
            StorageService.getActiveProfileId();

        const profileName =
            StorageService.getProfileName(activeProfile);

        const exportData =
            StorageService.getProfileExportData(activeProfile);

        if (!exportData)
            return;

        const safeName = profileName
            .replace(/[<>:"/\\|?*\u0000-\u001F]/g, "-")
            .trim() || "profile";

        foundry.utils.saveDataToFile(
            JSON.stringify(exportData, null, 2),
            "application/json",
            `compendium-curator-${safeName}.json`
        );

        debug(
            "Perfil exportado:",
            activeProfile,
            profileName
        );

    });

    importProfileButton.addEventListener("click", async () => {

        const fileInput =
            document.createElement("input");

        fileInput.type = "file";
        fileInput.accept = ".json,application/json";

        fileInput.addEventListener("change", async () => {

            const file = fileInput.files?.[0];

            if (!file)
                return;

            let importData;

            try {

                const text = await file.text();
                importData = JSON.parse(text);

            }
            catch {

                ui.notifications.error(
                    localize("ProfileImportInvalid")
                );

                return;

            }

            if (
                !importData ||
                importData.type !== "compendium-curator-profile" ||
                importData.version !== 1 ||
                !importData.profile ||
                typeof importData.profile.name !== "string"
            ) {

                ui.notifications.error(
                    localize("ProfileImportInvalid")
                );

                return;

            }

            const field =
                document.createElement("div");

            field.className =
                "form-group cc-profile-dialog-field";

            const label =
                document.createElement("label");

            label.textContent =
                localize("ProfileName");

            const input =
                document.createElement("input");

            input.type = "text";
            input.name = "profileName";
            input.autocomplete = "off";
            input.autofocus = true;
            input.value = importData.profile.name;

            field.append(label, input);

            const result =
                await foundry.applications.api.DialogV2.input({

                    classes:
                        PROFILE_DIALOG_CLASSES,

                    window: {
                        title: localize("ImportProfile")
                    },

                    content: field.outerHTML,

                    ok: {
                        label: localize("Import")
                    },

                    rejectClose: false,
                    modal: true
                });

            if (!result)
                return;

            const profileName =
                String(result.profileName ?? "").trim();

            if (!profileName) {

                ui.notifications.warn(
                    localize("ProfileNameRequired")
                );

                return;

            }

            const imported =
                await StorageService.importProfile(
                    importData,
                    profileName
                );

            if (!imported) {

                ui.notifications.warn(
                    localize("ProfileNameInvalid")
                );

                return;

            }

            clearSelection(app);

            debug(
                "Perfil importado:",
                profileName
            );

        });

        fileInput.click();

    });

    deleteProfileButton.addEventListener("click", async () => {

        const activeProfile =
            StorageService.getActiveProfileId();

        const activeProfileName =
            StorageService.getProfileName(
                activeProfile
            );

        const confirmed =
            await foundry.applications.api.DialogV2.confirm({

                classes:
                    PROFILE_DIALOG_CLASSES,

                window: {
                    title: localize("DeleteProfile")
                },

                content: `<p>${format(
                    "ProfileDeleteConfirm",
                    { profile: activeProfileName }
                )}</p>`,

                yes: {
                    label: localize("Delete")
                },

                no: {
                    label: localize("Cancel")
                },

                rejectClose: false,
                modal: true
            });

        if (!confirmed)
            return;

        const deleted =
            await StorageService.deleteProfile(activeProfile);

        if (!deleted) {

            ui.notifications.warn(
                localize("ProfileDeleteForbidden")
            );

            return;

        }

        clearSelection(app);

        debug("Perfil eliminado:", activeProfile);

    });

    publicProfileButton.addEventListener("click", async () => {

        const activeProfile = StorageService.getActiveProfileId();
        if (activeProfile === StorageService.getPublicProfileId()) return;
        profileMenu.hidden = true;
        const content = document.createElement("p");
        content.textContent = game.i18n.format("COMPENDIUM_CURATOR.PublishProfileConfirm", {
            profile: StorageService.getProfileName(activeProfile)
        });
        const accepted = await foundry.applications.api.DialogV2.confirm({
            window: { title: localize("MarkPublic") },
            content: content.outerHTML,
            rejectClose: false,
            defaultYes: false
        });
        if (!accepted || activeProfile !== StorageService.getActiveProfileId()) return;

        const changed =
            await StorageService.setPublicProfile(
                activeProfile
            );

        if (!changed)
            return;

        debug(
            "Perfil público:",
            activeProfile
        );

    });

    profileSelect.addEventListener("change", async () => {

        const changed = await StorageService.setActiveProfile(
            profileSelect.value
        );

        if (!changed) {

            refreshProfileSelect(profileSelect);
            refreshProfileButtons(toolbar);
            refreshPublicProfileButton(toolbar);

            return;

        }

        clearSelection(app);

        debug(
            "Perfil activo:",
            StorageService.getActiveProfileId()
        );

    });

    refreshCuratorButton(curatorButton, app);
    refreshDuplicatesButton(app);
    refreshDuplicateActions(app);

    container.appendChild(toolbar);

    return toolbar;

}

function createHiddenFilter(app) {

    const filters = app.element.querySelector(
        '[data-application-part="filters"]'
    );

    if (!filters)
        return null;

    let filter = filters.querySelector(
        ".cc-hidden-filter"
    );

    if (!filter) {

        filter = document.createElement("div");
        filter.className =
            "filter filter-boolean cc-hidden-filter";
        filter.dataset.filterId = "ccHidden";
        filter.innerHTML = `
            <span>
                <filter-state
                    aria-label="${localize("Hidden")}">
                </filter-state>
                <label>${localize("Hidden")}</label>
            </span>
        `;

        filter.querySelector("filter-state")
            .addEventListener("change", event => {

                const value = Number(event.currentTarget.value);

                app._ccHiddenFilter =
                    [ -1, 0, 1 ].includes(value)
                        ? value
                        : -1;

                app._ccHiddenUuids = new Set(
                    StorageService.getHiddenUuids()
                );

                if (app._ccDuplicatesOnly) {
                    deactivateDuplicateMode(app, {
                        restoreOrder: true
                    });
                }

                clearSelection(app);
                updateCuratorMode(app);
                refreshToolbar(app);
                refreshHiddenFilter(app);

            });

    }

    // Filters are rebuilt independently when the selected document types change.
    // Anchor to the native source block, including tabs with no boolean filters.
    const source = filters.querySelector('[data-filter-id="source"]');
    if (source) source.before(filter);
    else filters.appendChild(filter);

    refreshHiddenFilter(app);

    return filter;

}

function registerDuplicateFilterDeactivation(app) {

    const element = app.element;

    if (!element || app._ccFilterGuardElement === element)
        return;

    if (
        app._ccFilterGuardElement &&
        app._ccFilterGuard
    ) {
        for (const type of [ "click", "input", "change" ]) {
            app._ccFilterGuardElement.removeEventListener(
                type,
                app._ccFilterGuard,
                true
            );
        }
    }

    app._ccFilterGuard ??= event => {

        if (
            !app._ccDuplicatesOnly ||
            app._ccCalculatingDuplicates
        ) {
            return;
        }

        const target = event.target.closest?.(`
            [data-application-part="tabs"] [data-tab],
            [data-application-part="types"] [data-action="setType"],
            [data-application-part="filters"] filter-state,
            [data-application-part="filters"] input,
            [data-application-part="filters"] select,
            [data-application-part="filters"] button,
            [data-application-part="search"] input,
            [data-application-part="search"] button
        `);

        if (!target || target.closest(".cc-hidden-filter"))
            return;

        deactivateDuplicateMode(app, {
            restoreOrder: true
        });

    };

    for (const type of [ "click", "input", "change" ]) {
        element.addEventListener(
            type,
            app._ccFilterGuard,
            true
        );
    }

    app._ccFilterGuardElement = element;

}

function refreshHiddenFilter(app) {

    const state = app.element.querySelector(
        ".cc-hidden-filter filter-state"
    );

    if (!state)
        return;

    const value = String(app._ccHiddenFilter ?? -1);

    // D&D5e's filter-state setter dispatches a change event. Avoid writing the
    // same value again from that handler or the custom hidden filter recurses.
    if (String(state.value) !== value)
        state.value = value;

    const suffix =
        app._ccHiddenFilter === 1
            ? localize("HiddenOnly")
            : app._ccHiddenFilter === 0
                ? localize("HiddenAll")
                : localize("HiddenExcluded");

    state.title = `${localize("Hidden")}: ${suffix}`;

}

function refreshPublicProfileButton(toolbar) {

    if (!toolbar)
        return;

    const button = toolbar.querySelector(
        ".cc-profile-public"
    );

    if (!button)
        return;

    const activeProfile =
        StorageService.getActiveProfileId();

    const publicProfile =
        StorageService.getPublicProfileId();

    const isPublic =
        activeProfile === publicProfile;

    button.disabled = isPublic;
    button.classList.toggle("active", isPublic);

    button.title = isPublic
        ? localize("IsPublic")
        : localize("MarkPublic");

    button.innerHTML = isPublic
        ? `
            <i class="fa-solid fa-globe"></i>
            <span>${localize("Public")}</span>
            <i class="fa-solid fa-check"></i>
        `
        : `
            <i class="fa-solid fa-globe"></i>
            <span>${localize("MarkPublic")}</span>
        `;

}

function refreshProfileButtons(toolbar) {

    if (!toolbar)
        return;

    const profiles =
        StorageService.getProfiles();

    const activeProfile =
        StorageService.getActiveProfileId();

    const publicProfile =
        StorageService.getPublicProfileId();

    const deleteButton = toolbar.querySelector(
        ".cc-profile-delete"
    );

    if (!deleteButton)
        return;

    const isOnlyProfile =
        Object.keys(profiles).length <= 1;

    const isPublicProfile =
        activeProfile === publicProfile;

    deleteButton.disabled =
        isOnlyProfile || isPublicProfile;

    deleteButton.title = isPublicProfile
        ? localize("ProfileDeleteForbidden")
        : localize("DeleteProfile");

}

function refreshProfileSelect(select) {

    if (!select)
        return;

    const profiles = StorageService.getProfiles();
    const activeProfile = StorageService.getActiveProfileId();
    const publicProfile = StorageService.getPublicProfileId();

    select.replaceChildren();

    for (const profileId of Object.keys(profiles)) {

        const option = document.createElement("option");

        const profileName =
            StorageService.getProfileName(profileId);

        option.value = profileId;

        option.textContent =
            profileId === publicProfile
                ? `${profileName} — ${localize("Public")}`
                : profileName;

        option.selected =
            profileId === activeProfile;

        select.appendChild(option);

    }

}

function createToolbar(app) {

    if (
        !canCurate() ||
        !app?.element?.isConnected
    ) {
        return null;
    }

    let toolbar = app.element.querySelector(".cc-toolbar");

    if (toolbar)
        return toolbar;

    toolbar = document.createElement("div");

    toolbar.className = "cc-toolbar";
    toolbar.hidden = true;

    toolbar.innerHTML = `
        <div class="cc-duplicate-controls">
            <button type="button" class="cc-duplicates-button" aria-pressed="false">
                <i class="fa-solid fa-copy" aria-hidden="true"></i>
                <span>${localize("Duplicates")}</span>
            </button>

            <div class="cc-duplicate-tools" role="group" aria-label="${localize("Duplicates")}" hidden>

                <button
                    type="button"
                    class="cc-duplicate-priority cc-compact-toolbar-button"
                    aria-label="${localize("DuplicatePriority")}"
                    title="${localize("DuplicatePriority")}">
                    <i class="fa-solid fa-arrow-down-wide-short"></i>
                </button>

                <button
                    type="button"
                    class="cc-duplicate-apply-priority cc-compact-toolbar-button"
                    aria-label="${localize("ApplyDuplicatePriority")}"
                    title="${localize("ApplyDuplicatePriority")}">
                    <i class="fa-solid fa-check-double"></i>
                </button>

                <button
                    type="button"
                    class="cc-duplicate-translations cc-compact-toolbar-button"
                    aria-label="${localize("TranslationConflicts")}"
                    title="${localize("TranslationConflicts")}">
                    <i class="fa-solid fa-language"></i>
                </button>

                <select class="cc-translation-review-kind" aria-label="${localize("TranslationReviewKind")}" hidden>
                    <option value="different">${localize("TranslationReviewDifferent")}</option>
                    <option value="original">${localize("TranslationReviewOriginal")}</option>
                </select>

            </div>
        </div>

        <div class="cc-toolbar-selection-actions" hidden>

            <div class="cc-selection-tools">

                <span class="cc-selection-count">
                    ${format("SelectedMany", { count: 0 })}
                </span>

            </div>

            <div class="cc-toolbar-buttons">

                <button type="button" class="cc-hide">
                    <i class="fa-solid fa-eye-slash"></i>
                    ${localize("Hide")}
                </button>

                <button type="button" class="cc-show">
                    <i class="fa-solid fa-eye"></i>
                    ${localize("Show")}
                </button>

            </div>

        </div>
    `;

    toolbar.querySelector(".cc-duplicates-button").addEventListener("click", async () => {
        if (!canCurate() || !app._ccCuratorMode || app._ccTableManagerLocked || app._ccSelectingAll)
            return;

        clearSelection(app);

        if (app._ccDuplicatesOnly) {
            deactivateDuplicateMode(app, { restoreOrder: true });
            return;
        }

        app._ccDuplicatesOnly = true;
        await refreshDuplicateFilter(app);
    });

    const duplicatePriorityButton =
        toolbar.querySelector(
            ".cc-duplicate-priority"
        );

    const duplicateApplyPriorityButton =
        toolbar.querySelector(
            ".cc-duplicate-apply-priority"
        );

    const duplicateTranslationsButton =
        toolbar.querySelector(
            ".cc-duplicate-translations"
        );


    duplicatePriorityButton.addEventListener(
        "click",
        () => {
            void openDuplicatePriorityDialog(app);
        }
    );

    duplicateApplyPriorityButton.addEventListener(
        "click",
        () => {
            void applyDuplicatePriority(app);
        }
    );

    duplicateTranslationsButton.addEventListener("click", () => {
        if (!canCurate() || !app._ccDuplicatesOnly || !app._ccDuplicatesReady ||
            !supportsTranslationReview(game.i18n.lang)) return;
        app._ccTranslationConflictsOnly = !app._ccTranslationConflictsOnly;
        if (translationAuditActive(app)) {
            const audit = calculateTranslationAudit(app);
            app._ccTranslationConflictUuids = audit.different;
            app._ccTranslationOriginalUuids = audit.original;
        }
        clearSelection(app);
        updateCuratorMode(app);
        groupDuplicateItems(app);
        refreshToolbar(app);
    });

    toolbar.querySelector(".cc-translation-review-kind").addEventListener("change", event => {
        if (!translationAuditActive(app) || !app._ccDuplicatesReady) return;
        app._ccTranslationReviewKind = event.currentTarget.value === "original" ? "original" : "different";
        updateCuratorMode(app);
        groupDuplicateItems(app);
        refreshDuplicateActions(app);
    });

    toolbar.querySelector(".cc-hide").addEventListener("click", async () => {
        if (translationAuditActive(app)) return;

        const selection = [
            ...CuratorState.getSelection(app)
        ];

        await StorageService.hideMany(selection);

        clearSelection(app);

        debug("Entradas ocultadas:", selection);

    });

    toolbar.querySelector(".cc-show").addEventListener("click", async () => {
        if (translationAuditActive(app)) return;

        /*
        * Copiamos la selección porque después se vaciará.
        */
        const selection = [
            ...CuratorState.getSelection(app)
        ];

        await StorageService.showMany(selection);

        clearSelection(app);

        debug(
            "Entradas restauradas:",
            selection
        );

    });

    const container = getToolbarContainer(app);

    if (!container)
        return null;

    container.appendChild(toolbar);
    if (!container.querySelector(".cc-duplicate-summary")) {
        const summary = document.createElement("div");
        summary.className = "cc-duplicate-summary";
        summary.setAttribute("role", "status");
        summary.hidden = true;
        container.appendChild(summary);
    }

    return toolbar;

}

function refreshToolbar(app) {

    const toolbar = createToolbar(app);

    if (!toolbar)
        return;

    const count =
        CuratorState.getSelection(app).size;

    const selectionActions = toolbar.querySelector(".cc-toolbar-selection-actions");

    toolbar.querySelector(
        ".cc-selection-count"
    ).textContent =
        count === 1
            ? localize("SelectedOne")
            : format(
                "SelectedMany",
                { count }
            );

    const tableManagerLocked =
        app._ccTableManagerLocked === true;

    const curatorButton =
        app.element.querySelector(
            ".cc-curator-button"
        );

    if (curatorButton) {
        curatorButton.disabled =
            tableManagerLocked;
    }

    for (
        const checkbox
        of app.element.querySelectorAll(
            ".cc-checkbox"
        )
    ) {
        checkbox.disabled =
            tableManagerLocked;
    }

    toolbar.querySelector(".cc-hide").disabled =
        count === 0 ||
        tableManagerLocked;

    toolbar.querySelector(".cc-show").disabled =
        count === 0 ||
        tableManagerLocked;

    toolbar.hidden = !app._ccCuratorMode;
    selectionActions.hidden = !app._ccCuratorMode;

    refreshDuplicatesButton(app);
    refreshDuplicateActions(app);

}

function refreshCuratorButton(button, app) {

    button.classList.toggle(
        "active",
        app._ccCuratorMode
    );

    const label = app._ccCuratorMode
        ? localize("CuratorActive")
        : localize("Curator");

    button.title = label;
    button.setAttribute("aria-label", label);
    button.setAttribute("aria-pressed", String(Boolean(app._ccCuratorMode)));

}

function refreshDuplicatesButton(app) {

    const button =
        app.element.querySelector(
            ".cc-duplicates-button"
        );

    if (!button)
        return;

    button.disabled = app._ccSelectingAll === true || app._ccTableManagerLocked === true;

    button.classList.toggle(
        "active",
        app._ccDuplicatesOnly
    );

    const label =
        app._ccCalculatingDuplicates
            ? localize("CancelDuplicateCalculation")
            : app._ccDuplicatesOnly
            ? localize("DuplicatesActive")
            : localize("Duplicates");

    button.title = label;
    button.setAttribute("aria-label", label);
    button.setAttribute("aria-pressed", String(Boolean(app._ccDuplicatesOnly)));
    button.querySelector("i").className = app._ccCalculatingDuplicates ? "fa-solid fa-xmark" : "fa-solid fa-copy";
    button.querySelector("span").textContent = app._ccCalculatingDuplicates ? label : localize("Duplicates");

}

function refreshDuplicateBusyState(app) {

    const element = app.element;

    if (!element)
        return;

    const busy = app._ccCalculatingDuplicates === true;

    element.classList.toggle(
        "cc-duplicate-calculating",
        busy
    );

    if (app._ccBusyGuardElement !== element) {

        if (
            app._ccBusyGuardElement &&
            app._ccBusyGuard
        ) {
            for (const type of [
                "click",
                "contextmenu",
                "input",
                "change",
                "keydown"
            ]) {
                app._ccBusyGuardElement.removeEventListener(
                    type,
                    app._ccBusyGuard,
                    true
                );
            }
        }

        app._ccBusyGuard ??= event => {

            if (!app._ccCalculatingDuplicates)
                return;

            if (event.target.closest?.(".cc-duplicates-button, .cc-curator-button"))
                return;

            event.preventDefault();
            event.stopImmediatePropagation();

        };

        for (const type of [
            "click",
            "contextmenu",
            "input",
            "change",
            "keydown"
        ]) {
            element.addEventListener(
                type,
                app._ccBusyGuard,
                true
            );
        }

        app._ccBusyGuardElement = element;

    }

}

function refreshDuplicateActions(app) {

    const priorityButton =
        app.element.querySelector(
            ".cc-duplicate-priority"
        );

    const applyButton =
        app.element.querySelector(
            ".cc-duplicate-apply-priority"
        );

    const translationsButton =
        app.element.querySelector(
            ".cc-duplicate-translations"
        );


    if (
        !priorityButton ||
        !applyButton ||
        !translationsButton
    ) {
        return;
    }

    const state = duplicateToolbarState({
        curatorActive: app._ccCuratorMode,
        duplicatesActive: app._ccDuplicatesOnly,
        locale: game.i18n.lang,
        ready: app._ccDuplicatesReady,
        busy: app._ccLoadingAllResults || app._ccCalculatingDuplicates || app._ccSelectingAll,
        locked: app._ccTableManagerLocked
    });

    priorityButton.parentElement.hidden = !state.actionsVisible;
    translationsButton.hidden = !state.translationsVisible;
    const auditing = translationAuditActive(app);
    priorityButton.disabled = state.actionsDisabled || auditing;
    applyButton.disabled = state.actionsDisabled || auditing;
    translationsButton.disabled = state.actionsDisabled;
    const auditKind = translationsButton.parentElement.querySelector(".cc-translation-review-kind");
    auditKind.hidden = !auditing;
    auditKind.disabled = state.actionsDisabled;
    auditKind.value = app._ccTranslationReviewKind ?? "different";

    translationsButton.classList.toggle(
        "active",
        app._ccTranslationConflictsOnly
    );
    translationsButton.setAttribute("aria-pressed", String(Boolean(app._ccTranslationConflictsOnly)));

    const label = app._ccTranslationConflictsOnly
        ? localize("TranslationConflictsActive")
        : localize("TranslationConflicts");

    translationsButton.title = label;
    translationsButton.setAttribute("aria-label", label);
    translationsButton.innerHTML =
        '<i class="fa-solid fa-language"></i>';

    refreshDuplicateSummary(app);
}

function refreshDuplicateSummary(app) {
    const summary = app.element.querySelector(".cc-duplicate-summary");
    if (!summary) return;
    summary.hidden = !app._ccDuplicatesOnly || !app._ccDuplicatesReady;
    if (summary.hidden) return;

    const [set, resultsKey, emptyKey] = translationAuditActive(app)
        ? app._ccTranslationReviewKind === "original"
            ? [translationAuditUuids(app), "DuplicateTranslationOriginalResults", "DuplicateNoTranslationOriginalResults"]
            : [translationAuditUuids(app), "DuplicateTranslationResults", "DuplicateNoTranslationResults"]
        : [new Set([...app._ccDuplicateUuids, ...app._ccPossibleDuplicateUuids]), "DuplicateUnifiedResults", "DuplicateUnifiedEmpty"];

    const result = set.size ? format(resultsKey, { count: set.size }) : localize(emptyKey);
    const message = translationAuditActive(app) ? result + " " + localize("TranslationReviewReadOnly") : result;
    if (summary.textContent !== message) summary.textContent = message;
}

function refreshLoadingIndicator(app) {

    const indicator =
        app.element.querySelector(
            ".cc-loading-indicator"
        );

    if (!indicator)
        return;

    const text =
        indicator.querySelector(
            ".cc-loading-text"
        );

    let message = null;

    if (app._ccLoadingAllResults && app._ccCalculatingDuplicates && app._ccDuplicateLoadedCount !== null)
        message = format("DuplicateLoadProgress", { count: app._ccDuplicateLoadedCount });
    else if (app._ccLoadingAllResults)
        message = localize("LoadingResults");
    else if (app._ccCalculatingDuplicates && app._ccDuplicateScanProgress)
        message = format("DuplicateScanProgress", app._ccDuplicateScanProgress);
    else if (app._ccCalculatingDuplicates)
        message = localize("CalculatingDuplicates");
    else if (app._ccSelectingAll)
        message = localize("UpdatingSelection");

    indicator.hidden = !message;

    if (message && text.textContent !== message) text.textContent = message;

}
