/**
 * Part files renamed or moved between the Vault download of 21.10.2025 (v2) and the Vault Archive of 18.11.2026
 * (v3). Layouts saved against v2 recorded print progress and painted colours by file path; this carries them over
 * to the v3 files. Files that v3 replaced with a different design (the pull-out handle) have no counterpart, so
 * their progress is dropped.
 */
const RENAMES: readonly [RegExp, string][] = [
  // Unzipped on Windows, v2's "²" folder names came out as "┬▓".
  [/┬▓/g, '²'],
  // Runner slides and guides moved into an S-M-L folder (XL runners kept theirs).
  [/^(01\. DRAWERS\/07\. Universal\/Runners)\/(x\d Runner (?:Guide|Slide)\.stl)$/, '$1/S-M-L Runners/$2'],
  // S, M and L boxes are used in their updated ("Upd") versions.
  [/^(01\. DRAWERS\/0[123]\. [SML] Families\/[SML]\d\/Boxes\/[SML]\d Box \dF)\.stl$/, '$1 Upd.stl'],
  [/^(.*\/XL\d) Heavyweight Roof Cut\.stl$/, '$1 Heawyweight Roof (Cut to fit on a plate).stl'],
  [/^(02\. SUSTAINERS\/02\. M Families\/M\d\/Modules\/M\d 1F Module) \.stl$/, '$1_Sustainer.stl'],
  [/^(02\. SUSTAINERS\/02\. M Families\/Facades)\/M2F Facade\.stl$/, '$1/M2F Facade_Sustainer.stl'],
  [/^(02\. SUSTAINERS\/02\. M Families\/Facades)\/M4f Facade\.stl$/, '$1/M4F Facade_Sustainer.stl'],
  [/^(01\. DRAWERS\/01\. S Families\/S4\/Modules\/S4 Module) 1f\.stl$/, '$1 1F.stl'],
]

/** The v3 path for a part file path saved against v2; unchanged when the file kept its name. */
export function toV3Path(path: string): string {
  return RENAMES.reduce((p, [from, to]) => p.replace(from, to), path)
}
