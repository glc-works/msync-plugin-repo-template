/**
 * Generic non-APK MSync plugin template builders for common multi-site manga CMS families:
 * - mangathemesia (WP-Manga / MangaStream with `ts_reader.run` JSON page extraction)
 * - madara (WordPress Madara with `POST /ajax/chapters/` support)
 * - heancms / iken (REST JSON API with `responseFormat: "heancms"`)
 * - mangabox (MangaBox / Manganato HTML layout with Referer header)
 *
 * No third-party site URLs are bundled here (BYOR). Callers supply their own baseUrl/metadata.
 */

const SCHEMA_URL = "../schemas/msync-src.schema.json";

export const SUPPORTED_TEMPLATES = Object.freeze([
  "mangathemesia",
  "madara",
  "heancms",
  "iken",
  "mangabox",
]);

export function extractRootHost(rawUrl) {
  const parsed = new URL(String(rawUrl || "").trim());
  if (parsed.protocol !== "https:") {
    throw new Error(`baseUrl must use https:// (got ${parsed.protocol})`);
  }
  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  const parts = host.split(".");
  // Allow subdomains like cdn.<domain> by pinning apex when standard 2-label domain
  if (parts.length > 2 && parts[0] === "www") {
    return parts.slice(1).join(".");
  }
  return host;
}

export function slugifyPluginId(lang, name) {
  const cleanLang = String(lang || "all")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "") || "all";
  const slug = String(name || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const raw = `${cleanLang}.${slug || "source"}`;
  return raw.slice(0, 64).replace(/[.-]+$/, "");
}

function buildAllowedHosts(baseUrl, extraHosts = []) {
  const host = extractRootHost(baseUrl);
  const fullHost = new URL(baseUrl).hostname.toLowerCase().replace(/\.$/, "");
  const set = new Set([host, fullHost]);
  for (const h of extraHosts || []) {
    const clean = String(h || "").trim().toLowerCase().replace(/\.$/, "");
    if (clean) set.add(clean);
  }
  return [...set];
}

export function buildMangaThemesiaPlugin({
  pluginId,
  name,
  baseUrl,
  lang = "en",
  isNsfw = false,
  version = "1.0.0",
  mangaUrlDirectory = "/manga",
  extraHosts = [],
}) {
  const cleanBase = String(baseUrl).trim().replace(/\/+$/, "");
  const dir = "/" + String(mangaUrlDirectory || "/manga").replace(/^\/+|\/+$/g, "");
  return {
    $schema: SCHEMA_URL,
    kind: "declarative_html",
    manifest: {
      pluginId: pluginId || slugifyPluginId(lang, name),
      name: String(name).trim(),
      lang: String(lang).trim().toLowerCase(),
      version: String(version),
      abiVersion: 1,
      isNsfw: Boolean(isNsfw),
      allowedHosts: buildAllowedHosts(cleanBase, extraHosts),
      maxRequestsPerMinute: 30,
    },
    baseUrl: cleanBase,
    popularUrlTemplate: `${cleanBase}${dir}/?order=popular&page={page}`,
    latestUrlTemplate: `${cleanBase}${dir}/?order=update&page={page}`,
    searchUrlTemplate: `${cleanBase}/?s={query}&paged={page}`,
    headers: {
      Referer: `${cleanBase}/`,
    },
    search: {
      item: ".bs .bsx, .utao .uta, .listupd .bsx",
      title: ".tt, .luf h4, a[title]",
      url: "a[href]",
      cover: "img",
      coverAttr: "data-src",
      nextPage: "a.r, a.next.page-numbers, .hpage a.r",
    },
    chapters: {
      item: "#chapterlist li, .eplister li",
      name: ".chapternum, .eph-num a, a",
      url: "a[href]",
    },
    pages: {
      image: "#readerarea img",
      imageAttr: "data-src",
      scriptJsonExtractor: "ts_reader",
    },
  };
}

export function buildMadaraPlugin({
  pluginId,
  name,
  baseUrl,
  lang = "en",
  isNsfw = false,
  version = "1.0.0",
  mangaSubString = "manga",
  useAjaxChapters = true,
  extraHosts = [],
}) {
  const cleanBase = String(baseUrl).trim().replace(/\/+$/, "");
  const sub = String(mangaSubString || "manga").replace(/^\/+|\/+$/g, "");
  const plugin = {
    $schema: SCHEMA_URL,
    kind: "declarative_html",
    manifest: {
      pluginId: pluginId || slugifyPluginId(lang, name),
      name: String(name).trim(),
      lang: String(lang).trim().toLowerCase(),
      version: String(version),
      abiVersion: 1,
      isNsfw: Boolean(isNsfw),
      allowedHosts: buildAllowedHosts(cleanBase, extraHosts),
      maxRequestsPerMinute: 30,
    },
    baseUrl: cleanBase,
    popularUrlTemplate: `${cleanBase}/${sub}/page/{page}/?m_orderby=views`,
    latestUrlTemplate: `${cleanBase}/${sub}/page/{page}/?m_orderby=latest`,
    searchUrlTemplate: `${cleanBase}/page/{page}/?s={query}&post_type=wp-manga`,
    headers: {
      Referer: `${cleanBase}/`,
    },
    search: {
      item: ".page-item-detail, .c-tabs-item__content",
      title: ".post-title a, .post-title h3 a, .post-title h4 a",
      url: ".post-title a, .post-title h3 a, .post-title h4 a",
      cover: "img",
      coverAttr: "data-src",
      nextPage: "a.nextpostslink, .nav-previous a",
    },
    chapters: {
      item: "li.wp-manga-chapter",
      name: "a",
      url: "a",
    },
    pages: {
      image: ".reading-content img, .page-break img",
      imageAttr: "data-src",
    },
  };
  if (useAjaxChapters) {
    plugin.chaptersMethod = "POST";
    plugin.chaptersSuffix = "ajax/chapters/";
  }
  return plugin;
}

export function buildHeanCmsPlugin({
  pluginId,
  name,
  baseUrl,
  apiUrl,
  lang = "en",
  isNsfw = false,
  version = "1.0.0",
  extraHosts = [],
}) {
  const cleanBase = String(baseUrl).trim().replace(/\/+$/, "");
  const cleanApi = String(apiUrl || `https://api.${extractRootHost(cleanBase)}`)
    .trim()
    .replace(/\/+$/, "");
  const apiHost = extractRootHost(cleanApi);
  return {
    $schema: SCHEMA_URL,
    kind: "declarative_json",
    manifest: {
      pluginId: pluginId || slugifyPluginId(lang, name),
      name: String(name).trim(),
      lang: String(lang).trim().toLowerCase(),
      version: String(version),
      abiVersion: 1,
      isNsfw: Boolean(isNsfw),
      allowedHosts: buildAllowedHosts(cleanBase, [apiHost, ...extraHosts]),
      maxRequestsPerMinute: 30,
    },
    baseUrl: cleanBase,
    responseFormat: "heancms",
    popularUrlTemplate: `${cleanApi}/query?page={page}&perPage=20&orderBy=total_views&series_type=Comic`,
    latestUrlTemplate: `${cleanApi}/query?page={page}&perPage=20&orderBy=latest&series_type=Comic`,
    searchUrlTemplate: `${cleanApi}/query?query_string={query}&page={page}&perPage=20&orderBy=total_views&series_type=Comic`,
    chaptersUrlTemplate: `${cleanApi}/series/{mangaId}`,
    pagesUrlTemplate: `${cleanApi}/chapter/{chapterId}`,
    headers: {
      Referer: `${cleanBase}/`,
      Origin: cleanBase,
    },
  };
}

export function buildMangaBoxPlugin({
  pluginId,
  name,
  baseUrl,
  lang = "en",
  isNsfw = false,
  version = "1.0.0",
  extraHosts = [],
}) {
  const cleanBase = String(baseUrl).trim().replace(/\/+$/, "");
  return {
    $schema: SCHEMA_URL,
    kind: "declarative_html",
    manifest: {
      pluginId: pluginId || slugifyPluginId(lang, name),
      name: String(name).trim(),
      lang: String(lang).trim().toLowerCase(),
      version: String(version),
      abiVersion: 1,
      isNsfw: Boolean(isNsfw),
      allowedHosts: buildAllowedHosts(cleanBase, extraHosts),
      maxRequestsPerMinute: 30,
    },
    baseUrl: cleanBase,
    popularUrlTemplate: `${cleanBase}/genre-all/{page}?type=topview`,
    latestUrlTemplate: `${cleanBase}/genre-all/{page}?type=latest`,
    searchUrlTemplate: `${cleanBase}/search/story/{query}?page={page}`,
    headers: {
      Referer: `${cleanBase}/`,
    },
    search: {
      item: ".panel-search-story .search-story-item, .list-truyen-item-wrap, .content-genres-item",
      title: "h3 a, .story-name, a.genres-item-name",
      url: "h3 a, a.item-img, a.genres-item-img",
      cover: "img",
      coverAttr: "src",
      nextPage: "a.page-blue.page-last, a.page_select + a",
    },
    chapters: {
      item: ".row-content-chapter li, .chapter-list .row",
      name: "a",
      url: "a",
    },
    pages: {
      image: ".container-chapter-reader img, #vungdoc img",
      imageAttr: "src",
    },
  };
}

export function buildPluginFromTemplate(templateName, options) {
  const key = String(templateName || "").trim().toLowerCase();
  switch (key) {
    case "mangathemesia":
      return buildMangaThemesiaPlugin(options);
    case "madara":
      return buildMadaraPlugin(options);
    case "heancms":
    case "iken":
      return buildHeanCmsPlugin(options);
    case "mangabox":
      return buildMangaBoxPlugin(options);
    default:
      throw new Error(
        `Unsupported template '${templateName}'. Supported: ${SUPPORTED_TEMPLATES.join(", ")}`,
      );
  }
}
