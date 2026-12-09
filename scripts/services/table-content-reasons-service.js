import { TableProfileService } from "./table-profile-service.js";
import { buildDirectContentGenerationSources } from "./table-manager-direct-content-editor-service.js";
import { getTableChildren } from "./table-profile-relations-service.js";
import { prepareDnd5eIndexedEntries } from "../ui/dnd5e-document-list.js";

const PREVIEW_LIMIT = 150;
const reasonKeys = {
    group: "ContentReasonsMatchedGroup",
    manualInclude: "ContentReasonsManualInclude",
    manualExclude: "ContentReasonsManualExclude",
    price: "ContentReasonsPrice",
    disabled: "ContentReasonsDisabled",
    unavailable: "ContentReasonsUnavailable"
};
const namespace = "COMPENDIUM_CURATOR.";
const isRejection = kind => ["manualExclude", "price", "disabled", "unavailable"].includes(kind);

function collector() {
    const decisions = new Map();
    return {
        decisions,
        record({ uuid, kind, source, group }, owner) {
            if (!uuid || !reasonKeys[kind]) return;
            const scope = [owner, source].filter(Boolean).join(" / ");
            const reasons = decisions.get(uuid) ?? new Map();
            reasons.set(JSON.stringify([kind, scope, group]), { kind, scope, group });
            decisions.set(uuid, reasons);
        }
    };
}

export async function explainCategoryContent(browserApp, category) {
    const { decisions, record } = collector();
    const resolved = await TableProfileService.resolveLocalContentSources(browserApp, {
        filterGroups: [category], directUuids: [], manualExcludes: []
    }, { onDecision: decision => record(decision) });
    for (const uuid of category.manualExcludes ?? [])
        record({ uuid, kind: "manualExclude", source: category.name });
    return { included: new Set(resolved.candidates.map(item => item.uuid)), decisions };
}

/** Saved browser restrictions are not used by the current local resolver.
 * A saved match list is a cache, not evidence that a restriction ran.
 */
export function hasSavedContentRestrictions(profile) {
    const fields = (profile?.restrictions ?? profile?.globalFilters)?.browser?.filters;
    const hasValue = value => {
        if (typeof value === "string") return value.trim().length > 0;
        if (value && typeof value === "object") {
            if (Object.hasOwn(value, "min") || Object.hasOwn(value, "max"))
                return [value.min, value.max].some(bound =>
                    bound !== "" && bound != null && Number.isFinite(Number(bound))
                );
            return Object.values(value).some(hasValue);
        }
        return value === true || (typeof value === "number" && value !== 0);
    };
    return hasValue(fields);
}

/** Uses the same local source resolution and active groups as the source
 * preview. When walking linked tables, evaluate each one's own profile only.
 */
export async function explainTableContent(browserApp, profile, profiles, categories, { linked = false } = {}) {
    const { decisions, record } = collector();
    const included = new Set();
    const seen = new Set();
    let hasInactiveRestrictions = false;
    async function visit(table) {
        if (!table || seen.has(table.id)) return;
        seen.add(table.id);
        if (table.type === "content") {
            hasInactiveRestrictions ||= hasSavedContentRestrictions(table);
            const report = decision => record(decision, table.name);
            const sources = await buildDirectContentGenerationSources(
                table, browserApp, categories, { onDecision: report }
            );
            for (const source of sources) {
                for (const group of source.groups) {
                    for (const entry of group.entries) {
                        if (group.enabled && group.effectiveShare > 0 && entry.effectiveShare > 0)
                            included.add(entry.uuid);
                        else if (!group.enabled) report({
                            uuid: entry.uuid, kind: "disabled", source: source.name
                        });
                    }
                }
            }
            for (const uuid of table.manualExcludes ?? [])
                report({ uuid, kind: "manualExclude" });
        }
        if (linked) {
            for (const relation of getTableChildren(table, profiles)) {
                if (relation.enabled) await visit(profiles[relation.profileId]);
            }
        }
    }
    await visit(profile);
    return { included, decisions, hasInactiveRestrictions };
}

function prepareSection(uuids, decisions) {
    const entries = prepareDnd5eIndexedEntries(uuids);
    return {
        total: entries.length,
        entries: entries.slice(0, PREVIEW_LIMIT).map(entry => ({
            ...entry,
            reasons: [...(decisions.get(entry.uuid)?.values() ?? [])].map(({ kind, scope, group }) => {
                const key = `${namespace}${reasonKeys[kind]}`;
                const reason = group
                    ? game.i18n.format(key, { group })
                    : game.i18n.localize(key);
                return scope
                    ? game.i18n.format(`${namespace}ContentReasonsScoped`, { reason, source: scope })
                    : reason;
            })
        })),
        limit: PREVIEW_LIMIT,
        truncated: entries.length > PREVIEW_LIMIT
    };
}

export function prepareContentExplanation({ included, decisions, hasInactiveRestrictions }) {
    const excluded = [...decisions.keys()].filter(uuid =>
        !included.has(uuid) &&
        [...decisions.get(uuid).values()].some(({ kind }) => isRejection(kind))
    );
    return {
        included: prepareSection(included, decisions),
        excluded: prepareSection(excluded, decisions),
        hasInactiveRestrictions,
        hasExclusions: excluded.length > 0
    };
}

export async function renderContentExplanation(trace, key) {
    const data = prepareContentExplanation(trace);
    const render = (file, context) => foundry.applications.handlebars.renderTemplate(file, context);
    const list = "modules/compendium-curator/templates/table-content-preview.hbs";
    data.included.html = await render(list, {
        entries: data.included.entries, key: `${key}:included`
    });
    if (data.hasExclusions) {
        data.excluded.html = await render(list, {
            entries: data.excluded.entries, key: `${key}:excluded`
        });
    }
    return {
        count: data.included.total,
        html: await render("modules/compendium-curator/templates/table-content-explanation.hbs", data)
    };
}
