use std::{
    collections::HashSet,
    fs,
    io::Read,
    path::{Component, Path, PathBuf},
};

use base64::{Engine, engine::general_purpose::STANDARD};
use sha2::{Digest, Sha256};

use crate::{
    Result,
    domain::{Attachment, AttachmentDraft},
    error::validation,
    services::SessionService,
};

pub const MAX_ATTACHMENT_BYTES: u64 = 25 * 1024 * 1024;

pub mod chat;
pub mod chat_cleanup;
pub mod chat_imports;
mod cleanup;
pub mod creation;
pub(crate) mod managed_import;
mod raster;
pub(crate) use cleanup::is_exact_attachment_path;
pub use cleanup::{
    delete_session_attachment_files, delete_session_with_attachment_files, retry_attachment_cleanup,
};
pub use raster::is_raster_image_data_url;

/// A UUIDv4 string is 36 characters; the on-disk basename is
/// `{attachment_id}_{filename}`, so this plus the `_` separator is the fixed
/// overhead every stored filename must leave room for.
const ATTACHMENT_ID_PREFIX_LENGTH: usize = 36 + 1;

/// Most filesystems (ext4, APFS, NTFS) cap a single path component at 255
/// bytes. `MAX_ATTACHMENT_FILENAME_BYTES` keeps the *stored* filename well
/// under `255 - ATTACHMENT_ID_PREFIX_LENGTH` so the UUID-prefixed on-disk
/// name (`{attachment_id}_{filename}`) never approaches that limit, turning
/// what would otherwise be a raw OS `ENAMETOOLONG` I/O error into a clean
/// validation error raised before any file is written.
pub(crate) const MAX_ATTACHMENT_FILENAME_BYTES: usize = 200;

const _: () = assert!(MAX_ATTACHMENT_FILENAME_BYTES + ATTACHMENT_ID_PREFIX_LENGTH <= 255);

#[derive(Debug, Default, Eq, PartialEq)]
pub struct AttachmentReconciliationReport {
    pub missing_files: Vec<String>,
    pub stray_files: Vec<String>,
}

pub fn import_managed_attachment(
    service: &SessionService,
    app_data_dir: impl AsRef<Path>,
    session_id: &str,
    entry_id: Option<String>,
    source_path: impl AsRef<Path>,
) -> Result<Attachment> {
    // Session/Entry ownership is validated by `import_managed_attachment_bytes`
    // below, which every caller of this function ultimately goes through; no
    // need to duplicate that check here before we even touch the filesystem.
    let source_path = source_path.as_ref();
    if !source_path.is_file() {
        return Err(validation("attachment source must be a file"));
    }

    let metadata = fs::metadata(source_path)?;
    if metadata.len() > MAX_ATTACHMENT_BYTES {
        return Err(validation(format!(
            "attachment must be at most {MAX_ATTACHMENT_BYTES} bytes"
        )));
    }

    let filename = source_path
        .file_name()
        .and_then(|value| value.to_str())
        .map(safe_filename)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| validation("attachment filename is required"))?;
    let bytes = read_attachment_bytes(source_path)?;
    import_managed_attachment_bytes(
        service,
        app_data_dir,
        session_id,
        entry_id,
        filename,
        guess_mime_type(source_path).map(str::to_string),
        bytes,
    )
}

pub fn import_clipboard_screenshot_data_url(
    service: &SessionService,
    app_data_dir: impl AsRef<Path>,
    session_id: &str,
    entry_id: Option<String>,
    filename: String,
    data_url: &str,
) -> Result<Attachment> {
    let (mime_type, bytes) = decode_image_data_url(data_url)?;
    raster::ensure_raster_image(&mime_type, &bytes)?;
    import_managed_attachment_bytes(
        service,
        app_data_dir,
        session_id,
        entry_id,
        filename,
        Some(mime_type),
        bytes,
    )
}

pub fn decode_image_data_url(data_url: &str) -> Result<(String, Vec<u8>)> {
    let (mime_type, encoded) = data_url
        .split_once(",")
        .ok_or_else(|| validation("clipboard screenshot data URL is invalid"))?;
    if !mime_type.starts_with("data:image/") || !mime_type.ends_with(";base64") {
        return Err(validation(
            "clipboard screenshot must be a base64 image data URL",
        ));
    }
    if base64_encoded_len_exceeds_decoded_limit(encoded.len(), MAX_ATTACHMENT_BYTES) {
        return Err(validation(format!(
            "attachment must be at most {MAX_ATTACHMENT_BYTES} bytes"
        )));
    }
    let bytes = STANDARD
        .decode(encoded)
        .map_err(|_| validation("clipboard screenshot data URL could not decode"))?;
    if bytes.len() as u64 > MAX_ATTACHMENT_BYTES {
        return Err(validation(format!(
            "attachment must be at most {MAX_ATTACHMENT_BYTES} bytes"
        )));
    }
    let mime_type = mime_type
        .trim_start_matches("data:")
        .trim_end_matches(";base64")
        .to_string();
    if raster::raster_image_format(&mime_type).is_none() {
        return Err(validation("Images must be PNG, JPEG, WebP or GIF"));
    }
    Ok((mime_type, bytes))
}

pub fn import_managed_attachment_bytes(
    service: &SessionService,
    app_data_dir: impl AsRef<Path>,
    session_id: &str,
    entry_id: Option<String>,
    filename: String,
    mime_type: Option<String>,
    bytes: Vec<u8>,
) -> Result<Attachment> {
    service
        .get_session(session_id)?
        .ok_or_else(|| crate::QaScribeError::NotFound(session_id.to_string()))?;
    if let Some(entry_id) = &entry_id {
        service.require_entry_in_session(entry_id, session_id)?;
    }
    import_managed_attachment_with(
        app_data_dir,
        AttachmentDraft {
            session_id: session_id.into(),
            entry_id,
            filename,
            mime_type,
            size_bytes: 0,
            sha256: String::new(),
            relative_path: String::new(),
        },
        bytes,
        |_, _| Ok(()),
        |draft| service.create_attachment(draft),
    )
}

pub(crate) fn import_managed_attachment_with<T>(
    app_data_dir: impl AsRef<Path>,
    draft: AttachmentDraft,
    bytes: Vec<u8>,
    before_write: impl FnOnce(&AttachmentDraft, &str) -> Result<()>,
    persist: impl FnOnce(AttachmentDraft) -> Result<T>,
) -> Result<T> {
    let prepared = managed_import::PreparedManagedAttachment::new(draft, bytes)?;
    before_write(&prepared.draft, &prepared.temp_relative)?;
    prepared.write(app_data_dir.as_ref())?;
    let result = persist(prepared.draft.clone());
    if result.is_err() {
        let _ = fs::remove_file(app_data_dir.as_ref().join(&prepared.draft.relative_path));
    }
    result
}

pub fn delete_attachment_with_file(
    service: &SessionService,
    app_data_dir: impl AsRef<Path>,
    attachment_id: &str,
) -> Result<bool> {
    let Some(attachment) = service.get_attachment(attachment_id)? else {
        return Ok(true);
    };
    let relative_path = Path::new(&attachment.relative_path);
    if !is_safe_relative_path(relative_path) {
        return Err(validation("attachment path is invalid"));
    }
    if service.attachment_is_referenced(attachment_id)? {
        return Ok(false);
    }
    let path = app_data_dir.as_ref().join(relative_path);
    if path.exists() {
        // Remove the file first so a filesystem failure leaves the row intact
        // and the cleanup can be retried. If the later row delete fails, the
        // same retry can finish deleting the now-fileless, unreferenced row.
        fs::remove_file(path)?;
    }
    service.delete_attachment(attachment_id)?;
    Ok(true)
}

pub fn reconcile_attachment_files(
    service: &SessionService,
    app_data_dir: impl AsRef<Path>,
) -> Result<AttachmentReconciliationReport> {
    let app_data_dir = app_data_dir.as_ref();
    let mut expected_paths = HashSet::new();
    let mut missing_files = Vec::new();

    for session in service.list_sessions()? {
        for attachment in service.list_attachments(&session.id)? {
            let relative_path = PathBuf::from(&attachment.relative_path);
            if !is_safe_relative_path(&relative_path) {
                missing_files.push(attachment.relative_path);
                continue;
            }
            let normalized = relative_path.to_string_lossy().replace('\\', "/");
            expected_paths.insert(normalized.clone());
            if !app_data_dir.join(relative_path).is_file() {
                missing_files.push(normalized);
            }
        }
    }

    let mut stray_files = Vec::new();
    let attachments_root = app_data_dir.join("attachments");
    collect_stray_attachment_files(
        app_data_dir,
        &attachments_root,
        &expected_paths,
        &mut stray_files,
    )?;
    missing_files.sort();
    stray_files.sort();
    Ok(AttachmentReconciliationReport {
        missing_files,
        stray_files,
    })
}

pub fn encode_attachment_preview_data_url(attachment: &Attachment, bytes: &[u8]) -> String {
    let mime_type = attachment
        .mime_type
        .as_deref()
        .unwrap_or("application/octet-stream");
    format!("data:{mime_type};base64,{}", STANDARD.encode(bytes))
}

pub fn attachment_preview_data_url(
    service: &SessionService,
    app_data_dir: impl AsRef<Path>,
    attachment_id: &str,
) -> Result<Option<String>> {
    let Some((attachment, bytes)) = attachment_file_bytes(service, app_data_dir, attachment_id)?
    else {
        return Ok(None);
    };
    Ok(Some(encode_attachment_preview_data_url(
        &attachment,
        &bytes,
    )))
}

pub fn read_managed_attachment_bytes(
    app_data_dir: impl AsRef<Path>,
    attachment: &Attachment,
) -> Result<Vec<u8>> {
    managed_attachment_bytes(app_data_dir.as_ref(), attachment)
}

pub fn attachment_file_bytes(
    service: &SessionService,
    app_data_dir: impl AsRef<Path>,
    attachment_id: &str,
) -> Result<Option<(Attachment, Vec<u8>)>> {
    let Some(attachment) = service.get_attachment(attachment_id)? else {
        return Ok(None);
    };
    let bytes = managed_attachment_bytes(app_data_dir.as_ref(), &attachment)?;
    Ok(Some((attachment, bytes)))
}

pub(crate) fn managed_attachment_bytes(
    app_data_dir: &Path,
    attachment: &Attachment,
) -> Result<Vec<u8>> {
    let attachment_id = &attachment.id;
    let relative_path = PathBuf::from(&attachment.relative_path);
    if !is_safe_relative_path(&relative_path) {
        return Err(validation("stored attachment path is invalid"));
    }
    let bytes = read_attachment_bytes(&app_data_dir.join(relative_path))?;
    if bytes.len() as i64 != attachment.size_bytes {
        return Err(crate::QaScribeError::InvalidStoredValue {
            field: "attachment file bytes",
            value: format!(
                "Attachment file failed integrity check (size mismatch for attachment {attachment_id})"
            ),
        });
    }
    // Files are small (screenshots and text logs), so re-hashing on every read
    // is cheap; this catches on-disk corruption or tampering that a bare file
    // read would silently hand back as if nothing were wrong.
    if hex_sha256(&bytes) != attachment.sha256 {
        return Err(crate::QaScribeError::InvalidStoredValue {
            field: "attachment file bytes",
            value: format!(
                "Attachment file failed integrity check (sha256 mismatch for attachment {attachment_id})"
            ),
        });
    }
    Ok(bytes)
}

fn read_attachment_bytes(path: &Path) -> Result<Vec<u8>> {
    // Reject stationary special files before open (a FIFO open can block).
    if !fs::metadata(path)?.is_file() {
        return Err(validation("attachment source must be a regular file"));
    }
    let file = fs::File::open(path)?;
    let metadata = file.metadata()?;
    if !metadata.is_file() {
        return Err(validation("attachment source must be a regular file"));
    }
    if metadata.len() > MAX_ATTACHMENT_BYTES {
        return Err(validation(format!(
            "attachment must be at most {MAX_ATTACHMENT_BYTES} bytes"
        )));
    }
    read_attachment_stream(file)
}

fn read_attachment_stream(reader: impl Read) -> Result<Vec<u8>> {
    // Metadata is only an early rejection. A growing/replaced file is still
    // bounded during reading; one sentinel byte distinguishes the exact limit.
    let mut bytes = Vec::new();
    reader
        .take(MAX_ATTACHMENT_BYTES + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_ATTACHMENT_BYTES {
        return Err(validation(format!(
            "attachment must be at most {MAX_ATTACHMENT_BYTES} bytes"
        )));
    }
    Ok(bytes)
}

pub(crate) fn hex_sha256(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

pub(crate) fn safe_filename(filename: &str) -> String {
    filename
        .chars()
        .map(|character| match character {
            'a'..='z' | 'A'..='Z' | '0'..='9' | '.' | '-' | '_' => character,
            _ => '_',
        })
        .collect::<String>()
        .trim_matches('.')
        .to_string()
}

fn base64_encoded_len_exceeds_decoded_limit(encoded_len: usize, decoded_limit: u64) -> bool {
    encoded_len > max_base64_encoded_len(decoded_limit)
}

fn max_base64_encoded_len(decoded_limit: u64) -> usize {
    ((decoded_limit as usize).saturating_add(2) / 3) * 4
}

fn is_safe_relative_path(path: &Path) -> bool {
    path.components()
        .all(|component| matches!(component, Component::Normal(_)))
}

fn collect_stray_attachment_files(
    app_data_dir: &Path,
    directory: &Path,
    expected_paths: &HashSet<String>,
    stray_files: &mut Vec<String>,
) -> Result<()> {
    if !directory.exists() {
        return Ok(());
    }
    for entry in fs::read_dir(directory)? {
        let entry = entry?;
        let path = entry.path();
        if path.is_dir() {
            collect_stray_attachment_files(app_data_dir, &path, expected_paths, stray_files)?;
            continue;
        }
        if !path.is_file() {
            continue;
        }
        let Ok(relative_path) = path.strip_prefix(app_data_dir) else {
            continue;
        };
        let normalized = relative_path.to_string_lossy().replace('\\', "/");
        if !expected_paths.contains(&normalized) {
            stray_files.push(normalized);
        }
    }
    Ok(())
}

fn guess_mime_type(path: &Path) -> Option<&'static str> {
    match path
        .extension()
        .and_then(|value| value.to_str())
        .map(str::to_ascii_lowercase)
    {
        Some(extension) if extension == "png" => Some("image/png"),
        Some(extension) if extension == "jpg" || extension == "jpeg" => Some("image/jpeg"),
        Some(extension) if extension == "gif" => Some("image/gif"),
        Some(extension) if extension == "webp" => Some("image/webp"),
        Some(extension) if extension == "txt" || extension == "log" => Some("text/plain"),
        Some(extension) if extension == "json" => Some("application/json"),
        _ => None,
    }
}

#[cfg(test)]
mod tests;

#[cfg(test)]
mod chat_tests;
