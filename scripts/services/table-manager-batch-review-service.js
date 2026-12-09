// A batch always acts on the filter, not on the expansion state of folders.
export function getFilteredTableElements(element) {
    return [...(element?.querySelectorAll(
        ".cc-table-manager-profile[data-profile-id]"
    ) ?? [])].filter(row => !row.hidden);
}

/**
 * Collect the approved roots and every implicit table write. Inspection reads
 * the current documents and filters; it must never provision a destination.
 */
export async function planTableBatch(profileIds, {
    profiles,
    childrenFor,
    isPending,
    inspect,
    onlyPending = false
}) {
    const requestedIds = new Set((profileIds ?? []).filter(Boolean));
    const inspected = new Map();
    const writes = new Map();
    const skipped = new Map();
    const roots = [];
    const getProfile = id => Object.hasOwn(profiles, id) ? profiles[id] : null;

    async function visit(id, ancestors = new Set()) {
        if (ancestors.has(id))
            return { reason: "BatchTableReviewDependency" };
        if (inspected.has(id)) return inspected.get(id);
        const profile = getProfile(id);
        if (!profile)
            return { reason: "BatchTableReviewMissing" };

        const path = new Set(ancestors).add(id);
        const dependencies = [];
        for (const childId of childrenFor(profile)) {
            const child = await visit(childId, path);
            if (child.reason) {
                const blocked = {
                    reason: "BatchTableReviewDependency",
                    blockerName: child.blockerName ?? getProfile(childId)?.name ?? childId
                };
                inspected.set(id, blocked);
                return blocked;
            }
            dependencies.push(childId);
        }

        let result;
        try {
            result = await inspect(profile, dependencies.length > 0);
        }
        catch {
            result = { reason: "BatchTableReviewUnavailable" };
        }
        const details = {
            ...result, dependencies,
            revision: profile.revision,
            generatedRevision: profile.generation?.generatedRevision
        };
        inspected.set(id, details);
        return details;
    }

    function include(id) {
        if (writes.has(id)) return;
        const details = inspected.get(id);
        for (const childId of details.dependencies) include(childId);
        writes.set(id, {
            id, name: getProfile(id).name,
            ...details
        });
        skipped.delete(id);
    }

    for (const id of requestedIds) {
        const profile = getProfile(id);
        let details;
        try {
            details = !profile
                ? { reason: "BatchTableReviewMissing" }
                : onlyPending && !(await isPending(profile))
                    ? { reason: "BatchTableReviewUpToDate" }
                    : await visit(id);
        }
        catch {
            details = { reason: "BatchTableReviewUnavailable" };
        }
        if (details.reason) {
            if (!writes.has(id)) skipped.set(id, {
                id, name: profile?.name ?? id,
                ...details, action: "skip"
            });
        }
        else {
            include(id);
            roots.push(id);
        }
    }

    const rootSet = new Set(roots);
    return {
        roots,
        rows: [...writes.values(), ...skipped.values()]
            .map(row => ({ ...row, linked: row.action !== "skip" && !rootSet.has(row.id) }))
    };
}

export async function confirmTableBatch(plan) {
    const t = key => game.i18n.localize(`COMPENDIUM_CURATOR.${key}`);
    const escape = value => foundry.utils.escapeHTML(String(value ?? ""));
    const sections = [
        ["create", "BatchTableReviewCreate"],
        ["update", "BatchTableReviewUpdate"],
        ["skip", "BatchTableReviewSkip"]
    ].map(([action, key]) => {
        const rows = plan.rows.filter(row => row.action === action);
        if (!rows.length) return "";
        const items = rows.map(row => {
            const notes = [
                row.destination,
                row.linked ? t("BatchTableReviewLinked") : "",
                row.reason ? [t(row.reason), row.blockerName].filter(Boolean).join(": ") : ""
            ].filter(Boolean);
            return `<li><strong>${escape(row.name)}</strong>${
                notes.length ? ` <span>· ${escape(notes.join(" · "))}</span>` : ""
            }</li>`;
        }).join("");
        return `<section><h3>${escape(t(key))} (${rows.length})</h3><ul>${items}</ul></section>`;
    }).join("");
    const content = `<p>${escape(t("BatchTableReviewHint"))}</p>
        <div style="max-height: min(45vh, 26rem); overflow-y: auto" tabindex="0">${sections}</div>`;
    const options = {
        window: { title: t("BatchTableReviewTitle") },
        content, rejectClose: false, modal: true
    };
    const Dialog = foundry.applications.api.DialogV2;
    if (!plan.roots.length) {
        await Dialog.prompt(options);
        return false;
    }
    return Dialog.confirm({
        ...options,
        yes: { label: t("BatchTableReviewConfirm") }
    });
}
