// The UUIDs stored alongside browser criteria are a historical preview cache,
// never a source of restrictions. Older payloads without criteria stay neutral.
export function getSavedTableRestrictionFilters(profile) {
    if (profile?.type === "nested") return null;
    const filters = (profile?.restrictions ?? profile?.globalFilters)?.browser?.filters;
    if (!filters || typeof filters !== "object" || Array.isArray(filters)) return null;

    const meaningfulAdditional = Object.values(filters.additional ?? {}).some(value => {
        if (value === 1 || value === -1) return true;
        if (!value || typeof value !== "object" || Array.isArray(value)) return false;
        if (Object.hasOwn(value, "min") || Object.hasOwn(value, "max")) {
            return [value.min, value.max].some(bound =>
                bound !== "" && bound != null && Number.isFinite(Number(bound))
            );
        }
        return Object.values(value).some(state => state === 1 || state === -1);
    });

    // The D&D5e browser distinguishes "all types" (absent) from explicitly
    // selecting none (an empty array/set), which must match zero documents.
    const hasTypeSelection = Array.isArray(filters.types) || filters.types instanceof Set;
    const hasCriteria = (
        typeof filters.documentClass === "string" && filters.documentClass.trim() ||
        hasTypeSelection ||
        typeof filters.name === "string" && filters.name.trim() ||
        Array.isArray(filters.arbitrary) && filters.arbitrary.length ||
        meaningfulAdditional
    );
    return hasCriteria ? filters : null;
}

export const TABLE_RESTRICTION_POLICY = 1;

export function hasUnappliedTableRestrictions(profile) {
    return Boolean(
        getSavedTableRestrictionFilters(profile) &&
        Number(profile?.generation?.restrictionPolicy ?? 0) < TABLE_RESTRICTION_POLICY
    );
}
