# Changelog

## Unreleased

## 0.8.0

- Move duplicate detection under Curator and show exact and possible matches in one filtered list. Entries from the same source or compendium are not compared, and source priority skips ambiguous matches.
- Review ambiguous matches with a magnifier. Compare sources and only the fields that differ, open copies via native Foundry document links, and exclude or restore a comparison per profile without hiding its copies.
- Separate different translations from untranslated names. Both views respect active browser filters, including visibility, and are offered only when the Foundry interface is not in English.
- Make repeat duplicate checks faster without changing the matching rules, and keep the selection count and bulk actions visible when no entries are selected.

## 0.7.0

- Apply saved browser restrictions to a table’s own categories and direct inclusions without changing linked tables. Mark earlier unrestricted results as pending rather than rewriting them.
- Clarify filtered table batch scope and preview creations, updates, skips, generated destinations and linked dependencies before writing.
- Review possible duplicates separately, with source information and progress, without selecting ambiguous matches by priority.
- Add explicit edit, save and cancel controls for modified items, with discard confirmation and matched window titles.
- Separate the GM's editing profile from the public profile and confirm changes that affect players.
- Explain content inclusion and exclusion, improve inventory table search and identify how many units a preview will add and where.

## 0.6.0

### New

- Added reusable inventory-filling profiles for Actors, selected scene tokens, Item Piles containers and D&D5e container Items.
- Added world and compendium RollTables as inventory sources, with per-table roll and quantity formulas, live previews, editable quantities and individual removal controls.
- Added independent previews and actions for every selected destination, plus global regenerate and apply controls.
- Added persistent source filters to inventory profiles so the RollTable picker can be limited to selected compendiums.
- Added Category exclusions and a unified Category content editor for filter groups, inclusions and exclusions.
- Added configurable grouping for flat table content without introducing a redundant generated “All” subtable.

### Improvements

- Reworked Table and Category content management around compact, consistent disclosures and final-content previews.
- Kept inventory profile selectors synchronized while their configuration window is open.
- Added simple bounded dice formulas to table draws and inventory quantities.
- Improved object-count wording, bilingual coverage and validation of Spanish and English translation placeholders.
- Reduced repeated compendium lookups while resolving overrides, previews and generated-folder occupancy.

### Reliability

- Strengthened table-generation rollback so flags and TableResult identifiers are restored exactly after a failure.
- Prevented partial multi-destination inventory failures from duplicating successful writes when retried.
- Hardened profile and manager imports against inherited or invalid object relations before any setting is written.
- Added destination, transaction, inventory, override-projection, import-validation and localization regression coverage.

## 0.5.0

### New

- Added persistent global Item overrides that preserve official compendium documents and reuse the native D&D5e sheet for editing.
- Added Original and Modified views, per-field and complete reset controls, and local editing for Activities and Active Effects.
- Added a global Modified Objects manager with filtering, side-by-side comparisons, rich descriptions and bulk reset actions.
- Added live compendium entry refresh plus bulk move and delete actions in compendium folders.
- Added official Foundry/D&D5e context menus to Compendium Browser results for every supported document type.
- Added reusable manual inclusions to Categories and table Item rules.
- Added a flat “No grouping” distribution that writes objects directly into the generated table branch.
- Added a table-level “No grouping / By groups” mode that either merges Categories and manual inclusions into one deduplicated local branch or keeps them separate, while linked tables remain independent.
- Added direct access to table defaults from Foundry's module settings.
- Added nested filter groups inside reusable categories, including a live Compendium Browser editor, zero-match groups, and per-group edit, duplicate, and delete actions.
- Added reusable Category rules and the live two-list inclusion manager already used by tables.

### Improvements

- Projected overrides into the Compendium Browser, normal compendium lists, Category and Table Manager previews, tooltips and filtering.
- Materialized the resolved original-plus-override source when importing a compendium Item into an Actor, after which the embedded Item remains independent.
- Expanded native Item editing across item types and scalar system fields while keeping the original compendium document untouched.
- Simplified and reorganized Curator toolbars, table content management and the Modified Objects comparison layout.
- Renamed reusable filter groups to categories throughout the interface while preserving the existing storage format for compatibility.
- Moved the hidden-entry control into the native Compendium Browser filters as a three-state include, ignore, or exclude filter.
- Simplified the Curator toolbar and removed the duplicate defaults shortcut from the Table Manager.
- Duplicate detection now runs only on explicit request, can be cancelled, and automatically turns off when browser filters change.
- Cached hidden entries and invalidated translated duplicate metadata when source documents change.
- Categories now combine their filter groups with OR, while each group's criteria retain the Compendium Browser's AND semantics.
- Table generation now reevaluates persisted Category and restriction criteria instead of relying on cached UUID matches.
- Linked tables remain opaque RollTable references whose parent controls only the relationship weight.
- Compact table and Category rows show more content without changing their hierarchy.
- Table restrictions are dormant and hidden while their stored data remains available for compatibility.
- Legacy direct objects are preserved and presented as the table's Manual inclusion source.
- Made table inclusions more visible and added live selected/available counters plus bulk selection controls.
- Redesigned table inclusions as two synchronized lists: live Browser results and a persistent draft selection that remains stable while filters, searches, and tabs change.
- Aligned table inclusions and distribution controls with the Table Manager's neutral base styling.
- Nested Category filter groups and inclusions under Content, and moved each table's local distribution mode into the Content heading.

### Reliability

- Centralized override resolution, storage, index projection and Foundry 14 import materialization with fail-closed validation.
- Kept compendium directories synchronized after moving or deleting entries and folder contents without requiring a Foundry reload.
- Added regression coverage for override sessions, patch persistence, projected filtering, Actor imports, embedded structures and manager rendering.
- Added cancellation checks between duplicate-loading and document-resolution batches.
- Added automated coverage for dormant restrictions, manual inclusions, local-source unions, and linked-table boundaries.
- Added an explicit v6-to-v7 migration that preserves existing category identifiers and converts every flat category into one same-named group without merging data.
- Kept version 1, 2 and 3 table bundles and legacy complete backups importable; new table bundles export Category-level inclusions as version 4.
- Prevented the custom hidden-state control from recursively redispatching its own change event during live browser synchronization.
- Kept manual inclusions in direct-content generation and migrated existing direct profiles explicitly to the grouped layout.
- Kept every Category disclosure independent and placed Rules before Content without reopening sibling sections during updates.
- Preserved explicit Category and table inclusions when zero-price rules filter their automatic content.

## 0.4.0

### New

- Added a complete RollTable manager with reusable filter groups, linked tables, recursive generation, configurable grouping and weighted distributions.
- Added visual manager folders and first-generation folder mirroring for world and compendium destinations.
- Added grouped item draws, stock quantities, price adjustments and Item Piles restocking workflows.
- Added import and export for individual tables and complete portable manager backups.
- Added bulk table selection, folder-level generation, and independent visual folders for filter groups.

### Improvements

- Redesigned table content as compact expandable branches with on-demand rendering.
- Linked tables now reproduce their original structure as a strictly read-only preview; only the parent relationship weight is editable.
- Generated technical tables are centralized below a root `Subtables` folder while preserving the manager hierarchy.
- Existing generated tables remain in their user-selected destination when updated.
- Manual inclusions now belong to filter groups and object rules use an extensible checklist.
- Improved duplicate handling, filter previews, table creation, searches and manager ergonomics.
- Redesigned filter groups as compact expandable cards with inline filters, matching objects and table usage.

### Reliability

- Failed generations now roll back updated tables and remove partially created documents.
- Added validation for complete backups, profile dependencies, folder relations and cyclic table links.
- Recursive draws now resolve linked RollTables from both the world and compendiums.
- Replaced runtime Table Manager method patches with explicit integration points.
- Added automated syntax, manifest and regression tests.
