use qa_scribe_core::{
    ai::{
        ProviderCapability,
        codex_read_sources::{
            CODEX_RESERVED_NAME_ARGS, CodexAtlassianStatus, CodexMcpInventory,
            codex_atlassian_status_from_list, codex_atlassian_tools, codex_mcp_inventory,
            codex_reserved_name_free,
        },
        generation_tools::codex_mcp_list_args,
        provider_capabilities,
    },
    domain::{AiProvider, GenerationReadSource},
};

mod cache;
pub mod codex_atlassian;
mod defaults;
mod detection;
mod models;
mod probe;
mod rollout;
#[cfg(test)]
mod tests;
mod types;

#[allow(unused_imports)]
pub use types::{
    ProviderCatalogRollout, ProviderCatalogSource, ProviderCatalogState, ProviderDefaultOrigin,
    ProviderDefaultOriginKind, ProviderDefaultResolution, ProviderDefaultSnapshot,
    ProviderDefaultValue, ProviderDescriptor, ProviderDiscoveryError, ProviderDiscoveryErrorCode,
    ProviderDiscoveryState, ProviderEvidenceConfidence, ProviderModelAvailability,
    ProviderModelCapabilities, ProviderModelCatalogSnapshot, ProviderModelDescriptor,
    ProviderModelSource, ProviderReadiness, ProviderResolutionScope, ProviderState, ProviderStatus,
    ProviderWarning, ProviderWarningSeverity,
};

use cache::{
    cache_readiness, cached_readiness, clear_readiness_cache, retain_last_successful_discovery,
};
use detection::{detect_capability, provider_readiness_with_runners};
use probe::ProbeRunner;
use probe::{DetectionMode, SystemProbeRunner};

use crate::jobs::JobControl;
use crate::provider_command::{ProviderPathMode, invalidate_provider_path_cache};

pub fn cancel_active_provider_discovery() {
    probe::cancel_all_provider_discovery();
}

#[tauri::command]
pub async fn get_provider_status() -> ProviderStatus {
    tauri::async_runtime::spawn_blocking(provider_status_with_system_runner)
        .await
        .unwrap_or_else(|_| provider_status_with_system_runner())
}

#[tauri::command]
pub async fn refresh_provider_status() -> ProviderStatus {
    clear_readiness_cache();
    invalidate_provider_path_cache();
    tauri::async_runtime::spawn_blocking(|| {
        provider_status_with_system_runner_for_mode(DetectionMode::Deep)
    })
    .await
    .unwrap_or_else(|_| provider_status_with_system_runner_for_mode(DetectionMode::Fast))
}

pub fn provider_readiness_for_job(provider: AiProvider, control: &JobControl) -> ProviderReadiness {
    provider_readiness_with_runners(
        provider,
        &SystemProbeRunner::for_job(ProviderPathMode::Fast, control),
        &SystemProbeRunner::for_job(ProviderPathMode::Deep, control),
    )
}

/// The Codex MCP servers that are on, so Generate can turn each off, and the
/// sign-in of QA Scribe's Atlassian server when `read_sources` need it.
/// Fails closed: if the list cannot be read, the run does not start.
pub fn codex_mcp_inventory_for_job(
    control: &JobControl,
    read_sources: &[GenerationReadSource],
) -> Result<CodexMcpInventory, String> {
    let with_atlassian = !codex_atlassian_tools(read_sources).is_empty();
    let list = codex_mcp_list_for_job(control, with_atlassian)?;
    codex_mcp_inventory(&list, with_atlassian)
}

/// Chat leaves unrelated servers enabled. Only Generate needs to validate
/// their names for use as command-line configuration keys.
pub fn codex_atlassian_status_for_job(
    control: &JobControl,
) -> Result<CodexAtlassianStatus, String> {
    codex_atlassian_status_from_list(&codex_mcp_list_for_job(control, true)?)
}

fn codex_mcp_list_for_job(control: &JobControl, with_atlassian: bool) -> Result<String, String> {
    let runner = SystemProbeRunner::for_job(ProviderPathMode::Deep, control);
    if with_atlassian {
        codex_reserved_name_free_with(&runner)?;
    }
    let args = codex_mcp_list_args(with_atlassian);
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    // Listing checks each HTTP server's sign-in status, which takes about
    // five seconds for an unreachable server, so the short probe limit is
    // too tight here.
    let probe = runner.run_with_timeout("codex", &args, std::time::Duration::from_secs(20));
    if !probe.success {
        return Err(format!(
            "Could not list Codex MCP servers for this run: {}",
            probe.stderr
        ));
    }
    Ok(probe.stdout)
}

/// Refuses a user Codex server with QA Scribe's reserved Atlassian name
/// before any command adds QA Scribe's URL to it.
fn codex_reserved_name_free_with(runner: &SystemProbeRunner) -> Result<(), String> {
    let probe = runner.run_with_timeout(
        "codex",
        CODEX_RESERVED_NAME_ARGS,
        std::time::Duration::from_secs(10),
    );
    codex_reserved_name_free(probe.success, &probe.stderr)
}

#[cfg(test)]
fn provider_status_with_runner(runner: &impl ProbeRunner, mode: DetectionMode) -> ProviderStatus {
    ProviderStatus {
        providers: provider_capabilities()
            .into_iter()
            .map(|capability| detect_capability(capability, runner, mode).descriptor)
            .collect(),
        catalog_rollout: rollout::provider_catalog_rollout(),
    }
}

fn provider_status_with_system_runner() -> ProviderStatus {
    provider_status_with_system_runner_for_mode(DetectionMode::Fast)
}

fn provider_status_with_system_runner_for_mode(mode: DetectionMode) -> ProviderStatus {
    let capabilities = provider_capabilities();
    let readinesses = if mode == DetectionMode::Deep {
        std::thread::scope(|scope| {
            capabilities
                .into_iter()
                .map(|capability| scope.spawn(move || detect_system_capability(capability, mode)))
                .collect::<Vec<_>>()
                .into_iter()
                .map(|worker| {
                    worker
                        .join()
                        .expect("provider detection worker should complete")
                })
                .collect::<Vec<_>>()
        })
    } else {
        capabilities
            .into_iter()
            .map(|capability| detect_system_capability(capability, mode))
            .collect()
    };

    ProviderStatus {
        providers: readinesses
            .into_iter()
            .map(|(_, readiness)| readiness.descriptor)
            .collect(),
        catalog_rollout: rollout::provider_catalog_rollout(),
    }
}

fn detect_system_capability(
    capability: ProviderCapability,
    mode: DetectionMode,
) -> (AiProvider, ProviderReadiness) {
    let provider = capability.id;
    // A fresh runner gives every provider its own absolute transaction
    // deadline. Deep detection runs providers concurrently, so one slow CLI
    // cannot consume another provider's budget or add its timeout serially.
    let runner = SystemProbeRunner::new(mode.into());
    let fingerprint = runner.cache_fingerprint(provider);
    if mode == DetectionMode::Fast
        && let Some(cached) = cached_readiness(provider, mode, fingerprint)
    {
        return (provider, cached);
    }
    let readiness = detect_capability(capability, &runner, mode);
    let readiness = if mode == DetectionMode::Deep {
        retain_last_successful_discovery(provider, fingerprint, readiness)
    } else {
        readiness
    };
    cache_readiness(provider, mode, fingerprint, &readiness);
    (provider, readiness)
}
