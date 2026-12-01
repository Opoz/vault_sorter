# Plan for the v3 Vault Archive only

USSA's Vault Archive of 18.11.2026 (v3) replaces the download of 21.10.2025 (v2). Most files kept their names, but some moved or were renamed:

- the S-M-L runners moved into their own folder;
- the M sustainer 1F modules and facades gained a "_Sustainer" suffix;
- the XL heavyweight roofs are cut to fit a plate under a new name;
- S, M and L boxes come again as "Upd" versions;
- the pull-out handle was redesigned into several parts.

v3 also merges the four manuals into one Instructions Manual of 67 pages.

The planner's part measurements, rules and manual citations now follow v3 only. Someone loading a v2 folder sees the parts that are missing, shown in red, and a message naming the v3 archive. Layouts saved against v2 keep their print progress and painted colours: the renamed files are mapped to their v3 names when a layout is loaded (`src/editor/vaultV3.ts`). The v2 pull-out handle has no v3 counterpart, so progress on it is dropped.

Where v3 leaves something open, the rule is flagged as inferred rather than picked silently:

- whether the split XL boxes take the Short or the Tall connector;
- how many Box Covers for bolts go in a Box;
- the heat-insert count for the pull-out handle, where the hardware list and the assembly pages disagree.

## Considered Options

- **Support both v2 and v3.** Look parts up under either name, and keep two sets of measurements and citations. It works for everyone, but every rule and test carries both versions, and v3 fixes geometry problems that people should print from anyway. Rejected (the user's choice).
- **v3 only, without mapping saved progress.** Simpler, but anyone partway through printing a tower would lose their counts for every renamed file. Rejected.
