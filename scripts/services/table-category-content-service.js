function normalizeUuids(values) {
    return [
        ...new Set(
            Array.from(values ?? [])
                .map(value =>
                    String(value ?? "").trim()
                )
                .filter(Boolean)
        )
    ];
}

export function getCategoryManualIncludeUuids(
    category,
    { applyManualExcludes = true } = {}
) {
    const excluded = new Set(applyManualExcludes ? category?.manualExcludes ?? [] : []);
    return normalizeUuids([
        ...(category?.manualIncludes ?? []),
        ...Array.from(category?.groups ?? [])
            .flatMap(group =>
                group?.manualIncludes ?? []
            )
    ]).filter(uuid => !excluded.has(uuid));
}

export function getCategoryAutomaticMatchUuids(
    category
) {
    const manualUuids = new Set(
        getCategoryManualIncludeUuids(category)
    );
    const groups = Array.from(
        category?.groups ?? []
    );
    const matches = groups.length
        ? groups.flatMap(group =>
            group?.matches ?? []
        )
        : category?.matches ?? [];

    const excluded = new Set(category?.manualExcludes ?? []);
    return normalizeUuids(matches)
        .filter(uuid =>
            !manualUuids.has(uuid) && !excluded.has(uuid)
        );
}

export function getCategoryAllUuids(category) {
    return normalizeUuids([
        ...getCategoryAutomaticMatchUuids(
            category
        ),
        ...getCategoryManualIncludeUuids(
            category
        )
    ]);
}
