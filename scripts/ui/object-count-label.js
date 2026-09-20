/** Keep the count wording consistent across table previews and category cards. */
export function formatObjectCount(count) {
    const key = Number(count) === 1
        ? "COMPENDIUM_CURATOR.GroupObjectCountOne"
        : "COMPENDIUM_CURATOR.GroupObjectCount";
    return game.i18n.format(key, { count });
}
