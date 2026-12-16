"""
Parse all official bus schedules from https://mupat.ru/raspisanie
into structured JSON for the offline PWA.
"""
import json
import re
import urllib.request
from html.parser import HTMLParser
from pathlib import Path
from datetime import datetime, timezone

ROUTES = [
    {"id": "1", "number": "1", "url": "https://mupat.ru/marshrut-1", "area": "city"},
    {"id": "2", "number": "2", "url": "https://mupat.ru/marshrut-2", "area": "city"},
    {"id": "3", "number": "3", "url": "https://mupat.ru/marshrut-3", "area": "city"},
    {"id": "4", "number": "4", "url": "https://mupat.ru/marshrut-4", "area": "city"},
    {"id": "5", "number": "5", "url": "https://mupat.ru/marshrut-5", "area": "city"},
    {"id": "6", "number": "6", "url": "https://mupat.ru/marshrut-6", "area": "city"},
    {"id": "7", "number": "7", "url": "https://mupat.ru/marshrut-7", "area": "city"},
    {"id": "8", "number": "8", "url": "https://mupat.ru/marshrut-8", "area": "city"},
    {"id": "24", "number": "24", "url": "https://mupat.ru/marshrut-24", "area": "city"},
    {"id": "25", "number": "25", "url": "https://mupat.ru/marshrut-25", "area": "city"},
    {"id": "13", "number": "13", "url": "https://mupat.ru/marshrut-13", "area": "remote"},
    {"id": "22", "number": "22", "url": "https://mupat.ru/marshrut-22a", "area": "remote"},
]


class MupatParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.days = []
        self.cur_day = None
        self.cur_dir = None
        self.cur_stop = None
        self.capture_target = None
        self.capture_buf = []
        self.subtitle = ""
        self.in_subtitle = False

    def handle_starttag(self, tag, attrs):
        attr_dict = dict(attrs)
        cls = set(attr_dict.get("class", "").split())

        if "route-subtitle" in cls or "route-description" in cls:
            self.in_subtitle = True
            self.capture_buf = []
            return

        if tag == "button" and "day-toggle" in cls:
            self.cur_day = {"label": "", "directions": []}
            self.days.append(self.cur_day)
            self.cur_dir = None
            self.cur_stop = None
            self.capture_target = "day"
            self.capture_buf = []
        elif tag == "button" and "direction-toggle" in cls:
            if self.cur_day is None:
                self.cur_day = {"label": "Ежедневно", "directions": []}
                self.days.append(self.cur_day)
            self.cur_dir = {"label": "", "stops": []}
            self.cur_day["directions"].append(self.cur_dir)
            self.cur_stop = None
            self.capture_target = "dir"
            self.capture_buf = []
        elif tag == "span" and "stop-name" in cls:
            if self.cur_dir is not None:
                self.cur_stop = {"name": "", "times": []}
                self.cur_dir["stops"].append(self.cur_stop)
                self.capture_target = "stop"
                self.capture_buf = []
        elif tag == "span" and "time-chip" in cls:
            if self.cur_stop is not None:
                self.capture_target = "time"
                self.capture_buf = []

    def handle_data(self, data):
        if self.capture_target or self.in_subtitle:
            self.capture_buf.append(data)

    def handle_endtag(self, tag):
        if self.in_subtitle and tag in ("p", "div", "span"):
            txt = re.sub(r"\s+", " ", "".join(self.capture_buf)).strip()
            if txt and not self.subtitle:
                self.subtitle = txt
            self.in_subtitle = False
            self.capture_buf = []
            return

        if self.capture_target == "day" and tag == "button":
            self.cur_day["label"] = re.sub(r"\s+", " ", "".join(self.capture_buf)).strip()
            self.capture_target = None
        elif self.capture_target == "dir" and tag == "button":
            self.cur_dir["label"] = re.sub(r"\s+", " ", "".join(self.capture_buf)).strip()
            self.capture_target = None
        elif self.capture_target == "stop" and tag == "span":
            self.cur_stop["name"] = re.sub(r"\s+", " ", "".join(self.capture_buf)).strip()
            self.capture_target = None
        elif self.capture_target == "time" and tag == "span":
            raw = re.sub(r"\s+", " ", "".join(self.capture_buf)).strip()
            m = re.search(r"\b(\d{1,2}:\d{2})\b", raw)
            if m:
                hh, mm = m.group(1).split(":")
                self.cur_stop["times"].append(f"{int(hh):02d}:{mm}")
            self.capture_target = None


def normalize_day_key(label: str) -> str:
    low = label.lower()
    if "ежеднев" in low:
        return "daily"
    if "будн" in low:
        return "weekday"
    if "суббот" in low:
        return "saturday"
    if "воскрес" in low:
        return "sunday"
    if "выход" in low:
        return "weekend"
    return low


def fetch_html(url: str) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (compatible; NurBusPWA/1.0)"})
    with urllib.request.urlopen(req, timeout=20) as resp:
        return resp.read().decode("utf-8", errors="replace")


def main():
    out_routes = []
    all_day_labels = set()
    all_stops = {}

    for r in ROUTES:
        html = fetch_html(r["url"])
        parser = MupatParser()
        parser.feed(html)

        # Extract short route subtitle from header if parser didn't find it
        subtitle = parser.subtitle
        if not subtitle:
            m = re.search(r"Маршрут №\s*\d+\s*([^<]+)", html)
            if m:
                subtitle = m.group(1).strip()

        days_out = []
        for d in parser.days:
            all_day_labels.add(d["label"])
            d_key = normalize_day_key(d["label"])
            dirs_out = []
            for dr in d["directions"]:
                stops_out = []
                for s in dr["stops"]:
                    sname = s["name"].strip()
                    if not sname:
                        continue
                    all_stops[sname] = all_stops.get(sname, 0) + 1
                    stops_out.append({
                        "name": sname,
                        "times": s["times"],
                    })
                dirs_out.append({
                    "label": dr["label"],
                    "stops": stops_out,
                })
            days_out.append({
                "key": d_key,
                "label": d["label"],
                "directions": dirs_out,
            })

        out_routes.append({
            "id": r["id"],
            "number": r["number"],
            "area": r["area"],
            "url": r["url"],
            "subtitle": subtitle,
            "days": days_out,
        })
        total_chips = sum(
            len(s["times"])
            for d in days_out
            for dr in d["directions"]
            for s in dr["stops"]
        )
        day_summary = [(d["label"], len(d["directions"])) for d in days_out]
        print(f"Route {r['number']:>2s} ({r['area']:6s}): {day_summary} | times={total_chips}")

    out_path = Path(__file__).parent / "mupat_raw.json"
    out_path.write_text(
        json.dumps(
            {
                "fetchedAt": datetime.now(timezone.utc).isoformat(),
                "routes": out_routes,
            },
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )
    print("\nAll day labels:", sorted(all_day_labels))
    print(f"Unique raw stop names: {len(all_stops)}")
    for name in sorted(all_stops):
        print("  -", name)


if __name__ == "__main__":
    main()
