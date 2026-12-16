# Rust Dependency Audit

Last reviewed: 2026-12-16 after upgrading Rust to `1.100.1`, `tauri` to `2.13.1` (`tauri-cli 2.13.1`), `specta` to `2.0.0-rc.29` / `tauri-specta` to `2.0.0-rc.30`, and migrating timestamps from `chrono` to `jiff 1.1.1`. Next scheduled review: 2027-03-16, or earlier when any new advisory appears.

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

A raw `cargo audit --json` run on 2026-12-16 reports 0 reviewed advisories: 0 vulnerabilities, 0 unsoundness warnings, and 0 unmaintained warnings. RustSec database commit `6ec1da012ca7d3ca50dbd106194d42cbf6d84f3b`. The exception registry is empty.

The following upgrades resolved the four remaining RustSec advisories. GitHub lists `RUSTSEC-2024-0429` as [GHSA-wrw7-89jp-8q8g](https://rustsec.org/advisories/RUSTSEC-2024-0429.html).

- Upgraded `tauri` to `2.13.1` (`tauri-build 2.8.1`, `tauri-cli 2.13.1`) and optional E2E crates `tauri-plugin-wdio` / `tauri-plugin-wdio-webdriver` to `2.0.0-next.1`, moving the Linux GTK/WebKit stack to `gtk 0.19.0`, `webkit2gtk 3.1.0`, and `glib 0.22.11`. This resolved `RUSTSEC-2024-0429` (`glib 0.18.5`) and removed `RUSTSEC-2024-0370` (`proc-macro-error 1.0.4`).
- Upgraded `specta` to `2.0.0-rc.29`, `specta-typescript` to `0.0.16`, and `tauri-specta` to `2.0.0-rc.30`, removing `RUSTSEC-2024-0436` (`paste 1.0.15`).
- Migrated all workspace timestamps from `chrono` to `jiff 1.1.1` (`default-features = false, features = ["std"]`), removing `RUSTSEC-2026-0543` (`chrono 0.4.46`).

## Previous reviews

On 2026-12-15, running `cargo update` upgraded `tauri` to `2.12.7` (`urlpattern` `0.3.0 -> 0.6.0`), `tauri-plugin-wdio` to `1.5.1`, and `tauri-cli` to `2.12.6`, which removed all five unmaintained `unic-* 0.9.0` crates (`RUSTSEC-2025-0075`, `RUSTSEC-2025-0080`, `RUSTSEC-2025-0081`, `RUSTSEC-2025-0098`, `RUSTSEC-2025-0100`).

Registry reconciliation on 2026-10-04 removed ten GTK3 unmaintained advisory entries no longer reported by the current advisory database. The 2026-10-14 raw audit (database commit `6aed84668c23d7f535077a9fe918bf1fa0f6a5bc`) still reports the same ten IDs and classifications. Linux inverse dependency trees for quick-xml, glib, proc-macro-error, paste and unic-char-range confirm the locked paths and exposures below. No new advisory exceptions were added.

On 2026-10-28, `RUSTSEC-2026-0414` caused the CI audit to fail for locked `pulldown-cmark 0.13.4`. Updating only that package to patched `0.13.5` restored the same ten reviewed findings without adding an exception. The affected `ENABLE_WIKILINKS` option is not enabled by the application's Markdown parser.

On 2026-11-09, `RUSTSEC-2026-0433` (`pulldown-cmark 0.13.5`) and `RUSTSEC-2026-0459` (`libsqlite3-sys 0.35.0`, bundled SQLite) caused the CI audit to fail. Updating `pulldown-cmark` to patched `0.13.6` and `rusqlite` from `0.37.0` to `0.41.1` (which resolves `libsqlite3-sys 0.39.1`) restored the same ten reviewed findings without adding an exception. The `rusqlite` upgrade removed implicit `usize` conversions; the one runtime read now converts from `i64`. The affected `ENABLE_WIKILINKS` option remains disabled in the application's Markdown parser.

On 2026-11-19, the registry review had expired and `RUSTSEC-2026-0543` (unmaintained, `chrono 0.4.45`) was new. Updating only `wayland-scanner` from 0.31.10 to 0.31.11 resolves patched `quick-xml 0.41.0` and removes `RUSTSEC-2026-0194` and `RUSTSEC-2026-0195`. `chrono` is a direct dependency with no patched release; it is registered as an unmaintained exception until timestamps migrate to `jiff` or `time`. The remaining exceptions were re-reviewed with unchanged inverse paths.

On 2026-11-11, `RUSTSEC-2026-0486` (unsound, `rustix 1.1.4`, transitive through the Linux clipboard and Wayland stack) caused the CI audit to fail. Updating only `rustix` to patched `1.1.6` restored the same ten reviewed findings without adding an exception.

`cargo update --dry-run` on 2026-10-14 proposes 192 package changes, including wayland-scanner 0.31.11 with quick-xml 0.42.0, Tauri 2.12.3, and removal of the unic family. These are available upgrade paths, not an unavailable-upstream blocker. This feature release temporarily retains the audited lockfile pending targeted dependency upgrade and platform validation, with a one-month review deadline rather than a quarterly extension. The dry run did not mutate Cargo.lock or demonstrate upgrade behavior. In particular, the broader Tauri upgrade requires revalidating the pinned CLI/runtime major-minor contract. At that time the two quick-xml vulnerabilities affected static protocol XML at build time and glib was a transitive runtime dependency.

## Review Procedure

1. Run `cargo audit --json` without ignores and compare every advisory id and classification with this registry.
2. Run `cargo tree -i <package>@<version>` for each retained group to record the current inverse dependency path.
3. Apply compatible lockfile updates before considering an ignore.
4. Run a time-boxed Tauri, clipboard-plugin, Specta, GTK, and Wayland upgrade spike for graph-constrained items.
5. Remove resolved ids from `scripts/rust-audit-exceptions.json` and this document in the same change.
6. Run `bun run rust:audit`, `cargo test --workspace`, `cargo clippy --workspace --all-targets -- -D warnings`, and the applicable package checks.
7. Update the review dates and evidence for every retained ignore.

At minimum, repeat this procedure quarterly and whenever upgrading Tauri, `tauri-plugin-clipboard-manager`, `tauri-specta`, Wayland, GTK, or the Linux webview stack.
