#!/usr/bin/env python3
"""Multi-source AI news & technical radar collector (Python stdlib only).

Fetches recent items within a time window from:
  1. Verified AI official & indie RSS/Atom feeds (references/sources.json)
  2. Hacker News Algolia API (stories with points, comments, HN thread & original URL)
  3. arXiv API (recent preprints matching the topic)
  4. Optional GitHub Search API (only when GITHUB_TOKEN env var is set, avoiding unauthenticated 403)

Usage:
  python fetch_radar.py --topic "Claude Code, Cursor, Codex" --days 7 --out radar.json
  python fetch_radar.py --topic "MCP" --days 14 --format md
"""

from __future__ import annotations

import argparse
import concurrent.futures
import email.utils
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

USER_AGENT = "Mozilla/5.0 (compatible; hybrid-video-pre/1.0)"
DEFAULT_TIMEOUT = 12


def parse_dt(raw: str | None) -> datetime | None:
    if not raw:
        return None
    raw = raw.strip()
    # RFC 2822 (RSS pubDate)
    try:
        dt = email.utils.parsedate_to_datetime(raw)
        if dt is not None:
            return dt.astimezone(timezone.utc) if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    except Exception:
        pass
    # ISO 8601 (Atom / arXiv / HN)
    iso = raw.replace("Z", "+00:00")
    try:
        dt = datetime.fromisoformat(iso)
        return dt.astimezone(timezone.utc) if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    except Exception:
        pass
    # Fallback YYYY-MM-DD
    m = re.search(r"(\d{4}-\d{2}-\d{2})", raw)
    if m:
        try:
            return datetime.strptime(m.group(1), "%Y-%m-%d").replace(tzinfo=timezone.utc)
        except Exception:
            pass
    return None


def clean_html(text: str | None, max_len: int = 280) -> str:
    if not text:
        return ""
    text = re.sub(r"<[^>]+>", " ", text)
    text = re.sub(r"\s+", " ", text).strip()
    if len(text) > max_len:
        return text[: max_len - 1].rstrip() + "…"
    return text


def http_get(url: str, headers: dict[str, str] | None = None, timeout: int = DEFAULT_TIMEOUT) -> bytes:
    hdrs = {"User-Agent": USER_AGENT}
    if headers:
        hdrs.update(headers)
    req = urllib.request.Request(url, headers=hdrs)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read()


def tokenize_keywords(topic: str) -> list[str]:
    if not topic or topic.strip().lower() in ("*", "all", "ai"):
        return []
    parts = re.split(r"[,，;/|]+|\bOR\b", topic, flags=re.IGNORECASE)
    terms: list[str] = []
    for p in parts:
        p = p.strip()
        if p and p.lower() not in [t.lower() for t in terms]:
            terms.append(p)
    return terms


def match_score(text: str, terms: list[str]) -> tuple[int, list[str]]:
    if not terms:
        return 1, []
    hay = text.lower()
    matched: list[str] = []
    score = 0
    for term in terms:
        t = term.lower()
        if t in hay:
            matched.append(term)
            score += 3 if len(t) >= 4 else 2
        else:
            # Partial token match for multi-word phrases
            words = [w for w in re.split(r"\s+", t) if len(w) >= 3]
            if len(words) >= 2 and all(w in hay for w in words):
                matched.append(term)
                score += 2
    return score, matched


def local_name(tag: str) -> str:
    return tag.split("}", 1)[-1].lower() if "}" in tag else tag.lower()


def fetch_rss_feed(
    feed: dict[str, str],
    cutoff: datetime,
    terms: list[str],
    include_unmatched_t1: bool = False,
) -> tuple[list[dict[str, Any]], str | None]:
    name = feed["name"]
    url = feed["url"]
    tier = feed.get("tier", "T2")
    category = feed.get("category", "rss")
    items: list[dict[str, Any]] = []
    try:
        raw = http_get(url)
        cleaned = re.sub(rb"[\x00-\x08\x0b\x0c\x0e-\x1f]", b"", raw)
        cleaned = re.sub(rb"&(?!#\d+;|#x[0-9a-fA-F]+;|[a-zA-Z][a-zA-Z0-9]+;)", b"&amp;", cleaned)
        root = ET.fromstring(cleaned)
    except Exception as exc:
        return [], f"{name} ({url}): {type(exc).__name__}: {exc}"

    entries: list[ET.Element] = []
    root_tag = local_name(root.tag)
    if root_tag == "feed":
        entries = [el for el in root if local_name(el.tag) == "entry"]
    else:
        for el in root.iter():
            if local_name(el.tag) == "item":
                entries.append(el)

    for entry in entries:
        title = ""
        link = ""
        pub_raw = ""
        summary = ""
        for child in entry:
            tag = local_name(child.tag)
            if tag == "title" and not title:
                title = (child.text or "").strip()
            elif tag == "link":
                href = child.attrib.get("href")
                rel = child.attrib.get("rel", "alternate")
                if href and (rel == "alternate" or not link):
                    link = href.strip()
                elif child.text and not link:
                    link = child.text.strip()
            elif tag in ("pubdate", "published", "updated", "date") and not pub_raw:
                pub_raw = (child.text or "").strip()
            elif tag in ("description", "summary", "content") and not summary:
                summary = (child.text or "").strip()

        dt = parse_dt(pub_raw)
        if dt and dt < cutoff:
            continue

        combined = f"{title} {clean_html(summary, 500)}"
        score, matched = match_score(combined, terms)
        if terms and score == 0 and not (include_unmatched_t1 and tier == "T1"):
            continue

        items.append(
            {
                "title": title or "(untitled)",
                "url": link,
                "source": name,
                "tier": tier,
                "category": category,
                "published_at": dt.strftime("%Y-%m-%d") if dt else "unknown",
                "published_ts": int(dt.timestamp()) if dt else 0,
                "score": score,
                "matched_terms": matched,
                "summary": clean_html(summary, 240),
            }
        )
    return items, None


def fetch_hacker_news(
    terms: list[str], cutoff: datetime, max_per_term: int = 12
) -> tuple[list[dict[str, Any]], list[str]]:
    queries = terms[:6] if terms else ["AI"]
    cutoff_ts = int(cutoff.timestamp())
    collected: dict[str, dict[str, Any]] = {}
    errors: list[str] = []
    if len(terms) > 6:
        errors.append(f"HN 仅检索前 6 个关键词，其余已省略：{', '.join(terms[6:])}")

    tasks: list[tuple[str, str, str]] = []
    for q in queries:
        params = urllib.parse.urlencode(
            {
                "query": q,
                "tags": "story",
                "numericFilters": f"created_at_i>{cutoff_ts}",
                "hitsPerPage": max_per_term,
            }
        )
        for endpoint in ("search", "search_by_date"):
            tasks.append((q, endpoint, f"https://hn.algolia.com/api/v1/{endpoint}?{params}"))

    def _fetch_one(task: tuple[str, str, str]) -> tuple[str, str, dict[str, Any] | None, str | None]:
        q, endpoint, url = task
        try:
            data = json.loads(http_get(url).decode("utf-8", errors="replace"))
            return q, endpoint, data, None
        except Exception as exc:
            return q, endpoint, None, f"HN {endpoint} ({q}): {type(exc).__name__}: {exc}"

    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as subpool:
        for q, endpoint, data, err in subpool.map(_fetch_one, tasks):
            if err or not data:
                if err:
                    errors.append(err)
                continue
            for hit in data.get("hits", []):
                oid = str(hit.get("objectID", ""))
                if not oid:
                    continue
                points = int(hit.get("points") or 0)
                comments = int(hit.get("num_comments") or 0)
                if points < 15 and comments < 8:
                    continue
                hn_url = f"https://news.ycombinator.com/item?id={oid}"
                orig_url = hit.get("url") or hn_url
                created = parse_dt(hit.get("created_at"))
                title = (hit.get("title") or "").strip()
                sc, matched = match_score(title, terms)
                eng_bonus = 6 if points >= 300 else 4 if points >= 100 else 2 if points >= 40 else 1
                if oid not in collected or points > collected[oid].get("engagement", {}).get("points", 0):
                    collected[oid] = {
                        "title": title,
                        "url": orig_url,
                        "discussion_url": hn_url,
                        "source": "Hacker News",
                        "tier": "T2",
                        "category": "tech_community",
                        "published_at": created.strftime("%Y-%m-%d") if created else "unknown",
                        "published_ts": int(created.timestamp()) if created else 0,
                        "score": sc + eng_bonus,
                        "matched_terms": matched or [q],
                        "engagement": {"points": points, "comments": comments},
                        "summary": f"HN {points} pts / {comments} comments",
                    }
    return list(collected.values()), errors


def fetch_arxiv(terms: list[str], cutoff: datetime, max_results: int = 6) -> tuple[list[dict[str, Any]], str | None]:
    if not terms:
        query = "cat:cs.AI OR cat:cs.CL OR cat:cs.LG"
    else:
        clauses = [f'all:"{t}"' if " " in t else f"all:{t}" for t in terms[:3]]
        query = "(" + " OR ".join(clauses) + ") AND (cat:cs.AI OR cat:cs.CL OR cat:cs.LG OR cat:cs.SE)"
    params = urllib.parse.urlencode(
        {
            "search_query": query,
            "sortBy": "submittedDate",
            "sortOrder": "descending",
            "max_results": max_results,
        }
    )
    url = f"http://export.arxiv.org/api/query?{params}"
    try:
        raw = http_get(url, timeout=15)
        root = ET.fromstring(raw)
    except Exception as exc:
        return [], f"arXiv: {type(exc).__name__}: {exc}"

    items: list[dict[str, Any]] = []
    for entry in root:
        if local_name(entry.tag) != "entry":
            continue
        title = ""
        link = ""
        pub_raw = ""
        summary = ""
        for child in entry:
            tag = local_name(child.tag)
            if tag == "title":
                title = re.sub(r"\s+", " ", (child.text or "")).strip()
            elif tag == "id" and not link:
                link = (child.text or "").strip()
            elif tag == "published":
                pub_raw = (child.text or "").strip()
            elif tag == "summary":
                summary = (child.text or "").strip()
        dt = parse_dt(pub_raw)
        if dt and dt < cutoff:
            continue
        sc, matched = match_score(f"{title} {summary}", terms)
        if terms and sc == 0:
            continue
        items.append(
            {
                "title": title,
                "url": link,
                "source": "arXiv",
                "tier": "T1",
                "category": "paper",
                "published_at": dt.strftime("%Y-%m-%d") if dt else "unknown",
                "published_ts": int(dt.timestamp()) if dt else 0,
                "score": max(sc - 1, 1),
                "matched_terms": matched,
                "summary": clean_html(summary, 240),
            }
        )
    return items, None


def fetch_github(terms: list[str], cutoff: datetime) -> tuple[list[dict[str, Any]], str | None]:
    token = os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN")
    if not token:
        return [], "GitHub API skipped (no GITHUB_TOKEN env var; use search_web site:github.com instead)"
    q_part = " OR ".join(f'"{t}"' if " " in t else t for t in (terms[:3] or ["ai"]))
    since = cutoff.strftime("%Y-%m-%d")
    params = urllib.parse.urlencode(
        {"q": f"({q_part}) pushed:>={since}", "sort": "stars", "order": "desc", "per_page": 8}
    )
    url = f"https://api.github.com/search/repositories?{params}"
    try:
        raw = http_get(
            url,
            headers={
                "Authorization": f"Bearer {token}",
                "Accept": "application/vnd.github+json",
            },
        )
        data = json.loads(raw.decode("utf-8", errors="replace"))
    except Exception as exc:
        return [], f"GitHub API: {type(exc).__name__}: {exc}"

    items: list[dict[str, Any]] = []
    for repo in data.get("items", []):
        dt = parse_dt(repo.get("pushed_at"))
        items.append(
            {
                "title": f"{repo.get('full_name')} ({repo.get('stargazers_count', 0)}★)",
                "url": repo.get("html_url", ""),
                "source": "GitHub",
                "tier": "T1",
                "category": "open_source",
                "published_at": dt.strftime("%Y-%m-%d") if dt else "unknown",
                "published_ts": int(dt.timestamp()) if dt else 0,
                "score": 3,
                "matched_terms": terms[:3],
                "summary": clean_html(repo.get("description"), 220),
            }
        )
    return items, None


def deduplicate(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    seen_urls: set[str] = set()
    seen_titles: set[str] = set()
    out: list[dict[str, Any]] = []
    for item in items:
        url_key = re.sub(r"[?#].*$", "", (item.get("url") or "").rstrip("/").lower())
        title_key = re.sub(r"[^a-z0-9\u4e00-\u9fff]+", "", (item.get("title") or "").lower())[:64]
        if url_key and url_key in seen_urls:
            continue
        if title_key and title_key in seen_titles:
            continue
        if url_key:
            seen_urls.add(url_key)
        if title_key:
            seen_titles.add(title_key)
        out.append(item)
    return out


def render_markdown(payload: dict[str, Any]) -> str:
    meta = payload["meta"]
    lines = [
        f"# 原始雷达抓取结果：{meta['topic']}",
        f"- 时间窗：近 {meta['days']} 天（自 {meta['cutoff_utc']} 起，抓取于 {meta['fetched_at_utc']}）",
        f"- 命中条目：{meta['total_items']} 条 | 成功源：{meta['sources_ok']} | 降级/跳过源：{len(payload['notices'])}",
        "",
    ]
    for tier_code, tier_label in [
        ("T1", "Tier 1 · 官方博客 / 论文 / 开源仓库"),
        ("T2", "Tier 2 · Hacker News 与一线工程社区"),
        ("T3", "Tier 3 · 科技媒体与观察"),
    ]:
        group = [x for x in payload["items"] if x["tier"] == tier_code]
        if not group:
            continue
        lines.append(f"## {tier_label} ({len(group)})")
        for x in group:
            disc = f" | [HN讨论]({x['discussion_url']})" if x.get("discussion_url") else ""
            lines.append(
                f"- **[{x['published_at']}] [{x['source']}]** [{x['title']}]({x['url']}){disc}"
            )
            if x.get("summary"):
                lines.append(f"  - 摘要：{x['summary']}")
        lines.append("")

    if payload["notices"]:
        lines.append("## 采集状态与待用 Web 检索补齐的盲区")
        for n in payload["notices"]:
            lines.append(f"- {n}")
    return "\n".join(lines)


def main() -> int:
    parser = argparse.ArgumentParser(description="Fetch multi-source AI news radar.")
    parser.add_argument("--topic", required=True, help="Comma/OR-separated topic keywords, or '*' for general AI scan")
    parser.add_argument("--days", type=int, default=7, help="Lookback window in days (default: 7)")
    parser.add_argument("--sources", default="", help="Optional path to custom sources.json")
    parser.add_argument("--limit", type=int, default=40, help="Max total items returned (default: 40)")
    parser.add_argument("--skip-arxiv", action="store_true", help="Skip arXiv query")
    parser.add_argument("--include-all-t1", action="store_true", help="Keep all recent T1 official posts even if keyword didn't match")
    parser.add_argument("--format", choices=("md", "json"), default="md", help="Output format")
    parser.add_argument("--out", default="", help="Optional output file path")
    args = parser.parse_args()

    script_dir = Path(__file__).resolve().parent
    sources_path = Path(args.sources) if args.sources else (script_dir.parent / "references" / "sources.json")
    cfg = json.loads(sources_path.read_text(encoding="utf-8"))
    feeds = cfg.get("feeds", []) + cfg.get("custom_x_or_rsshub_feeds", [])

    now = datetime.now(timezone.utc)
    cutoff = now - timedelta(days=max(args.days, 1))
    terms = tokenize_keywords(args.topic)

    all_items: list[dict[str, Any]] = []
    notices: list[str] = []
    ok_sources = 0

    with concurrent.futures.ThreadPoolExecutor(max_workers=10) as pool:
        rss_futs = {
            pool.submit(fetch_rss_feed, f, cutoff, terms, args.include_all_t1): f["name"]
            for f in feeds
        }
        hn_fut = pool.submit(fetch_hacker_news, terms, cutoff)
        arxiv_fut = None if args.skip_arxiv else pool.submit(fetch_arxiv, terms, cutoff)
        gh_fut = pool.submit(fetch_github, terms, cutoff)

        for fut in concurrent.futures.as_completed(rss_futs):
            items, err = fut.result()
            if err:
                notices.append(err)
            else:
                ok_sources += 1
                all_items.extend(items)

        hn_items, hn_errs = hn_fut.result()
        if hn_items or not hn_errs:
            ok_sources += 1
        all_items.extend(hn_items)
        notices.extend(hn_errs)

        if arxiv_fut is not None:
            ax_items, ax_err = arxiv_fut.result()
            if ax_err:
                notices.append(ax_err)
            else:
                ok_sources += 1
                all_items.extend(ax_items)

        gh_items, gh_err = gh_fut.result()
        if gh_err:
            notices.append(gh_err)
        else:
            ok_sources += 1
            all_items.extend(gh_items)

    # Always remind agent of non-RSS social platforms that require search_web/browser
    notices.append(
        "X (Twitter)、Reddit、GitHub Releases（无 Token 时）及中文社媒需按 references/research-and-raw.md 用 search_web 补齐。"
    )

    deduped = deduplicate(all_items)
    # Stratified quotas so noisy T1 blog posts never crowd out high-signal T2 (HN/community) items
    t1 = [x for x in deduped if x["tier"] == "T1"]
    t2 = [x for x in deduped if x["tier"] == "T2"]
    t3 = [x for x in deduped if x["tier"] == "T3"]
    t1.sort(key=lambda x: (x.get("score", 0), x.get("published_ts", 0)), reverse=True)
    t2.sort(key=lambda x: (x.get("score", 0), x.get("published_ts", 0)), reverse=True)
    t3.sort(key=lambda x: (x.get("score", 0), x.get("published_ts", 0)), reverse=True)

    lim = max(args.limit, 6)
    q_t2 = min(len(t2), max(int(lim * 0.40), 1))
    q_t3 = min(len(t3), max(int(lim * 0.15), 1))
    q_t1 = min(len(t1), lim - q_t2 - q_t3)
    selected = t1[:q_t1] + t2[:q_t2] + t3[:q_t3]
    # Backfill remaining capacity if any pool had fewer items than its quota
    if len(selected) < lim:
        leftovers = t1[q_t1:] + t2[q_t2:] + t3[q_t3:]
        leftovers.sort(key=lambda x: (x.get("score", 0), x.get("published_ts", 0)), reverse=True)
        selected.extend(leftovers[: lim - len(selected)])
    deduped = selected

    payload = {
        "meta": {
            "topic": args.topic,
            "terms": terms,
            "days": args.days,
            "cutoff_utc": cutoff.strftime("%Y-%m-%d"),
            "fetched_at_utc": now.strftime("%Y-%m-%d %H:%M UTC"),
            "sources_ok": ok_sources,
            "total_items": len(deduped),
        },
        "items": deduped,
        "notices": notices,
    }

    output_text = (
        json.dumps(payload, ensure_ascii=False, indent=2)
        if args.format == "json"
        else render_markdown(payload)
    )

    if args.out:
        out_path = Path(args.out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(output_text, encoding="utf-8")
        print(f"Saved {len(deduped)} items to {out_path}")
    else:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        print(output_text)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
