const MAX_RESULTS = 100;
const DICE_FORMULA = /^(?<dice>[1-9]\d*)d(?<faces>[1-9]\d*)(?<modifier>[+-]\d+)?$/i;

/** Keep draw counts deliberately smaller in scope than arbitrary Roll formulas. */
export function normalizeDrawCount(value, fallback = 1) {
    const formula = String(value ?? "").trim().toLowerCase().replace(/\s*([+-])\s*/g, "$1");
    if (/^[1-9]\d*$/.test(formula))
        return String(Math.min(MAX_RESULTS, Number(formula)));

    const match = formula.match(DICE_FORMULA);
    if (!match)
        return String(fallback);

    const dice = Number(match.groups.dice);
    const faces = Number(match.groups.faces);
    const modifier = Number(match.groups.modifier ?? 0);
    if (![dice, faces, modifier, dice * faces + modifier].every(Number.isSafeInteger) ||
        dice > MAX_RESULTS || faces > 1000 || dice + modifier < 1)
        return String(fallback);

    return formula;
}

/** Strict user input validation, separate from legacy storage normalization. */
export function validateDrawCount(value) {
    const formula = String(value ?? "").trim().toLowerCase().replace(/\s*([+-])\s*/g, "$1");
    if (!formula || normalizeDrawCount(formula, "") !== formula)
        throw new Error("COMPENDIUM_CURATOR.DrawCountInvalid");
    return formula;
}

export async function evaluateDrawCount(value, {
    RollClass = globalThis.Roll,
    random = Math.random
} = {}) {
    const formula = validateDrawCount(value);
    let total;
    if (/^[1-9]\d*$/.test(formula)) {
        total = Number(formula);
    }
    else if (RollClass) {
        const roll = await new RollClass(formula).evaluate();
        total = Number(roll.total);
    }
    else {
        const match = formula.match(DICE_FORMULA);
        const dice = Number(match.groups.dice);
        const faces = Number(match.groups.faces);
        const modifier = Number(match.groups.modifier ?? 0);
        total = modifier;
        for (let index = 0; index < dice; index++)
            total += 1 + Math.floor(random() * faces);
    }
    if (!Number.isFinite(total)) throw new Error("COMPENDIUM_CURATOR.DrawCountInvalid");
    return Math.min(MAX_RESULTS, Math.max(1, Math.floor(total)));
}
