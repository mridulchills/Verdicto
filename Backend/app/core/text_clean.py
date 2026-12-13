"""
Display-time cleaning of stored case-segment text.

The corpus segments (facts / issues / reasoning / outcome) come from OCR'd SCR reports and
carry page-header and layout artefacts. The stored corpus is never rewritten; this module
cleans text only where it leaves the API or goes into an LLM prompt.

Conservative by design: it removes only patterns that are layout noise, never prose.
"""
from __future__ import annotations

import re

_COL = r"[A-H]"

# "H 285 286 SUPREME COURT REPORTS [2017] 10 S.C.R. A"  (page numbers / column letters around it)
_SCR_HEADER = re.compile(
    rf"(?:\b{_COL}\s+)?(?:\d{{1,4}}\s+){{0,2}}SUPREME\s+COURT\s+REPORTS\s*\[\d{{4}}\]\s*\d{{0,3}}\s*S\.\s?C\.\s?R\.(?:\s+\d{{1,4}})?(?:\s+{_COL}\b)?",
    re.IGNORECASE,
)
# "[299-H; 300-A-B; 301- D D-EJ" : paragraph-to-column references, bracket often unclosed.
_COL_REF = re.compile(
    rf"\[\s*\d{{1,4}}\s*-\s*{_COL}(?:[\s;,\-–]*(?:\d{{1,4}}|{_COL}{{1,2}}J?))*\s*\]?"
)
# Whole lines that are running heads: "UNION OF INDIA & ORS. v. ASHISH AGARWAL 639", "638".
_PARTY_HEAD = re.compile(
    r"^[ \t]*(?:\d{1,4}[ \t]+)?[A-Z][A-Z0-9 .&,'()/-]{2,}[ \t]+[Vv][Ss]?\.[ \t]+[A-Z][A-Z0-9 .&,'()/-]+?(?:[ \t]+\d{1,4})?[ \t]*$",
    re.MULTILINE,
)
_PAGE_NO_LINE = re.compile(r"^[ \t]*\d{1,4}[ \t]*$", re.MULTILINE)
_COL_LINE = re.compile(rf"^[ \t]*{_COL}[ \t]*$", re.MULTILINE)
# Column letter ending a line after a lowercase word ("not been able to D\ndischarge").
_COL_EOL = re.compile(rf"(?<=[a-z,;])[ \t]+([B-H])[ \t]*$", re.MULTILINE)
# Column letter starting a line before a lowercase word ("F doubt the same").
_COL_BOL = re.compile(rf"^[ \t]*([B-H])[ \t]+(?=[a-z])", re.MULTILINE)
# Column letter at the very start of the text, before a capitalised word ("D On appeal, held").
_COL_START = re.compile(r"\A\s*[B-H]\s+(?=[A-Z][a-z])")
# A word that makes a trailing letter real ("Schedule B", "Part D", "Form C").
_LABEL_WORDS = {
    "schedule", "part", "form", "appendix", "annexure", "annex", "exhibit", "clause", "category",
    "group", "class", "table", "plan", "point", "block", "item", "zone", "grade", "rule", "article",
    "list", "section", "sub-clause", "type", "chapter", "head", "series", "ward", "plot", "serial",
}
_OCR_FIXES = [
    (re.compile(r"\b(Sections?|Ss?\.|Arts?\.|Articles?|Order|Rules?|paras?\.?|para)\s+(?:ll|l1|1l)\b"), r"\1 11"),
    (re.compile(r"\boff raud\b"), "of fraud"),
]
_WS = re.compile(r"\s+")
_SPACE_BEFORE_PUNCT = re.compile(r"\s+([.,;:?!])")
_SENT_END = re.compile(r"[.?!][\"'”’)\]]?(?=\s|$)")
# A period after these is an abbreviation, not a sentence end.
_ABBREV = {"s", "ss", "u/s", "u/ss", "o", "no", "nos", "art", "arts", "sec", "v", "vs", "dr", "mr", "mrs", "ms",
           "ors", "anr", "para", "paras", "cl", "r/w", "ch", "i.e", "e.g", "viz", "etc", "co", "ltd",
           "pvt", "st", "sr", "jr", "j", "cj", "hon", "re", "ex", "inter", "alia", "approx"}


def _is_sentence_end(head: str, m: re.Match) -> bool:
    if head[m.start()] != ".":
        return True
    w = re.search(r"([A-Za-z][A-Za-z/.]*)$", head[: m.start()])
    return not (w and w.group(1).lower().rstrip(".") in _ABBREV)


def _prev_word(s: str, pos: int) -> str:
    m = re.search(r"([A-Za-z][A-Za-z-]*)\s*$", s[:pos])
    return m.group(1).lower() if m else ""


def _strip_eol_letters(text: str) -> str:
    def repl(m: re.Match) -> str:
        return m.group(0) if _prev_word(text, m.start()) in _LABEL_WORDS else ""
    return _COL_EOL.sub(repl, text)


def clean_segment(text: str | None, max_chars: int | None = None) -> str:
    """Return display-safe text: artefacts removed, whitespace collapsed, optional sentence cut.

    With ``max_chars`` the result is cut at the last sentence end within the limit (when that
    keeps at least 40% of it), else at the last whole word, and ends with an ellipsis.
    """
    if not text:
        return ""
    s = str(text)
    if max_chars:
        # Header artefacts can eat a few chars; clean a generous prefix, not a whole judgment.
        n = max_chars * 3 + 200
        eol = s.find("\n", n)
        s = s[: eol if eol != -1 else len(s)] if len(s) > n else s
    s = _SCR_HEADER.sub(" ", s)
    s = _COL_REF.sub(" ", s)
    s = _PARTY_HEAD.sub(" ", s)
    s = _PAGE_NO_LINE.sub(" ", s)
    s = _COL_LINE.sub(" ", s)
    s = _strip_eol_letters(s)
    s = _COL_BOL.sub("", s)
    s = _COL_START.sub("", s)
    for pat, rep in _OCR_FIXES:
        s = pat.sub(rep, s)
    s = _WS.sub(" ", s).strip()
    s = _SPACE_BEFORE_PUNCT.sub(r"\1", s)
    if max_chars and len(s) > max_chars:
        head = s[:max_chars]
        ends = [m.end() for m in _SENT_END.finditer(head) if _is_sentence_end(head, m)]
        if ends and ends[-1] >= max_chars * 0.4:
            return head[: ends[-1]].rstrip() + "…"
        cut = head.rsplit(" ", 1)[0] if " " in head else head
        return cut.rstrip(" ,;:–-") + "…"
    return s
