# Rust Dependency Audit

Last reviewed: 2026-12-15 after upgrading the workspace lockfile to `tauri 2.12.7` (`tauri-cli 2.12.6`). Next scheduled review: 2027-03-15, or earlier when a removal trigger below occurs.

## Gate

`bun run rust:audit` runs raw `cargo audit --json` against `Cargo.lock`, compares every finding with the exact reviewed registry in `scripts/rust-audit-exceptions.json`, and is wired into the shared CI/release validation action. A new vulnerability, unsoundness warning, unmaintained warning, or yanked crate fails the gate unless its finding identity and current package/version metadata already match that registry. Advisory-backed findings retain their RustSec ID; warnings without an advisory use `<kind>:<package>` as their identity, with the version checked separately.

The quality target is zero unexplained or stale ignores. Zero total ignores is desirable, but upstream-constrained transitive advisories may remain when their exposure, blocker, and review trigger are current.

Every ignore must record:

- advisory classification and affected package/version;
- affected build target and application exposure;
- dependency path or upstream owner;
- patched version or replacement when one exists;
- why the compatible graph cannot use that fix today;
- review date and removal trigger.

## Current Registry

A raw `cargo audit --json` run on 2026-12-15 reports 4 reviewed advisories: 0 vulnerabilities, 1 unsoundness warning, and 3 unmaintained warnings.

On 2026-12-15, running `cargo update` upgraded `tauri` to `2.12.7` (`urlpattern` `0.3.0 -> 0.6.0`), `tauri-plugin-wdio` to `1.5.1`, and `tauri-cli` to `2.12.6`, which removed all five unmaintained `unic-* 0.9.0` crates (`RUSTSEC-2025-0075`, `RUSTSEC-2025-0080`, `RUSTSEC-2025-0081`, `RUSTSEC-2025-0098`, `RUSTSEC-2025-0100`). The remaining four advisories (`glib 0.18.5`, `proc-macro-error 1.0.4`, `paste 1.0.15`, and `chrono 0.4.46`) were re-reviewed with unchanged blockers and renewed through 2027-03-15.

Registry reconciliation on 2026-10-04 removed ten GTK3 unmaintained advisory entries no longer reported by the current advisory database. The 2026-10-14 raw audit (database commit `6aed84668c23d7f535077a9fe918bf1fa0f6a5bc`) still reports the same ten IDs and classifications. Linux inverse dependency trees for quick-xml, glib, proc-macro-error, paste and unic-char-range confirm the locked paths and exposures below. No new advisory exceptions were added.

On 2026-10-28, `RUSTSEC-2026-0414` caused the CI audit to fail for locked `pulldown-cmark 0.13.4`. Updating only that package to patched `0.13.5` restored the same ten reviewed findings without adding an exception. The affected `ENABLE_WIKILINKS` option is not enabled by the application's Markdown parser.

On 2026-11-09, `RUSTSEC-2026-0433` (`pulldown-cmark 0.13.5`) and `RUSTSEC-2026-0459` (`libsqlite3-sys 0.35.0`, bundled SQLite) caused the CI audit to fail. Updating `pulldown-cmark` to patched `0.13.6` and `rusqlite` from `0.37.0` to `0.41.1` (which resolves `libsqlite3-sys 0.39.1`) restored the same ten reviewed findings without adding an exception. The `rusqlite` upgrade removed implicit `usize` conversions; the one runtime read now converts from `i64`. The affected `ENABLE_WIKILINKS` option remains disabled in the application's Markdown parser.

On 2026-11-19, the registry review had expired and `RUSTSEC-2026-0543` (unmaintained, `chrono 0.4.45`) was new. Updating only `wayland-scanner` from 0.31.10 to 0.31.11 resolves patched `quick-xml 0.41.0` and removes `RUSTSEC-2026-0194` and `RUSTSEC-2026-0195`. `chrono` is a direct dependency with no patched release; it is registered as an unmaintained exception until timestamps migrate to `jiff` or `time`. The remaining exceptions were re-reviewed with unchanged inverse paths.

On 2026-11-11, `RUSTSEC-2026-0486` (unsound, `rustix 1.1.4`, transitive through the Linux clipboard and Wayland stack) caused the CI audit to fail. Updating only `rustix` to patched `1.1.6` restored the same ten reviewed findings without adding an exception.

`cargo update --dry-run` on 2026-10-14 proposes 192 package changes, including wayland-scanner 0.31.11 with quick-xml 0.42.0, Tauri 2.12.3, and removal of the unic family. These are available upgrade paths, not an unavailable-upstream blocker. This feature release temporarily retains the audited lockfile pending targeted dependency upgrade and platform validation, with a one-month review deadline rather than a quarterly extension. The dry run did not mutate Cargo.lock or demonstrate upgrade behavior. In particular, the broader Tauri upgrade requires revalidating the pinned CLI/runtime major-minor contract. The two quick-xml vulnerabilities are build-only on static protocol XML; glib remains runtime-transitively reachable and is not claimed to be fixed.

### Vulnerabilities

None. The `quick-xml` advisories were removed on 2026-11-19 by updating `wayland-scanner` to 0.31.11.

### Unsoundness

| Advisory | Package | Exposure and blocker | Removal trigger |
| --- | --- | --- | --- |
| `RUSTSEC-2024-0429` | `glib 0.18.5` | Transitive Linux GTK3 runtime stack. The affected `VariantStrIter` implementation is patched in `glib >=0.20.0`, but Tauri's current Linux GTK3 graph remains on the 0.18 line. | Remove when the Tauri/Linux webview graph moves to a patched `glib`; recheck during every Tauri upgrade review. |

### Previously reported GTK3 binding advisories

`RUSTSEC-2024-0411` through `RUSTSEC-2024-0420` previously covered `gdkwayland-sys`, `gdk`, `atk`, `gdkx11-sys`, `gtk`, `atk-sys`, `gdkx11`, `gdk-sys`, `gtk3-macros`, and `gtk-sys` 0.18.x. The 2026-10-04 audit no longer reports these IDs, so they are not current exceptions. The packages still exist in the Linux dependency graph; removal of an advisory is not evidence of a runtime package replacement.

Removal trigger: upgrade the upstream Tauri/Linux webview stack away from the unmaintained GTK3 bindings. Recheck every Tauri release considered by the project and during the Phase 5 upgrade spike.

### Other unmaintained transitive packages

| Advisories | Packages | Exposure and blocker | Removal trigger |
| --- | --- | --- | --- |
| `RUSTSEC-2026-0543` | `chrono 0.4.46` | Direct dependency (clock and serde features) for timestamps. Unmaintained, no known vulnerability, no patched release. | Remove when timestamps migrate to `jiff` or `time`. |
| `RUSTSEC-2024-0370` | `proc-macro-error 1.0.4` | Transitive build/procedural-macro dependency; no maintained release in the same package line. | Remove when the owning upstream dependency migrates to a maintained diagnostic crate. |
| `RUSTSEC-2024-0436` | `paste 1.0.15` | Transitive macro dependency; the crate is unmaintained and has no patched release. | Remove when upstream stops depending on `paste` or adopts maintained equivalent code. |

The exact advisory-by-advisory inverse paths, target reachability, blockers, patched versions, and review triggers are enforced in `scripts/rust-audit-exceptions.json`; the tables above are the human-readable grouping.

## Phase 5 Upgrade Spike

The 2026-07-13 spike updated every compatible lockfile dependency first, including `anyhow 1.0.102 -> 1.0.103`, `tauri 2.11.3 -> 2.11.5`, and `tauri-runtime-wry 2.11.3 -> 2.11.4`. The `RUSTSEC-2026-0190` ignore was removed after the compatible `anyhow` fix.

The direct constrained packages were then checked against the current crates.io releases:

- `tauri 2.11.5`, `tauri-plugin-clipboard-manager 2.3.2`, `tauri-specta 2.0.0-rc.25`, and `wayland-scanner 0.31.10` are already the latest published versions used by this graph;
- `cargo tree --target x86_64-unknown-linux-gnu -i quick-xml@0.39.4` confirms the remaining path is clipboard manager → arboard → wl-clipboard-rs → Wayland protocols/scanner;
- `cargo tree --target x86_64-unknown-linux-gnu -i glib@0.18.5` confirms Tauri, wry, tao, and WebKit still converge on the GTK3 0.18 family even though newer standalone `glib` releases exist.

At that July review, no compatible current Tauri/clipboard/Wayland upgrade removed the 20 retained findings. The October reconciliation leaves ten current exceptions without changing the dependency graph. Re-run the upgrade spike when a direct version above changes or at the scheduled review date.

## Review Procedure

1. Run `cargo audit --json` without ignores and compare every advisory id and classification with this registry.
2. Run `cargo tree -i <package>@<version>` for each retained group to record the current inverse dependency path.
3. Apply compatible lockfile updates before considering an ignore.
4. Run a time-boxed Tauri, clipboard-plugin, Specta, GTK, and Wayland upgrade spike for graph-constrained items.
5. Remove resolved ids from `scripts/rust-audit-exceptions.json` and this document in the same change.
6. Run `bun run rust:audit`, `cargo test --workspace`, `cargo clippy --workspace --all-targets -- -D warnings`, and the applicable package checks.
7. Update the review dates and evidence for every retained ignore.

At minimum, repeat this procedure quarterly and whenever upgrading Tauri, `tauri-plugin-clipboard-manager`, `tauri-specta`, Wayland, GTK, or the Linux webview stack.
