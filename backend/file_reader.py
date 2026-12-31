"""本地文件读取工具底层实现：文本、PDF、DOCX 与图片。"""
from __future__ import annotations

import base64
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

MAX_EXTRACT_CHARS = 200_000
IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".tif", ".tiff"}
TEXT_EXTS = {
    ".txt",
    ".md",
    ".markdown",
    ".json",
    ".csv",
    ".tsv",
    ".log",
    ".yaml",
    ".yml",
    ".xml",
    ".html",
    ".htm",
    ".css",
    ".js",
    ".ts",
    ".tsx",
    ".jsx",
    ".py",
    ".java",
    ".go",
    ".c",
    ".cpp",
    ".h",
    ".sql",
    ".ini",
    ".toml",
    ".conf",
    ".sh",
    ".bat",
}
_W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"


class FileReadError(ValueError):
    pass


def classify_file(name: str, mime: str = "") -> str:
    """返回 text / pdf / docx / image；不支持时抛 FileReadError。"""
    suffix = Path(name).suffix.lower()
    mime_lower = (mime or "").lower()
    if mime_lower.startswith("image/") or suffix in IMAGE_EXTS:
        return "image"
    if suffix == ".pdf" or mime_lower == "application/pdf":
        return "pdf"
    if suffix == ".docx" or "wordprocessingml" in mime_lower:
        return "docx"
    if suffix in TEXT_EXTS or mime_lower.startswith("text/") or mime_lower in {
        "application/json",
        "application/xml",
        "application/javascript",
        "application/x-yaml",
    }:
        return "text"
    raise FileReadError("不支持读取该文件类型（当前仅支持 txt、pdf、docx 与图片）")


def decode_text_bytes(data: bytes) -> str:
    if data.startswith(b"\xff\xfe") or data.startswith(b"\xfe\xff"):
        try:
            return data.decode("utf-16")
        except UnicodeDecodeError:
            pass
    for encoding in ("utf-8-sig", "gb18030"):
        try:
            return data.decode(encoding)
        except (UnicodeDecodeError, LookupError):
            continue
    return data.decode("utf-8", "replace")


def extract_docx_text(path: Path) -> str:
    try:
        with zipfile.ZipFile(path) as archive:
            xml_bytes = archive.read("word/document.xml")
    except (zipfile.BadZipFile, KeyError, OSError) as error:
        raise FileReadError(f"无法读取 docx 文件：{error}") from error
    try:
        root = ET.fromstring(xml_bytes)
    except ET.ParseError as error:
        raise FileReadError(f"docx 文件内容损坏：{error}") from error
    lines: list[str] = []
    total = 0
    for paragraph in root.iter(f"{_W}p"):
        parts: list[str] = []
        for node in paragraph.iter():
            if node.tag == f"{_W}t":
                parts.append(node.text or "")
            elif node.tag == f"{_W}tab":
                parts.append("\t")
            elif node.tag in (f"{_W}br", f"{_W}cr"):
                parts.append("\n")
        line = "".join(parts).strip()
        if line:
            lines.append(line)
            total += len(line) + 1
            if total >= MAX_EXTRACT_CHARS:
                lines.append("…（文件过长，已截断）")
                break
    return "\n".join(lines)


def extract_pdf_text(path: Path) -> str:
    try:
        from pypdf import PdfReader
    except ImportError as error:
        raise FileReadError("缺少 PDF 解析依赖 pypdf，请在后端环境执行 pip install pypdf") from error
    try:
        reader = PdfReader(str(path))
    except Exception as error:  # pypdf 可能抛出多种解析异常
        raise FileReadError(f"无法读取 pdf 文件：{error}") from error
    pages: list[str] = []
    total = 0
    try:
        page_count = len(reader.pages)
    except Exception as error:
        raise FileReadError(f"无法读取 pdf 页数：{error}") from error
    for index in range(page_count):
        try:
            page = reader.pages[index]
            text = page.extract_text() or ""
        except Exception:
            text = ""
        text = text.strip()
        if not text:
            continue
        chunk = f"[第 {index + 1} 页]\n{text}"
        pages.append(chunk)
        total += len(chunk)
        if total >= MAX_EXTRACT_CHARS:
            pages.append("…（文件过长，已截断）")
            break
    return "\n\n".join(pages)


def extract_text(path: Path, name: str, mime: str = "") -> tuple[str, str]:
    """返回 (kind, text)。图片的 text 为空字符串；不支持的类型抛 FileReadError。"""
    kind = classify_file(name, mime)
    if kind == "image":
        if not path.exists():
            raise FileReadError("图片文件不存在或尚未上传完成")
        return kind, ""
    try:
        if kind == "pdf":
            text = extract_pdf_text(path)
        elif kind == "docx":
            text = extract_docx_text(path)
        else:
            data = path.read_bytes()
            text = decode_text_bytes(data)
            if len(text) > MAX_EXTRACT_CHARS:
                text = text[:MAX_EXTRACT_CHARS] + "\n…（文件过长，已截断）"
        return kind, text
    except FileReadError:
        raise
    except OSError as error:
        raise FileReadError(f"读取文件失败：{error}") from error


def image_to_base64(path: Path) -> str:
    try:
        return base64.b64encode(path.read_bytes()).decode("ascii")
    except OSError as error:
        raise FileReadError(f"读取图片失败：{error}") from error
