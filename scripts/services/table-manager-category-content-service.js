import {
    TableManagerApplication
} from "../applications/table-manager-application.js";
import {
    TableCategoryContentApplication
} from "../applications/table-category-content-application.js";

const ACTION = "manageCategoryContent";

async function openCategoryContent(application, categoryId) {
    const current = application._ccCategoryContentManager;

    if (current?.rendered) {
        if (current.categoryId === categoryId) {
            current.bringToFront();
            return;
        }

        await current.close();
    }

    application._closeProfileActionsPopover?.();
    const contentManager = new TableCategoryContentApplication(
        application,
        categoryId
    );
    application._ccCategoryContentManager = contentManager;
    contentManager.render({ force: true });
}

function onManageCategoryContent(event, target) {
    event.preventDefault();
    event.stopPropagation();

    const categoryId = String(
        target.closest("[data-filter-group-id]")
            ?.dataset?.filterGroupId ?? ""
    ).trim();

    if (categoryId)
        void openCategoryContent(this, categoryId);
}

export function registerTableManagerCategoryContent() {
    TableManagerApplication.DEFAULT_OPTIONS.actions[ACTION] =
        onManageCategoryContent;
}
