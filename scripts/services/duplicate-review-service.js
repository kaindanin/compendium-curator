/** Review heuristics. Nothing in this module changes the exact duplicate identity. */
export function normalizePossibleDuplicateName(name) {
    return String(name ?? "")
        .normalize("NFKC")
        .trim()
        .replace(/\s+/gu, " ")
        .toLocaleLowerCase("en");
}

export function normalizeReorderedOriginalName(name) {
    const normalized = normalizePossibleDuplicateName(name);
    const parts = normalized.split(",").map(part => part.trim());

    // Catalogue names may invert a short qualifier (e.g. "Poison, Basic").
    // Don't guess at compounds with several comma-separated qualifiers.
    return parts.length === 2 && parts.every(Boolean)
        ? `${parts[1]} ${parts[0]}`
        : normalized;
}

/**
 * Find candidate clusters, never duplicates safe for automation. A shared key must
 * bridge at least two distinct exact identities. Keep clusters separated by document
 * class, but allow different item subtypes so players can compare different editions.
 */
export function findPossibleDuplicateGroups(entries) {
    const byUuid = new Map(
        entries.filter(row => row.uuid && row.documentName && row.identity)
            .map(row => [row.uuid, row])
    );
    const parents = new Map();
    const sizes = new Map();
    const buckets = new Map();

    const find = uuid => {
        let parent = parents.get(uuid) ?? uuid;
        while (parents.has(parent)) parent = parents.get(parent);
        if (parent !== uuid) parents.set(uuid, parent);
        return parent;
    };

    for (const row of byUuid.values()) {
        for (const [kind, name] of [
            ["display", normalizePossibleDuplicateName(row.displayName)],
            ["original", normalizeReorderedOriginalName(row.originalName)]
        ]) {
            if (!name) continue;
            const key = `${kind}\0${row.documentName}\0${name}`;
            if (!buckets.has(key)) buckets.set(key, []);
            buckets.get(key).push(row);
        }
    }

    const candidates = new Set();
    for (const bucket of buckets.values()) {
        if (new Set(bucket.map(row => row.identity)).size < 2) continue;

        // Merge overlapping groups without comparing every pair of entries.
        for (const { uuid } of bucket) {
            candidates.add(uuid);
            let a = find(bucket[0].uuid);
            let b = find(uuid);
            if (a === b) continue;
            if ((sizes.get(a) ?? 1) < (sizes.get(b) ?? 1)) [a, b] = [b, a];
            parents.set(b, a);
            sizes.set(a, (sizes.get(a) ?? 1) + (sizes.get(b) ?? 1));
        }
    }

    const groups = new Map();
    for (const row of byUuid.values()) {
        if (!candidates.has(row.uuid)) continue;
        const key = find(row.uuid);
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(row.uuid);
    }

    return [...groups.values()];
}

/** A preference label is useful only when one ranked UUID clearly wins. */
export function preferredReviewDuplicate(group, getSourceId, orderedSourceIds) {
    const ranks = new Map(orderedSourceIds.map((id, rank) => [id, rank]));
    let winner = null;
    let bestRank = Infinity;
    for (const uuid of group) {
        const rank = ranks.get(getSourceId(uuid));
        if (rank === undefined) continue;
        if (rank < bestRank) {
            bestRank = rank;
            winner = uuid;
        } else if (rank === bestRank) {
            winner = null;
        }
    }
    return winner;
}
