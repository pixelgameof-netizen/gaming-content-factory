#!/usr/bin/env python3
"""Discover Wikimedia Commons gameplay-video candidates; never downloads or approves them."""
from __future__ import annotations

import argparse
import json
import re
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlparse
from typing import Any

import requests

API = "https://commons.wikimedia.org/w/api.php"
USER_AGENT = "GamingContentFactory/0.1 (rights-aware gameplay discovery; contact via repository)"
ALLOWED_LICENSES = {
    "CC0": "https://creativecommons.org/publicdomain/zero/1.0/",
    "CC BY 4.0": "https://creativecommons.org/licenses/by/4.0/",
    "CC BY 3.0": "https://creativecommons.org/licenses/by/3.0/",
}
VIDEO_EXTENSIONS = (".webm", ".ogv", ".ogg", ".mp4", ".mkv", ".mov")
MAX_RESULTS_PER_GAME = 8
MAX_GAMES_PER_RUN = 6
DEFAULT_PROFILES_PATH = Path(__file__).resolve().parents[2] / "config" / "game_profiles.json"


def load_game_profiles(path: Path = DEFAULT_PROFILES_PATH) -> tuple[list[str], dict[str, list[str]]]:
    """Load canonical game names and bounded, de-duplicated search aliases."""
    try:
        config = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return ["Minecraft", "Fortnite", "Roblox", "Grand Theft Auto", "Counter-Strike", "Valorant"], {}
    if config.get("schema_version") != 1:
        raise ValueError("Unsupported game profile schema version")
    defaults = config.get("default_games", [])
    profiles: dict[str, list[str]] = {}
    for item in config.get("profiles", []):
        game = clean(str(item.get("game", "")))
        terms = item.get("search_terms", [])
        if not game or not isinstance(terms, list):
            continue
        cleaned = [clean(str(term)) for term in terms]
        profiles[game.casefold()] = list(dict.fromkeys(term for term in cleaned if term))[:5]
    return [clean(str(game)) for game in defaults if clean(str(game))][:MAX_GAMES_PER_RUN], profiles


def search_terms_for_game(game: str, profiles: dict[str, list[str]]) -> list[str]:
    """Use configured aliases for known titles; preserve custom game names verbatim."""
    terms = profiles.get(clean(game).casefold(), [])
    return terms or [clean(game)]


def clean(value: str) -> str:
    return re.sub(r"\s+", " ", value or "").strip()


def is_relevant_game(game: str, title: str, description: str) -> bool:
    """Reject search spillover where another game only mentions the queried title."""
    game_text = clean(game).casefold()
    title_text = clean(title).casefold()
    description_text = clean(description).casefold()
    if not game_text:
        return False
    if game_text in title_text:
        return True
    direct_phrases = (
        f"gameplay of {game_text}",
        f"gameplay footage of {game_text}",
        f"{game_text} gameplay",
        f"playing {game_text}",
        f"game: {game_text}",
    )
    return any(phrase in description_text for phrase in direct_phrases)

def parse_games(value: str) -> list[str]:
    """Parse a bounded, de-duplicated list of game names."""
    games: list[str] = []
    seen: set[str] = set()
    for part in re.split(r"[,;\n]+", value or ""):
        game = clean(part)
        key = game.casefold()
        if game and key not in seen and len(games) < MAX_GAMES_PER_RUN:
            games.append(game)
            seen.add(key)
    return games


def license_key(value: str) -> str | None:
    value = clean(value)
    if value in ALLOWED_LICENSES:
        return value
    return None


def is_commons_media_url(value: str) -> bool:
    parsed = urlparse(value or "")
    return parsed.scheme == "https" and parsed.hostname == "upload.wikimedia.org"


def is_trusted_license_url(value: str, license_name: str) -> bool:
    parsed = urlparse(value or "")
    host = (parsed.hostname or "").lower()
    expected_path = {
        "CC0": "/publicdomain/zero/1.0/",
        "CC BY 4.0": "/licenses/by/4.0/",
        "CC BY 3.0": "/licenses/by/3.0/",
    }.get(license_name)
    return (
        parsed.scheme == "https"
        and host in {"creativecommons.org", "www.creativecommons.org"}
        and parsed.path.rstrip("/") == (expected_path or "").rstrip("/")
        and not parsed.username
        and not parsed.password
    )


def search_commons(game: str, session: requests.Session, limit: int = MAX_RESULTS_PER_GAME) -> list[dict[str, Any]]:
    """Search narrowly first, then broaden to the exact game name while retaining strict filters."""
    search_queries = (f'"{game}" gameplay video', f'"{game}"')
    candidates: list[dict[str, Any]] = []
    seen_pages: set[str] = set()

    for search_query in search_queries:
        params = {
            "action": "query",
            "format": "json",
            "formatversion": "2",
            "generator": "search",
            "gsrnamespace": "6",
            "gsrsearch": search_query,
            "gsrlimit": str(min(max(limit * 3, 10), 50)),
            "prop": "imageinfo",
            "iiprop": "url|mime|extmetadata",
            "iiurlwidth": "640",
        }
        response = session.get(API, params=params, timeout=(10, 30))
        response.raise_for_status()
        payload = response.json()
        pages = payload.get("query", {}).get("pages", [])

        for page in pages:
            info_list = page.get("imageinfo") or []
            if not info_list:
                continue
            info = info_list[0]
            title = page.get("title", "")
            url = info.get("url", "")
            mime = info.get("mime", "")
            if not is_commons_media_url(url) or not mime.startswith("video/"):
                continue

            meta = info.get("extmetadata") or {}
            license_name = license_key(meta.get("LicenseShortName", {}).get("value", ""))
            if not license_name:
                continue
            license_url = meta.get("LicenseUrl", {}).get("value") or ALLOWED_LICENSES[license_name]
            if not is_trusted_license_url(license_url, license_name):
                continue

            description = clean(meta.get("ImageDescription", {}).get("value", ""))
            if not is_relevant_game(game, title, description):
                continue
            source_page = "https://commons.wikimedia.org/wiki/" + requests.utils.quote(
                title.replace(" ", "_"), safe=":"
            )
            if source_page in seen_pages:
                continue
            seen_pages.add(source_page)

            candidates.append({
                "game_query": game,
                "title": title,
                "source_page": source_page,
                "direct_media_url": url,
                "thumbnail_url": info.get("thumburl"),
                "mime": mime,
                "license": license_name,
                "license_url": license_url,
                "artist": clean(meta.get("Artist", {}).get("value", "")),
                "credit": clean(meta.get("Credit", {}).get("value", "")),
                "usage_terms": clean(meta.get("UsageTerms", {}).get("value", "")),
                "description": description[:1800],
                "attribution_required": license_name != "CC0",
                "publisher_gameplay_policy_review_required": True,
                "music_rights_review_required": True,
                "rights_status": "candidate",
                "downloaded": False,
                "auto_approved": False,
            })
            if len(candidates) >= limit:
                return candidates
        if len(candidates) >= limit:
            break

    return candidates

def discover(games: list[str], session: requests.Session | None = None,
             profiles: dict[str, list[str]] | None = None) -> dict[str, Any]:
    http = session or requests.Session()
    http.headers.update({"User-Agent": USER_AGENT})
    if profiles is None:
        _, profiles = load_game_profiles()
    all_candidates: list[dict[str, Any]] = []
    errors: list[dict[str, str]] = []
    seen: set[str] = set()
    for game in games:
        game = clean(game)
        if not game:
            continue
        game_count = 0
        for term in search_terms_for_game(game, profiles):
            try:
                for item in search_commons(term, http):
                    if item["source_page"] not in seen and game_count < MAX_RESULTS_PER_GAME:
                        item["game_query"] = game
                        item["matched_search_term"] = term
                        seen.add(item["source_page"])
                        all_candidates.append(item)
                        game_count += 1
            except (requests.RequestException, ValueError, KeyError) as exc:
                errors.append({"game": game, "search_term": term, "error": str(exc)[:500]})
            if game_count >= MAX_RESULTS_PER_GAME:
                break
            time.sleep(0.35)
    return {
        "schema_version": 1,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "source": "Wikimedia Commons API",
        "candidate_count": len(all_candidates),
        "games_searched": games,
        "policy": {
            "license_allowlist": list(ALLOWED_LICENSES),
            "no_download": True,
            "no_auto_approval": True,
            "gameplay_publisher_rights_still_require_review": True,
            "third_party_music_rights_still_require_review": True,
        },
        "candidates": all_candidates,
        "errors": errors,
    }

def main() -> int:
    parser = argparse.ArgumentParser()
    default_games, profiles = load_game_profiles()
    parser.add_argument("--games", default=", ".join(default_games))
    parser.add_argument("--output", default="artifacts/gameplay-candidates.json")
    args = parser.parse_args()
    games = parse_games(args.games)
    result = discover(games, profiles=profiles)
    output = Path(args.output)
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"Discovered {result['candidate_count']} license-filtered candidates across {len(games)} game queries.")
    print(f"Saved: {output}")
    print("No files were downloaded and no rights were approved.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
