"""内置免 Key 联网搜索与网页正文抓取（360 搜索 / Bing / DuckDuckGo HTML 结果）。"""
from __future__ import annotations

import html as html_lib
import json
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
SEARCH_TIMEOUT = httpx.Timeout(connect=5.0, read=8.0, write=10.0, pool=5.0)
FETCH_TIMEOUT = httpx.Timeout(connect=5.0, read=15.0, write=10.0, pool=5.0)
DEFAULT_RESULTS = 5
MAX_RESULTS = 8
MAX_FETCH_CHARS = 8000
MAX_PAGE_BYTES = 2_000_000
SEARCH_CACHE_TTL = 300.0
FETCH_CACHE_TTL = 600.0
CACHE_MAX_ENTRIES = 128

# 短时内存缓存：同一轮回答里模型常会重复搜索相近关键词或重复打开同一网页，
# 缓存可避免重复外网请求，也能在搜索引擎偶发限流时兜底。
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
_SO_BLOCK = re.compile(r'<li[^>]+class="[^"]*\bres-list\b[^"]*"[^>]*>', re.I)
_SO_LINK = re.compile(
    r'<h3[^>]*class="[^"]*res-title[^"]*"[^>]*>.*?<a\b([^>]*)>(.*?)</a>', re.S | re.I
)
_SO_SUMMARY = re.compile(
    r'<span[^>]*data-result-summary[^>]*>(.*?)</span>', re.S | re.I
)
_SO_DESC = re.compile(
    r'<p[^>]*class="[^"]*res-desc[^"]*"[^>]*>(.*?)</p>', re.S | re.I
)
_ATTR = re.compile(r'([\w:-]+)\s*=\s*"([^"]*)"', re.S)
_TOKEN_SPLIT = re.compile(r'[^\w\u4e00-\u9fff]+', re.UNICODE)
_CJK = re.compile(r'[\u4e00-\u9fff]')
_META_CHARSET = re.compile(rb'charset\s*=\s*["\']?([a-zA-Z0-9_-]+)', re.I)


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


class _CardExtractor(HTMLParser):
    """提取搜索结果卡片的可见文字与链接。"""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []
        self.hrefs: list[str] = []
        self._skip_depth = 0

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag in ("script", "style"):
            self._skip_depth += 1
        elif tag == "a" and self._skip_depth == 0:
            href = dict(attrs).get("href") or ""
            if href:
                self.hrefs.append(href)
        if tag in ("div", "p", "h1", "h2", "h3", "li", "br", "span"):
            self.parts.append(" ")

    def handle_endtag(self, tag: str) -> None:
        if tag in ("script", "style") and self._skip_depth > 0:
            self._skip_depth -= 1

    def handle_data(self, data: str) -> None:
        if self._skip_depth == 0:
            text = data.strip()
            if text:
                self.parts.append(text)

    def text(self) -> str:
        return _WS.sub(" ", "".join(self.parts)).strip()


def _resolve_toutiao_link(href: str, depth: int = 0) -> str:
    value = html_lib.unescape(href or "").strip()
    if not value:
        return ""
    if value.startswith("//"):
        value = "https:" + value
    if value.startswith("/"):
        value = "https://so.toutiao.com" + value
    parsed = urlparse(value)
    target = ""
    if "toutiao.com" in parsed.netloc and parsed.path.startswith("/search/jump"):
        query = parse_qs(parsed.query)
        for key in ("url", "h5_url", "target"):
            found = query.get(key)
            if found and found[0].startswith("http"):
                target = unquote(found[0])
                break
    elif "zlink.toutiao.com" in parsed.netloc:
        query = parse_qs(parsed.query)
        found = query.get("h5_url")
        if found and found[0].startswith("http"):
            target = unquote(found[0])
    elif "profile.zjurl.cn" in parsed.netloc:
        return ""
    elif value.startswith("http"):
        return value
    if not target:
        return ""
    if depth < 3 and target != value and (
        "zlink.toutiao.com" in target or "/search/jump" in target
    ):
        nested = _resolve_toutiao_link(target, depth + 1)
        if nested:
            return nested
    return target


def _parse_toutiao(page: str, limit: int) -> list[dict[str, str]]:
    """解析头条搜索结果卡片（so.toutiao.com）。"""
    starts = [match.start() for match in re.finditer(r'<div class="result-content"', page)]
    results: list[dict[str, str]] = []
    for index, start in enumerate(starts):
        end = starts[index + 1] if index + 1 < len(starts) else len(page)
        block = page[start:end]
        if len(block) > 80000:
            block = block[:80000]
        cr_title = ""
        cr_url = ""
        params_match = re.search(r'cr-params="([^"]*)"', block[:1200])
        if params_match:
            try:
                params = json.loads(html_lib.unescape(params_match.group(1)))
            except (ValueError, TypeError):
                params = {}
            if isinstance(params, dict):
                cr_title = str(params.get("title") or "")
                cr_url = str(params.get("url") or "")
        extractor = _CardExtractor()
        try:
            extractor.feed(block)
        except Exception:
            continue
        text = extractor.text()
        title = _clean(cr_title) or text[:80]
        if not title:
            continue
        url = _resolve_toutiao_link(cr_url)
        if not url:
            for href in extractor.hrefs:
                url = _resolve_toutiao_link(href)
                if url:
                    break
        if not url or not url.startswith("http"):
            continue
        resolved = urlparse(url)
        if resolved.netloc.endswith("so.toutiao.com") and resolved.path.startswith("/search"):
            # 相关搜索 / 聚合页不是正文链接，跳过
            continue
        snippet = text
        if snippet.startswith(title):
            snippet = snippet[len(title):].strip()
        results.append({"title": title[:160], "url": url, "snippet": snippet[:300]})
        if len(results) >= limit:
            break
    return results


def _parse_so(page: str, limit: int) -> list[dict[str, str]]:
    """解析 360 搜索结果（so.com）：优先使用 data-mdurl 作为真实链接。"""
    starts = list(_SO_BLOCK.finditer(page))
    results: list[dict[str, str]] = []
    for index, match in enumerate(starts):
        opening = match.group(0)
        if 'data-result-type="ad' in opening.lower() or "ec_ad" in opening.lower():
            continue
        block_end = starts[index + 1].start() if index + 1 < len(starts) else min(len(page), match.end() + 8000)
        block = page[match.end() : block_end]
        link_match = _SO_LINK.search(block)
        if not link_match:
            continue
        attrs = dict((key.lower(), value) for key, value in _ATTR.findall(link_match.group(1)))
        href = html_lib.unescape(attrs.get("data-mdurl") or attrs.get("href") or "")
        if href.startswith("//"):
            href = "https:" + href
        title = _clean(link_match.group(2))
        if not title or not href.startswith("http") or "so.com/link" in href:
            continue
        snippet_match = _SO_SUMMARY.search(block) or _SO_DESC.search(block)
        snippet = _clean(snippet_match.group(1)) if snippet_match else ""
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


def _query_tokens(query: str) -> list[str]:
    """把搜索词拆成用于相关性校验的词元（保留中文词语与英文数字）。"""
    tokens = [part.lower() for part in _TOKEN_SPLIT.split(query or "") if part]
    return list(dict.fromkeys(tokens))[:12]


def _is_relevant(query: str, item: dict[str, str]) -> bool:
    """过滤与查询明显无关的结果（例如只匹配到首字的字典释义）。"""
    tokens = _query_tokens(query)
    if not tokens:
        return True
    haystack = f"{item.get('title', '')} {item.get('snippet', '')}".lower()
    matched = sum(1 for token in tokens if token in haystack)
    if len(tokens) <= 2:
        return matched >= 1
    return matched >= max(2, (len(tokens) + 1) // 2)


def _filter_relevant(query: str, results: list[dict[str, str]]) -> list[dict[str, str]]:
    return [item for item in results if _is_relevant(query, item)]


async def _fetch_provider_results(
    client: httpx.AsyncClient, provider: str, query: str, limit: int
) -> list[dict[str, str]]:
    if provider == "toutiao":
        response = await client.get("https://so.toutiao.com/search", params={"keyword": query})
        if response.status_code >= 400:
            raise RuntimeError(f"HTTP {response.status_code}")
        return _parse_toutiao(response.text, max(limit * 2, 10))
    if provider == "360":
        response = await client.get("https://www.so.com/s", params={"q": query})
        if response.status_code >= 400:
            raise RuntimeError(f"HTTP {response.status_code}")
        return _parse_so(response.text, max(limit * 2, 10))
    if provider == "bing":
        response = await client.get(
            "https://www.bing.com/search",
            params={"q": query, "setmkt": "zh-CN", "setlang": "zh-Hans"},
        )
        if response.status_code >= 400:
            raise RuntimeError(f"HTTP {response.status_code}")
        return _parse_bing(response.text, max(limit * 2, 10))
    if provider == "ddg":
        response = await client.get(
            "https://html.duckduckgo.com/html/", params={"q": query, "kl": "cn-zh"}
        )
        if response.status_code >= 400:
            raise RuntimeError(f"HTTP {response.status_code}")
        return _parse_ddg(response.text, max(limit * 2, 10))
    raise ValueError(f"未知搜索来源：{provider}")


async def search_web(query: str, limit: int = DEFAULT_RESULTS) -> list[dict[str, str]]:
    """按关键词搜索网页，返回 [{title, url, snippet}]；全部来源失败时抛出 RuntimeError。

    优先使用头条搜索，并依次回退到 360 搜索、Bing 与 DuckDuckGo；
    当一个来源失败、结果为空或与查询明显不相关时自动尝试下一个来源，并合并去重。
    """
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
    # 头条搜索对中文查询稳定且不易触发验证码；360 作为补充，必应与 DuckDuckGo 兜底
    providers = ("toutiao", "360", "bing", "ddg") if _CJK.search(text) else ("toutiao", "bing", "360", "ddg")
    errors: list[str] = []
    collected: list[dict[str, str]] = []
    seen_urls: set[str] = set()
    async with httpx.AsyncClient(timeout=SEARCH_TIMEOUT, follow_redirects=True, headers=headers) as client:
        for provider in providers:
            try:
                raw_results = await _fetch_provider_results(client, provider, text, limit)
            except Exception as error:  # 单个来源失败不影响其他来源
                name = type(error).__name__ if not isinstance(error, RuntimeError) else str(error)
                errors.append(f"{provider}:{name}")
                continue
            if not raw_results:
                errors.append(f"{provider}:empty")
                continue
            relevant = _filter_relevant(text, raw_results)
            if not relevant:
                errors.append(f"{provider}:irrelevant")
                continue
            for item in _dedupe_results(relevant):
                url = item["url"]
                if url in seen_urls:
                    continue
                seen_urls.add(url)
                collected.append(item)
                if len(collected) >= limit:
                    break
            if len(collected) >= limit:
                break
    if collected:
        results = collected[:limit]
        _cache_set(_search_cache, cache_key, results, SEARCH_CACHE_TTL)
        return [dict(item) for item in results]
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
    charset = response.charset_encoding
    if not charset:
        meta_match = _META_CHARSET.search(raw[:4096])
        if meta_match:
            charset = meta_match.group(1).decode("ascii", "ignore")
    if not charset:
        try:
            raw.decode("utf-8")
            charset = "utf-8"
        except UnicodeDecodeError:
            charset = "gb18030"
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
