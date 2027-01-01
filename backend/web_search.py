"""内置免 Key 联网搜索与网页正文抓取（Bing / DuckDuckGo HTML 结果）。"""
from __future__ import annotations

import html as html_lib
import re
import time
from html.parser import HTMLParser
from typing import Any
from urllib.parse import parse_qs, unquote, urlparse

import httpx

USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
)
SEARCH_TIMEOUT = httpx.Timeout(connect=5.0, read=10.0, write=10.0, pool=5.0)
FETCH_TIMEOUT = httpx.Timeout(connect=5.0, read=15.0, write=10.0, pool=5.0)
DEFAULT_RESULTS = 5
MAX_RESULTS = 8
MAX_FETCH_CHARS = 8000
MAX_PAGE_BYTES = 2_000_000
SEARCH_CACHE_TTL = 300.0
FETCH_CACHE_TTL = 600.0
CACHE_MAX_ENTRIES = 128

# 短时内存缓存：同一轮回答里模型常会重复搜索相近关键词或重复打开同一网页，
# 缓存可避免重复外网请求，也能在 Bing / DuckDuckGo 偶发限流时兜底。
_search_cache: dict[str, tuple[float, list[dict[str, str]]]] = {}
_fetch_cache: dict[str, tuple[float, tuple[str, str]]] = {}


def _cache_get(cache: dict[str, tuple[float, Any]], key: str, ttl: float) -> Any | None:
    found = cache.get(key)
    if found is None:
        return None
    expires_at, value = found
    if expires_at <= time.monotonic():
        cache.pop(key, None)
        return None
    return value


def _cache_set(cache: dict[str, tuple[float, Any]], key: str, value: Any, ttl: float) -> None:
    if len(cache) >= CACHE_MAX_ENTRIES:
        # 简单地淘汰最早写入的若干条，避免缓存无限增长
        for old_key in list(cache)[: CACHE_MAX_ENTRIES // 4]:
            cache.pop(old_key, None)
    cache[key] = (time.monotonic() + ttl, value)

_WS = re.compile(r"\s+")
_TAG = re.compile(r"<[^>]+>")
_BING_BLOCK = re.compile(
    r'<li[^>]+class="[^"]*b_algo[^"]*"[^>]*>(.*?)</li>', re.S | re.I
)
_BING_LINK = re.compile(
    r'<h2[^>]*>.*?<a[^>]+href="([^"]+)"[^>]*>(.*?)</a>', re.S | re.I
)
_DDG_LINK = re.compile(
    r'<a[^>]+class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>(.*?)</a>', re.S | re.I
)
_DDG_SNIPPET = re.compile(
    r'class="[^"]*result__snippet[^"]*"[^>]*>(.*?)</(?:a|div|td)>', re.S | re.I
)


def _clean(text: str) -> str:
    value = html_lib.unescape(text or "")
    value = _TAG.sub(" ", value)
    return _WS.sub(" ", value).strip()


def _decode_ddg_link(href: str) -> str:
    href = html_lib.unescape(href or "")
    if href.startswith("//"):
        href = "https:" + href
    parsed = urlparse(href)
    if "duckduckgo.com" in parsed.netloc and parsed.path.startswith("/l/"):
        target = parse_qs(parsed.query).get("uddg")
        if target:
            return unquote(target[0])
    return href


def _parse_bing(page: str, limit: int) -> list[dict[str, str]]:
    results: list[dict[str, str]] = []
    for block_match in _BING_BLOCK.finditer(page):
        block = block_match.group(1)
        link_match = _BING_LINK.search(block)
        if not link_match:
            continue
        href = html_lib.unescape(link_match.group(1) or "")
        title = _clean(link_match.group(2))
        if not href.startswith("http") or not title:
            continue
        snippet = ""
        for para in re.finditer(r"<p[^>]*>(.*?)</p>", block, re.S | re.I):
            candidate = _clean(para.group(1))
            if len(candidate) > len(snippet):
                snippet = candidate
        results.append({"title": title, "url": href, "snippet": snippet[:300]})
        if len(results) >= limit:
            break
    return results


def _parse_ddg(page: str, limit: int) -> list[dict[str, str]]:
    results: list[dict[str, str]] = []
    for match in _DDG_LINK.finditer(page):
        href = _decode_ddg_link(match.group(1))
        title = _clean(match.group(2))
        if not href.startswith("http") or not title:
            continue
        tail = page[match.end() : match.end() + 4000]
        snippet_match = _DDG_SNIPPET.search(tail)
        snippet = _clean(snippet_match.group(1)) if snippet_match else ""
        results.append({"title": title, "url": href, "snippet": snippet[:300]})
        if len(results) >= limit:
            break
    return results


async def search_web(query: str, limit: int = DEFAULT_RESULTS) -> list[dict[str, str]]:
    """按关键词搜索网页，返回 [{title, url, snippet}]；全部来源失败时抛出 RuntimeError。"""
    text = (query or "").strip()
    if not text:
        raise ValueError("搜索关键词不能为空")
    try:
        count = int(limit)
    except (TypeError, ValueError):
        count = DEFAULT_RESULTS
    limit = max(1, min(MAX_RESULTS, count))
    cache_key = f"{text.lower()}::{limit}"
    cached = _cache_get(_search_cache, cache_key, SEARCH_CACHE_TTL)
    if cached is not None:
        return [dict(item) for item in cached]
    headers = {
        "User-Agent": USER_AGENT,
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
        "Accept": "text/html,application/xhtml+xml",
    }
    errors: list[str] = []
    async with httpx.AsyncClient(timeout=SEARCH_TIMEOUT, follow_redirects=True, headers=headers) as client:
        # 先尝试 Bing（国内网络可达性通常更好），失败或没有结果时再退回 DuckDuckGo
        try:
            response = await client.get("https://www.bing.com/search", params={"q": text})
            if response.status_code < 400:
                found = _dedupe_results(_parse_bing(response.text, limit))
                if found:
                    _cache_set(_search_cache, cache_key, found, SEARCH_CACHE_TTL)
                    return [dict(item) for item in found]
            errors.append(f"bing:{response.status_code}")
        except httpx.HTTPError as error:
            errors.append(f"bing:{type(error).__name__}")
        try:
            response = await client.get("https://html.duckduckgo.com/html/", params={"q": text})
            if response.status_code < 400:
                found = _dedupe_results(_parse_ddg(response.text, limit))
                if found:
                    _cache_set(_search_cache, cache_key, found, SEARCH_CACHE_TTL)
                    return [dict(item) for item in found]
            errors.append(f"ddg:{response.status_code}")
        except httpx.HTTPError as error:
            errors.append(f"ddg:{type(error).__name__}")
    raise RuntimeError("搜索服务无结果或暂不可用（" + "，".join(errors)[:200] + "）")


def _dedupe_results(results: list[dict[str, str]]) -> list[dict[str, str]]:
    """按链接去重，避免搜索引擎返回重复条目占用模型上下文。"""
    seen: set[str] = set()
    unique: list[dict[str, str]] = []
    for item in results:
        url = (item.get("url") or "").strip()
        if not url or url in seen:
            continue
        seen.add(url)
        unique.append(item)
    return unique


class _TextExtractor(HTMLParser):
    """提取 HTML 正文文本：跳过脚本/样式，保留块级换行。"""

    SKIP_TAGS = {"script", "style", "noscript", "svg", "template", "iframe", "head", "canvas"}
    BLOCK_TAGS = {
        "p",
        "div",
        "li",
        "ul",
        "ol",
        "tr",
        "table",
        "br",
        "hr",
        "article",
        "section",
        "header",
        "footer",
        "h1",
        "h2",
        "h3",
        "h4",
        "h5",
        "blockquote",
        "pre",
    }

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []
        self.title_parts: list[str] = []
        self._skip_depth = 0
        self._in_title = False

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag == "title":
            self._in_title = True
        if tag in self.SKIP_TAGS:
            self._skip_depth += 1
        elif tag in self.BLOCK_TAGS:
            self.parts.append("\n")

    def handle_endtag(self, tag: str) -> None:
        if tag == "title":
            self._in_title = False
        if tag in self.SKIP_TAGS and self._skip_depth > 0:
            self._skip_depth -= 1
        elif tag in self.BLOCK_TAGS:
            self.parts.append("\n")

    def handle_data(self, data: str) -> None:
        if self._in_title:
            self.title_parts.append(data)
        if self._skip_depth == 0:
            text = data.strip()
            if text:
                self.parts.append(text + " ")

    def title(self) -> str:
        return _WS.sub(" ", "".join(self.title_parts)).strip()

    def body(self) -> str:
        lines = [_WS.sub(" ", line).strip() for line in "".join(self.parts).splitlines()]
        merged: list[str] = []
        for line in lines:
            if line:
                merged.append(line)
            elif merged and merged[-1] != "":
                merged.append("")
        return "\n".join(merged).strip()


async def fetch_page(url: str, max_chars: int = 4000) -> tuple[str, str]:
    """打开网页并提取标题与正文文本；仅允许 http/https。"""
    target = (url or "").strip()
    parsed = urlparse(target)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise ValueError("仅支持 http 或 https 的网页地址")
    limit = max(500, min(MAX_FETCH_CHARS, int(max_chars or 4000)))
    cache_key = f"{target}::{limit}"
    cached = _cache_get(_fetch_cache, cache_key, FETCH_CACHE_TTL)
    if cached is not None:
        return cached
    headers = {
        "User-Agent": USER_AGENT,
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
        "Accept": "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8",
    }
    async with httpx.AsyncClient(timeout=FETCH_TIMEOUT, follow_redirects=True, headers=headers) as client:
        try:
            response = await client.get(target)
        except httpx.HTTPError as error:
            raise RuntimeError(f"无法连接网页：{error}") from error
    if response.status_code >= 400:
        raise RuntimeError(f"网页返回 HTTP {response.status_code}")
    raw = response.content[:MAX_PAGE_BYTES]
    charset = response.charset_encoding or "utf-8"
    try:
        text = raw.decode(charset, "replace")
    except LookupError:
        text = raw.decode("utf-8", "replace")
    content_type = response.headers.get("content-type", "")
    is_html = "html" in content_type.lower() or "<html" in text[:800].lower() or "<!doctype" in text[:200].lower()
    if is_html:
        extractor = _TextExtractor()
        extractor.feed(text)
        title = extractor.title()
        body = extractor.body()
    else:
        title = ""
        body = text.strip()
    result = (title, body[:limit])
    _cache_set(_fetch_cache, cache_key, result, FETCH_CACHE_TTL)
    return result
