//! Tier-3 zero-import WASM plugin starter kit for MSync (`msync_plugin_abi = 1`).
//!
//! Demonstrates every modern site pattern that cannot be handled by Tier-2 HTML alone:
//! 1. Popular, Latest, and Search with Sort / Status / Genre filters.
//! 2. Balanced JSON extraction from SSR HTML `<script>` blocks (Astro / Next.js / custom SSR).
//! 3. Dynamic slug handling & locked/premium chapter markers (`[Locked]` / `hideLocked`).
//! 4. Built-in `#msync-tile=grid:...` and `#msync-tile=vstrips:...` fragment helpers for
//!    Mihon Sync's generic `PortableTileDescrambler`.
//!
//! Strictly BYOR: ships with `reader.example.org` / `cdn.example.org` template placeholders only.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

const BASE_URL: &str = "https://reader.example.org";
const CDN_URL: &str = "https://cdn.example.org";

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginAction {
    pub action: String,
    #[serde(default)]
    pub query: String,
    #[serde(default = "default_page")]
    pub page: u32,
    #[serde(default)]
    pub sort: Option<String>,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub genre: Option<String>,
    #[serde(default)]
    pub hide_locked: bool,
    #[serde(default)]
    pub manga_id: String,
    #[serde(default)]
    pub chapter_id: String,
}

fn default_page() -> u32 {
    1
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WasmParseInput {
    pub action: PluginAction,
    #[serde(default)]
    pub request_url: String,
    #[serde(default)]
    pub status: u16,
    #[serde(default)]
    pub body: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpRequestSpec {
    pub method: String,
    pub url: String,
    pub headers: BTreeMap<String, String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub body: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchItem {
    pub id: String,
    pub url: String,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub author: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thumbnail_url: Option<String>,
    #[serde(default)]
    pub canonical_tags: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchPage {
    pub has_next_page: bool,
    pub items: Vec<SearchItem>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChapterItem {
    pub id: String,
    pub url: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chapter_number: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scanlator: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageList {
    pub chapter_id: String,
    pub page_urls: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum PluginParsedOutput {
    Search { page: SearchPage },
    Chapters { chapters: Vec<ChapterItem> },
    Pages { pages: PageList },
}

/// Attaches a generic grid-descrambling fragment consumed by Mihon Sync's `PortableTileDescrambler`.
/// Example: `https://cdn.example.org/p1.webp#msync-tile=grid:2x2:3,1,0,2`
pub fn attach_grid_tile_fragment(image_url: &str, cols: u32, rows: u32, order: &[u32]) -> String {
    let base = image_url.split('#').next().unwrap_or(image_url);
    let order_csv = order
        .iter()
        .map(u32::to_string)
        .collect::<Vec<_>>()
        .join(",");
    format!("{base}#msync-tile=grid:{cols}x{rows}:{order_csv}")
}

/// Attaches a generic vertical-strip descrambling fragment for `PortableTileDescrambler`.
/// Example: `https://cdn.example.org/p2.webp#msync-tile=vstrips:200:1,0`
pub fn attach_vstrips_tile_fragment(image_url: &str, strip_height: u32, order: &[u32]) -> String {
    let base = image_url.split('#').next().unwrap_or(image_url);
    let order_csv = order
        .iter()
        .map(u32::to_string)
        .collect::<Vec<_>>()
        .join(",");
    format!("{base}#msync-tile=vstrips:{strip_height}:{order_csv}")
}

/// Extracts the first balanced JSON object following `marker` inside an SSR HTML document
/// (e.g. `<script id="__SSR_DATA__" type="application/json">{...}</script>`).
pub fn extract_ssr_json<'a>(html: &'a str, marker: &str) -> Option<&'a str> {
    let idx = html.find(marker)?;
    let rest = &html[idx + marker.len()..];
    let brace_rel = rest.find('{')?;
    let bytes = rest.as_bytes();
    let mut depth = 0usize;
    let mut in_string = false;
    let mut escaped = false;
    for i in brace_rel..bytes.len() {
        let b = bytes[i];
        if in_string {
            if escaped {
                escaped = false;
            } else if b == b'\\' {
                escaped = true;
            } else if b == b'"' {
                in_string = false;
            }
            continue;
        }
        match b {
            b'"' => in_string = true,
            b'{' => depth += 1,
            b'}' => {
                if depth == 0 {
                    return None;
                }
                depth -= 1;
                if depth == 0 {
                    return Some(&rest[brace_rel..=i]);
                }
            }
            _ => {}
        }
    }
    None
}

fn percent_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for b in input.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

pub fn build_request(action: &PluginAction) -> HttpRequestSpec {
    let mut headers = BTreeMap::new();
    headers.insert("Accept".into(), "text/html,application/json".into());
    headers.insert("Referer".into(), format!("{BASE_URL}/"));

    let url = match action.action.as_str() {
        "search" => {
            let page = action.page.max(1);
            let sort = action.sort.as_deref().unwrap_or("popular");
            let mut url = format!(
                "{BASE_URL}/series?page={page}&order={}&name={}",
                percent_encode(sort),
                percent_encode(&action.query)
            );
            if let Some(st) = action.status.as_deref().filter(|s| !s.is_empty()) {
                url.push_str(&format!("&status={}", percent_encode(st)));
            }
            if let Some(g) = action.genre.as_deref().filter(|s| !s.is_empty()) {
                url.push_str(&format!("&genre={}", percent_encode(g)));
            }
            url
        }
        "chapters" => {
            if action.manga_id.starts_with("https://") {
                action.manga_id.clone()
            } else {
                format!("{BASE_URL}/series/{}", action.manga_id.trim_start_matches('/'))
            }
        }
        "pages" => {
            if action.chapter_id.starts_with("https://") {
                action.chapter_id.clone()
            } else {
                format!("{BASE_URL}/read/{}", action.chapter_id.trim_start_matches('/'))
            }
        }
        _ => format!("{BASE_URL}/series"),
    };

    HttpRequestSpec {
        method: "GET".into(),
        url,
        headers,
        body: None,
    }
}

pub fn parse_response(input: &WasmParseInput) -> PluginParsedOutput {
    let raw_json = extract_ssr_json(&input.body, "__SSR_DATA__")
        .or_else(|| {
            let trimmed = input.body.trim();
            if trimmed.starts_with('{') {
                Some(trimmed)
            } else {
                None
            }
        })
        .unwrap_or("{}");
    let val: serde_json::Value = serde_json::from_str(raw_json).unwrap_or_default();

    match input.action.action.as_str() {
        "search" => {
            let has_next_page = val
                .get("hasNextPage")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let items = val
                .get("series")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|row| {
                            let slug = row.get("slug")?.as_str()?.trim();
                            let title = row.get("title")?.as_str()?.trim();
                            if slug.is_empty() || title.is_empty() {
                                return None;
                            }
                            let thumb = row
                                .get("cover")
                                .and_then(|v| v.as_str())
                                .map(|s| {
                                    if s.starts_with("https://") {
                                        s.to_string()
                                    } else {
                                        format!("{CDN_URL}/{}", s.trim_start_matches('/'))
                                    }
                                });
                            let tags = row
                                .get("genres")
                                .and_then(|v| v.as_array())
                                .map(|g| {
                                    g.iter()
                                        .filter_map(|t| t.as_str().map(str::to_string))
                                        .collect()
                                })
                                .unwrap_or_default();
                            Some(SearchItem {
                                id: slug.to_string(),
                                url: format!("{BASE_URL}/series/{slug}"),
                                title: title.to_string(),
                                author: row
                                    .get("author")
                                    .and_then(|v| v.as_str())
                                    .map(str::to_string),
                                thumbnail_url: thumb,
                                canonical_tags: tags,
                            })
                        })
                        .collect()
                })
                .unwrap_or_default();
            PluginParsedOutput::Search {
                page: SearchPage {
                    has_next_page,
                    items,
                },
            }
        }
        "chapters" => {
            let chapters = val
                .get("chapters")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|row| {
                            let slug = row.get("slug")?.as_str()?.trim();
                            let num = row.get("number").and_then(|v| v.as_f64());
                            let is_locked = row
                                .get("locked")
                                .and_then(|v| v.as_bool())
                                .unwrap_or(false);
                            if is_locked && input.action.hide_locked {
                                return None;
                            }
                            let base_name = row
                                .get("title")
                                .and_then(|v| v.as_str())
                                .filter(|s| !s.trim().is_empty())
                                .map(str::to_string)
                                .unwrap_or_else(|| match num {
                                    Some(n) => format!("Chapter {n}"),
                                    None => slug.to_string(),
                                });
                            let name = if is_locked {
                                format!("{base_name} [Locked]")
                            } else {
                                base_name
                            };
                            Some(ChapterItem {
                                id: slug.to_string(),
                                url: format!("{BASE_URL}/read/{slug}"),
                                name,
                                chapter_number: num,
                                scanlator: row
                                    .get("group")
                                    .and_then(|v| v.as_str())
                                    .map(str::to_string),
                            })
                        })
                        .collect()
                })
                .unwrap_or_default();
            PluginParsedOutput::Chapters { chapters }
        }
        _ => {
            let page_urls = val
                .get("pages")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|p| {
                            let raw_url = p
                                .as_str()
                                .or_else(|| p.get("url").and_then(|u| u.as_str()))?;
                            let full = if raw_url.starts_with("https://") {
                                raw_url.to_string()
                            } else {
                                format!("{CDN_URL}/{}", raw_url.trim_start_matches('/'))
                            };
                            if let Some(tile) = p.get("tile").and_then(|t| t.as_object()) {
                                let order: Vec<u32> = tile
                                    .get("order")
                                    .and_then(|o| o.as_array())
                                    .map(|o| {
                                        o.iter()
                                            .filter_map(|n| n.as_u64().map(|v| v as u32))
                                            .collect()
                                    })
                                    .unwrap_or_default();
                                if let (Some(cols), Some(rows)) = (
                                    tile.get("cols").and_then(|v| v.as_u64()),
                                    tile.get("rows").and_then(|v| v.as_u64()),
                                ) {
                                    if !order.is_empty() {
                                        return Some(attach_grid_tile_fragment(
                                            &full,
                                            cols as u32,
                                            rows as u32,
                                            &order,
                                        ));
                                    }
                                }
                                if let Some(strip_h) =
                                    tile.get("stripHeight").and_then(|v| v.as_u64())
                                {
                                    if !order.is_empty() {
                                        return Some(attach_vstrips_tile_fragment(
                                            &full,
                                            strip_h as u32,
                                            &order,
                                        ));
                                    }
                                }
                            }
                            Some(full)
                        })
                        .collect()
                })
                .unwrap_or_default();
            PluginParsedOutput::Pages {
                pages: PageList {
                    chapter_id: input.action.chapter_id.clone(),
                    page_urls,
                },
            }
        }
    }
}

// ---------- MSync WASM Guest ABI (msync_plugin_abi = 1) ----------

#[no_mangle]
pub extern "C" fn msync_alloc(len: i32) -> i32 {
    if len <= 0 {
        return 0;
    }
    let mut buf: Vec<u8> = Vec::with_capacity(len as usize);
    let ptr = buf.as_mut_ptr();
    std::mem::forget(buf);
    ptr as i32
}

#[no_mangle]
pub extern "C" fn msync_dealloc(ptr: i32, len: i32) {
    if ptr == 0 || len <= 0 {
        return;
    }
    unsafe {
        let _ = Vec::from_raw_parts(ptr as *mut u8, 0, len as usize);
    }
}

fn pack_output(bytes: Vec<u8>) -> i64 {
    let len = bytes.len() as u32;
    let boxed = bytes.into_boxed_slice();
    let ptr = Box::into_raw(boxed) as *mut u8 as u32;
    ((ptr as u64) << 32 | (len as u64)) as i64
}

#[no_mangle]
pub extern "C" fn msync_build_request(ptr: i32, len: i32) -> i64 {
    if ptr == 0 || len <= 0 {
        return 0;
    }
    let slice = unsafe { std::slice::from_raw_parts(ptr as *const u8, len as usize) };
    let action: PluginAction = match serde_json::from_slice(slice) {
        Ok(a) => a,
        Err(_) => return 0,
    };
    let spec = build_request(&action);
    match serde_json::to_vec(&spec) {
        Ok(bytes) => pack_output(bytes),
        Err(_) => 0,
    }
}

#[no_mangle]
pub extern "C" fn msync_parse_response(ptr: i32, len: i32) -> i64 {
    if ptr == 0 || len <= 0 {
        return 0;
    }
    let slice = unsafe { std::slice::from_raw_parts(ptr as *const u8, len as usize) };
    let input: WasmParseInput = match serde_json::from_slice(slice) {
        Ok(i) => i,
        Err(_) => return 0,
    };
    let out = parse_response(&input);
    match serde_json::to_vec(&out) {
        Ok(bytes) => pack_output(bytes),
        Err(_) => 0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_latest_and_filtered_search_requests() {
        let req = build_request(&PluginAction {
            action: "search".into(),
            query: "solo leveling".into(),
            page: 2,
            sort: Some("latest".into()),
            status: Some("ongoing".into()),
            genre: Some("action".into()),
            hide_locked: false,
            manga_id: String::new(),
            chapter_id: String::new(),
        });
        assert_eq!(req.method, "GET");
        assert_eq!(
            req.url,
            "https://reader.example.org/series?page=2&order=latest&name=solo%20leveling&status=ongoing&genre=action"
        );
    }

    #[test]
    fn extracts_ssr_json_chapters_and_tile_fragments() {
        let html = r#"<html><script id="__SSR_DATA__">{"chapters":[{"slug":"ch-10","number":10,"title":"Ch 10","locked":false},{"slug":"ch-11","number":11,"title":"Ch 11","locked":true}]}</script></html>"#;
        let out = parse_response(&WasmParseInput {
            action: PluginAction {
                action: "chapters".into(),
                query: String::new(),
                page: 1,
                sort: None,
                status: None,
                genre: None,
                hide_locked: false,
                manga_id: "solo".into(),
                chapter_id: String::new(),
            },
            request_url: "https://reader.example.org/series/solo".into(),
            status: 200,
            body: html.into(),
        });
        match out {
            PluginParsedOutput::Chapters { chapters } => {
                assert_eq!(chapters.len(), 2);
                assert_eq!(chapters[1].name, "Ch 11 [Locked]");
            }
            _ => panic!("expected chapters"),
        }

        let pages_json = r#"{"pages":[{"url":"/p1.webp","tile":{"cols":2,"rows":2,"order":[3,1,0,2]}},{"url":"/p2.webp","tile":{"stripHeight":200,"order":[1,0]}}]}"#;
        let pages = parse_response(&WasmParseInput {
            action: PluginAction {
                action: "pages".into(),
                query: String::new(),
                page: 1,
                sort: None,
                status: None,
                genre: None,
                hide_locked: false,
                manga_id: String::new(),
                chapter_id: "ch-10".into(),
            },
            request_url: "https://reader.example.org/read/ch-10".into(),
            status: 200,
            body: pages_json.into(),
        });
        match pages {
            PluginParsedOutput::Pages { pages } => {
                assert_eq!(
                    pages.page_urls,
                    vec![
                        "https://cdn.example.org/p1.webp#msync-tile=grid:2x2:3,1,0,2",
                        "https://cdn.example.org/p2.webp#msync-tile=vstrips:200:1,0",
                    ]
                );
            }
            _ => panic!("expected pages"),
        }
    }
}
