# Compendium Curator

**English** | [Español](README.es.md)

## What is Compendium Curator?

Compendium Curator enhances the D&D5e Compendium Browser by allowing Game Masters to hide individual entries from installed compendiums without modifying or duplicating their original content.

Create independent profiles for different campaigns, worlds, or settings, and control which items, spells, features, and other entries players can find in the Compendium Browser.

Forget about spending hours creating and organizing custom compendiums just to combine selected content from different sourcebooks. Select what you do not want to display, hide it, and keep the Compendium Browser clean and adapted to each campaign.

## Features

* Hide individual entries from the Compendium Browser.
* Restore hidden entries.
* Select multiple entries using checkboxes.
* Select all visible entries with a master checkbox.
* Filter hidden entries with the Compendium Browser's native three-state control.
* Visually identify hidden entries.
* Create and delete configuration profiles.
* Maintain independent hidden-entry lists for each profile.
* Choose a fixed public profile for players.
* Allow the GM to change editing profiles without altering what players see.
* Automatically synchronize changes between connected clients.
* Restrict administration controls to users who can modify world settings.
* Preserve configuration data between sessions.
* Restrict entry previews to their names so they do not interfere with module controls.
* Interface available in English and Spanish.
* Rename and duplicate profiles.
* Export and import profiles.
* Detect and group duplicate entries within the current browser results.
* Define a global source priority to decide which duplicate copy to keep.
* Automatically select lower-priority copies for hiding.
* Detect duplicate entries with inconsistent translations.
* Display loading indicators during long operations.
* Create content and composite tables directly from the Compendium Browser.
* Visually organize tables into folders and reproduce that structure on first generation.
* Select, generate, move, or delete several table profiles at once, including folder-level generation.
* Browse reusable categories as compact expandable cards and organize them in independent visual folders.
* Apply table-wide filters across every category and inspect them in the table preview.
* Configure categories, weights, object rules, exclusions, and linked tables from one view.
* Export one table or create a complete Manager backup with folders and defaults.

## Requirements

* Foundry Virtual Tabletop 14 or later.
* D&D5e system 5.3.0 or later.

## Manual Installation

1. Download or copy the module folder.

2. Place it inside the Foundry modules directory:

   ```text
   Data/modules/compendium-curator
   ```

3. Restart Foundry Virtual Tabletop.

4. Enable **Compendium Curator** from the world's module settings.

## Usage

Open the D&D5e Compendium Browser.

Compendium Curator controls will appear at the top for users who have permission to modify world settings.

### Curator Mode

Click **Curator** to display selection checkboxes beside the entries.

After selecting entries, use:

* **Hide** to remove them from the browser.
* **Restore** to make them visible again.

The checkbox in the column header selects or deselects all entries matching the browser's current filters, automatically loading additional results when necessary.

### Hidden Entries

Use **Hidden** inside the regular Compendium Browser filters. It uses the same three-state control as D&D5e: green shows only hidden entries, neutral shows both, and red excludes hidden entries. Hidden entries remain faded whenever they are visible.

### Duplicates

Click **Duplicates** to display only entries whose original name matches another entry within the current Compendium Browser results.

The analysis runs only when requested. While it is running, the button becomes **Cancel** and the rest of the browser is temporarily locked. Changing a browser tab, search, type, or filter turns duplicate mode off instead of recalculating it automatically.

The filter respects the current category, search, sources, and other active browser filters.

Duplicate copies are grouped together to make comparison easier. When translations are available, translated copies are shown first within the group.

The three-state **Hidden** filter also controls which hidden entries participate in duplicate detection.

#### Source Priority

Click **Priority** to order sources from the one you prefer to keep to the lowest priority.

The priority is stored globally for the world and is independent of the current browser category or filters.

Click **Apply priority** to automatically select every duplicate copy except the one belonging to the highest-priority source.

This action only changes the selection. Entries are not hidden until you click **Hide**, allowing you to review and manually adjust the selection first.

#### Different Translations

Click **Translations** to display only duplicate groups containing two or more different translations for the same original name.

Untranslated copies may still appear within these groups for comparison, but one translated copy and one untranslated original do not count as a translation conflict by themselves.

**Possible duplicates** is a separate review mode. It catches candidates such as reordered original names or identical translated labels. Compare the original name and source before deciding what to hide. Apply Priority only selects exact matches, not these candidates. During a scan, Curator shows loading or checking progress; you can cancel without changing anything.

### Table Manager

Click **Manage tables** in the Compendium Browser to open the Manager. Creating a table only asks for a name; it can then be composed from reusable Categories, direct objects, and linked tables through its actions menu.

The **Content** block brings Categories, direct objects, and linked tables together. Categories and direct objects are configurable local sources. Linked tables reproduce their original structure as a read-only view, while only the relationship weight remains editable from the parent table.

The **Categories** tab uses the same compact expandable layout. Each Category contains one or more **Filter groups**: criteria inside a group are combined with AND, while sibling groups are combined with OR. The Category deduplicates the resulting union by UUID, and tables reuse that complete Category as an inclusion source.

The `+` button under **Filter groups** opens an editor synchronized with the Compendium Browser. Filter, search, tab, and mode changes immediately refresh the represented criteria, count, and document preview. Saving persists the criteria; the match list is only a preview cache and is recalculated from those criteria. Zero-match groups are supported.

Storage migration from v6 to v7 preserves every existing identifier and table relation. Each previous flat Category becomes a Category with one same-named group carrying its criteria, matches, and inclusions unchanged. Migration from v7 to v8 explicitly separates direct objects and converts former Global filters into restrictions. Categories are never merged and no arbitrary grouping is invented. Existing complete backups and table bundles remain importable; new exports use format 3.

**Table restrictions** saved from the Compendium Browser filter the table’s own categories and direct inclusions when generating. The content review shows entries excluded by a restriction. Linked tables apply their own rules. Previously generated tables with saved restrictions are marked pending and are not rewritten until you choose to regenerate them.

Manager folders are a visual organization. When a table is generated for the first time, that structure is reproduced in the default world or compendium destination. Later updates keep the document in its current location; if the user manually moves it elsewhere, the Manager does not force it back. Technical subtables are stored below the root **Subtables** folder and mirror the Manager organization.

The configuration menu can export or restore a complete backup containing profiles, categories, folders, and defaults. Exporting a single table retains its dependencies, but imports it at the root without carrying over its visual source folder. Table defaults are edited from **Game Settings → Configure Settings → Compendium Curator**.

Batch table buttons show the number of tables matching the filter, including ones in collapsed folders. Review the proposed creations, updates, omissions and destinations before generating. The content editor can explain why an entry is included or excluded; linked tables keep their own rules.

### Modified objects

Use **Original** to consult the source and **Modified** to view the result. Enter edit mode, then choose **Save** or **Cancel**. Closing or switching views with an unsaved draft asks before discarding it. The original compendium entry is not overwritten by an override.

### Inventory filling

From the context menu of an actor or a supported container, choose **Fill inventory**. Configure reusable inventory profiles under the module settings. Search source tables by name, compendium or folder, and check the preview and destination before adding items. The preview does not write anything until you confirm.

### Profiles

Each profile maintains its own list of hidden entries.

The profile selector changes the profile currently being edited by the GM.

The settings menu beside the selector allows the GM to:

* Create a profile.
* Rename a profile.
* Duplicate a profile.
* Export a profile to a file.
* Import a profile from a file.
* Mark the active profile as public.
* Delete a profile.

The public profile is identified in the selector by the **Public** label.

### Public Profile

Players always use the profile marked as public.

The toolbar identifies the **Editing profile** separately from the profile **Players see**. Hiding an entry filters the browser; it does not change document permissions.

The GM can switch to another profile to prepare content, perform tests, or configure a different campaign without changing what players can see.

When another profile is marked as public, open player browsers are updated automatically.

The public profile cannot be deleted until another profile has been marked as public.

## Permissions

Users with permission to modify world settings can:

* Enable Curator Mode.
* Display hidden entries.
* Hide and restore entries.
* Create, switch, and delete profiles.
* Choose the public profile.

Other players do not see the module controls and always use the rules from the public profile.

## Storage

Configuration is stored as a Foundry world setting.

Each world independently maintains:

* Its profiles.
* The GM's active profile.
* The public profile.
* The hidden entries belonging to each profile.

## Compatibility

Compendium Curator modifies the D&D5e Compendium Browser interface.

Future changes to the browser's internal structure may require an update to the module.

## Version

See the [published releases](https://github.com/kaindanin/compendium-curator/releases) for version history.

## Author

**Argulf**

## Support the Project

Compendium Curator is free and open-source.

If you find the module useful and would like to support its development and maintenance, you can buy me a coffee:

[Support the project on Ko-fi](https://ko-fi.com/argulf)
