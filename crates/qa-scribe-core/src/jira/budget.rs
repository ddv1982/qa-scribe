use super::Evidence;
use crate::domain::JiraSourceState;
use std::collections::HashSet;

const LIMIT: usize = 64_000;

// Satisfy short fields first. Remaining sources share the unused capacity,
// so a long comment or the first page cannot displace later evidence.
pub(super) fn allocate(e: &mut Evidence) {
    let primary = format!("{}/", e.key);
    let mut entries: Vec<_> = e
        .fragments
        .iter_mut()
        .map(|(name, body)| {
            let weight = if name.contains("/comment/") {
                1
            } else if name.starts_with(&primary) {
                8
            } else if name.starts_with("Confluence/") {
                4
            } else {
                2
            };
            (name, body, weight)
        })
        .collect();
    entries.sort_by_key(|(_, body, weight)| body.len() * 8 / weight);
    let mut weights = entries.iter().map(|(_, _, w)| w).sum::<usize>();
    let mut left = LIMIT;
    let terms: HashSet<_> = format!("{} {}", e.title, e.focus)
        .split(|c: char| !c.is_alphanumeric())
        .filter(|word| word.len() >= 4)
        .map(str::to_lowercase)
        .collect();
    for (name, body, weight) in entries {
        let share = left * weight / weights;
        if body.len() > share {
            *body = excerpt(body, share, &terms);
            e.report
                .coverage
                .insert(name.clone(), JiraSourceState::Partial);
        }
        left -= body.len();
        weights -= weight;
    }
    for (name, original) in &e.report.duplicates {
        if e.report.coverage.get(original) == Some(&JiraSourceState::Partial) {
            e.report
                .coverage
                .insert(name.clone(), JiraSourceState::Partial);
        }
    }
    e.report.details.push(format!(
        "Evidence included · {} of {LIMIT} bytes",
        LIMIT - left
    ));
}

fn excerpt(body: &str, limit: usize, terms: &HashSet<String>) -> String {
    const GAP: &str = " […] ";
    let mut chunks = Vec::new();
    let mut heading = None;
    let mut table = None;
    for line in body.lines().filter(|l| !l.trim().is_empty()) {
        if line.starts_with('#') {
            heading = Some(chunks.len());
        }
        if line.contains('|') {
            table.get_or_insert(chunks.len());
        } else {
            table = None;
        }
        let mut rest = line;
        while !rest.is_empty() {
            let end = rest.floor_char_boundary(800.min(limit).min(rest.len()));
            if end == 0 {
                break;
            }
            let end = if end < rest.len() {
                rest[..end]
                    .rfind(['.', ' ', ';'])
                    .filter(|i| *i > end / 2)
                    .map_or(end, |i| i + 1)
            } else {
                end
            };
            let part = &rest[..end];
            let lower = part.to_lowercase();
            let relevant = lower
                .split(|c: char| !c.is_alphanumeric())
                .any(|w| terms.contains(w));
            let rule = [
                "must ",
                "shall ",
                "acceptance",
                "required",
                "expected",
                "moet ",
                "criteria",
                "precondition",
            ]
            .iter()
            .any(|w| lower.contains(w));
            let score = 4 * u8::from(rule)
                + 3 * u8::from(relevant)
                + 2 * u8::from(part.contains('|'))
                + u8::from(chunks.is_empty());
            chunks.push((score, part, heading, table));
            rest = &rest[end..];
        }
    }
    let mut order: Vec<_> = (0..chunks.len()).collect();
    order.sort_by_key(|&i| std::cmp::Reverse(chunks[i].0));
    let mut used = 0;
    let mut chosen = vec![false; chunks.len()];
    for i in order {
        // Keep a selected row with its column labels and section heading when they fit.
        for index in [Some(i), chunks[i].3, chunks[i].2].into_iter().flatten() {
            if chosen[index] {
                continue;
            }
            let len = chunks[index].1.len() + if used == 0 { 0 } else { GAP.len() };
            if used + len <= limit {
                chosen[index] = true;
                used += len;
            } else if index == i {
                break;
            }
        }
    }
    let mut output = String::new();
    let mut prev = None;
    for (i, included) in chosen.into_iter().enumerate() {
        if !included {
            continue;
        }
        if let Some(last) = prev {
            output.push_str(if last + 1 == i { "\n" } else { GAP });
        }
        output.push_str(chunks[i].1.trim());
        prev = Some(i);
    }
    output
}
