export function supportsTranslationReview(locale) {
    const language = String(locale || "en").trim().split(/[-_]/u, 1)[0].toLowerCase();
    return Boolean(language && language !== "en");
}

export function duplicateToolbarState({ curatorActive, duplicatesActive, locale, ready, busy, locked }) {
    const actionsVisible = Boolean(curatorActive && duplicatesActive);
    return {
        actionsVisible,
        translationsVisible: actionsVisible && supportsTranslationReview(locale),
        actionsDisabled: !actionsVisible || !ready || Boolean(busy || locked)
    };
}
