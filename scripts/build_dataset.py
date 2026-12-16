"""
Canonicalize mupat.ru stop names, geocode stops via OpenStreetMap Nominatim
(with route-order interpolation fallback), and build compact offline data/schedule.json.
"""
import json
import re
import time
import urllib.parse
import urllib.request
from pathlib import Path

BASE_DIR = Path(__file__).parent
RAW_PATH = BASE_DIR / "mupat_raw.json"
COORDS_CACHE_PATH = BASE_DIR / "stop_coords_cache.json"
OUT_PATH = BASE_DIR.parent / "data" / "schedule.json"

ROUTE_COLORS = {
    "1": "#007AFF",
    "2": "#34C759",
    "3": "#FF9500",
    "4": "#AF52DE",
    "5": "#FF3B30",
    "6": "#5AC8FA",
    "7": "#FF2D55",
    "8": "#5856D6",
    "24": "#00C7BE",
    "25": "#FF6B00",
    "13": "#30B0C7",
    "22": "#A2845E",
}

EXACT_ALIASES = {
    "виктория": "ТЦ «Виктория»",
    "тц виктория": "ТЦ «Виктория»",
    "т/ц виктория": "ТЦ «Виктория»",
    "тц сибирь": "ТЦ «Сибирь»",
    "т/ц сибирь": "ТЦ «Сибирь»",
    "трц солнечный": "ТРЦ «Солнечный»",
    "тц рассвет": "ТЦ «Рассвет»",
    "гдк октябрь": "ГДК «Октябрь»",
    "дс звездный": "ДС «Звездный»",
    "дц ямал": "ДЦ «Ямал»",
    "д/с гнездышко": "Д/с «Гнездышко»",
    "озеро молодежное": "Озеро «Молодежное»",
    "сш арктика": "СШ «Арктика»",
    "гк василек": "ГК «Василек»",
    "снт сатурн": "СНТ «Сатурн»",
    "днт заимка": "ДНТ «Заимка»",
    "днт лира": "ДНТ «Лира»",
    "днт северянин": "ДНТ «Северянин»",
    "днт титан": "ДНТ «Титан»",
    "днт у-дача": "ДНТ «У-Дача»",
    "днт фемида": "ДНТ «Фемида»",
    "ооо гду": "ООО «ГДУ»",
    "ооо гдя": "ООО «ГДЯ»",
    "рму гдя": "РМУ ГДЯ",
    "рму ягд": "РМУ ГДЯ",
    "уттист гдя": "УТТиСТ ГДЯ",
    "ж/д вокзал": "Ж/д вокзал",
    "площадь молодежи": "Площадь Молодежи",
    "площадь памяти": "Площадь Памяти",
    "богоявленский собор": "Богоявленский собор",
    "красноградский квартал": "Красноградский квартал",
    "армавирский квартал": "Армавирский квартал",
    "разворотная площадка": "Разворотная площадка",
    "разворотная площадка мупат": "Разворотная площадка МУПАТ",
    "привокзальная площадь": "Привокзальная площадь",
    "привокз площадь": "Привокзальная площадь",
    "привокзал. площадь": "Привокзальная площадь",
    "ст. охлажд газа": "Станция охлаждения газа",
    "ст.охлажд. газа": "Станция охлаждения газа",
    "ст. охлажд. газа": "Станция охлаждения газа",
    "станция охлаж. газа": "Станция охлаждения газа",
    "стела": "Стела",
    "стелла": "Стела",
    "депо": "Депо",
    "путьрем": "Путьрем",
    "свч": "СВЧ",
    "лпу": "ЛПУ",
    "утк": "УТК",
    "гтс-72": "ГТС-72",
    "бптоик": "БПТОиК",
    "абз": "АБЗ",
    "уренгойгор водоканал": "Уренгойгорводоканал",
    "уренгойгорводоканал": "Уренгойгорводоканал",
    "уренгойгеоресурс": "Уренгойгеоресурс",
    "уренгойдорстрой": "Уренгойдорстрой",
    "сш № 5": "Школа № 5",
    "сш №5": "Школа № 5",
    "школа №5": "Школа № 5",
    "сш №7": "Школа № 7",
    "школа №7": "Школа № 7",
    "школа №15": "Школа № 15",
    "первая школа": "Первая школа",
    "м-он дружба": "мкр. Дружба",
    "мкр. дружба": "мкр. Дружба",
    "мкр. дорожников": "мкр. Дорожников",
    "мкр дорожников": "мкр. Дорожников",
    "мкрдорожников": "мкр. Дорожников",
    "мкр. восточный": "мкр. Восточный",
    "мкр. заозерный": "мкр. Заозерный",
    "пос. заозерный": "мкр. Заозерный",
    "мкр. оптимистов": "мкр. Оптимистов",
    "мкр. полярный": "мкр. Полярный",
    "мкр. приозерный": "мкр. Приозерный",
    "мкр. славянский": "мкр. Славянский",
    "мкр. строителей": "мкр. Строителей",
    "мкр. тундровый": "мкр. Тундровый",
    "мкр. энтузиастов": "мкр. Энтузиастов",
    "мкр. юбилейный": "мкр. Юбилейный",
    "пр-т ленинградский": "пр-т Ленинградский",
    "пр. ленинградский": "пр-т Ленинградский",
    "пр. мира": "ул. Мира",
    "ул. мира": "ул. Мира",
    "ул. им. в.я. петуха": "ул. им. В.Я. Петуха",
    "ул. в.я. петуха": "ул. им. В.Я. Петуха",
    "ул. геолого разведчиков": "ул. Геологоразведчиков",
    "ул. геологораз ведчиков": "ул. Геологоразведчиков",
    "ул. геологоразведчиков": "ул. Геологоразведчиков",
    "ул. индус триальная": "ул. Индустриальная",
    "ул. индустриальная": "ул. Индустриальная",
    "ул. интерна циональная": "ул. Интернациональная",
    "ул. интернациональная": "ул. Интернациональная",
    "ул. магистральная": "ул. Магистральная",
    "ул. подшибякина": "ул. Подшибякина",
    "ул. таежная": "ул. Таежная",
    "ул. юбилейная": "ул. Юбилейная",
    "ул. ямальская": "ул. Ямальская",
    "ул. дачная": "ул. Дачная",
    "ул. крайняя": "ул. Крайняя",
    "ул. пушкинская": "ул. Пушкинская",
    "ул. шоссейная": "ул. Шоссейная",
    "ул. арктическая": "ул. Арктическая",
    "ул. нефтянников": "ул. Нефтяников",
    "ул. новая": "ул. Новая",
    "ул. газовиков": "ул. Газовиков",
    "ул. приполярная": "ул. Приполярная",
    "ст. фарафонтьевская": "ст. Фарафонтьевская",
    "проезд буровиков": "проезд Буровиков",
    "проезд бориса арно": "проезд Бориса Арно",
    "проезд №5п": "проезд № 5П",
    "м/к 126": "МК-126",
    "м/к 144": "МК-144",
    "мк-105": "МК-105",
}


def canonicalize_stop_name(raw_name: str):
    s = re.sub(r"\s+", " ", raw_name).strip()
    on_demand = False
    if re.search(r"\(по требованию\)", s, re.I):
        on_demand = True
        s = re.sub(r"\s*\(по требованию\)\s*", " ", s, flags=re.I).strip()

    key = s.replace('"', "").replace("«", "").replace("»", "").strip()
    key = re.sub(r"^(ул|пр|мкр|ст|пос)\.\s*", lambda m: m.group(1).lower() + ". ", key, flags=re.I)
    key = re.sub(r"\s+", " ", key).strip().lower()

    if key in EXACT_ALIASES:
        return EXACT_ALIASES[key], on_demand

    clean = re.sub(r"^(ул|пр|мкр|ст|пос)\.\s*", lambda m: m.group(1).lower() + ". ", s, flags=re.I)
    clean = re.sub(r"\s+", " ", clean).strip()
    return clean, on_demand


def nominatim_search(query: str, viewbox: str):
    params = urllib.parse.urlencode({
        "q": query,
        "format": "json",
        "limit": "5",
        "viewbox": viewbox,
        "bounded": "1",
        "accept-language": "ru",
    })
    url = f"https://nominatim.openstreetmap.org/search?{params}"
    req = urllib.request.Request(url, headers={"User-Agent": "NurBusOfflinePWA/1.0 (personal bus schedule)"})
    try:
        with urllib.request.urlopen(req, timeout=12) as resp:
            items = json.loads(resp.read().decode("utf-8"))
        if not items:
            return None
        # Prefer actual bus stops / public transport
        for it in items:
            if it.get("class") == "highway" and it.get("type") == "bus_stop":
                return {"lat": round(float(it["lat"]), 6), "lon": round(float(it["lon"]), 6), "kind": "bus_stop"}
            if it.get("class") == "public_transport":
                return {"lat": round(float(it["lat"]), 6), "lon": round(float(it["lon"]), 6), "kind": "public_transport"}
        # Otherwise pick first result in bounded viewbox
        it = items[0]
        return {"lat": round(float(it["lat"]), 6), "lon": round(float(it["lon"]), 6), "kind": it.get("class", "poi")}
    except Exception as e:
        print(f"  [warn] nominatim error for '{query}': {e}")
        return None


def geocode_stops(stops_area: dict) -> dict:
    cache = {}
    if COORDS_CACHE_PATH.exists():
        cache = json.loads(COORDS_CACHE_PATH.read_text(encoding="utf-8"))

    # Bounding boxes:
    # Main Novy Urengoy: lon 76.42..76.95, lat 66.02..66.18
    # Full okrug (incl. Korotchaevo & Limbyayakha): lon 76.42..78.55, lat 65.84..66.20
    # Remote only (Korotchaevo & Limbyayakha): lon 77.80..78.55, lat 65.84..66.06
    city_vb = "76.42,66.18,76.95,66.02"
    remote_vb = "77.80,66.06,78.55,65.84"
    full_vb = "76.42,66.20,78.55,65.84"

    names = sorted(stops_area.keys())
    to_fetch = [n for n in names if n not in cache]
    print(f"Geocoding {len(to_fetch)} stops (cached: {len(cache)})...")

    for i, name in enumerate(to_fetch, 1):
        areas = stops_area[name]
        clean_q = name.replace("«", "").replace("»", "")
        if areas == {"remote"}:
            vb = remote_vb
            q = f"{clean_q}, Коротчаево" if "лимбяях" not in clean_q.lower() else f"{clean_q}, Лимбяяха"
        elif "city" in areas:
            vb = city_vb
            q = f"{clean_q}, Новый Уренгой"
        else:
            vb = full_vb
            q = f"{clean_q}, Новый Уренгой"

        res = nominatim_search(q, vb)
        if not res and areas == {"remote"}:
            time.sleep(1.05)
            res = nominatim_search(f"{clean_q}, Новый Уренгой", full_vb)
        cache[name] = res  # None if not found
        status = f"{res['lat']},{res['lon']} ({res['kind']})" if res else "NOT FOUND"
        print(f"  [{i:3d}/{len(to_fetch)}] {name:32s} -> {status}", flush=True)

        # Save cache every 10 items
        if i % 10 == 0:
            COORDS_CACHE_PATH.write_text(json.dumps(cache, ensure_ascii=False, indent=2), encoding="utf-8")
        time.sleep(1.05)

    COORDS_CACHE_PATH.write_text(json.dumps(cache, ensure_ascii=False, indent=2), encoding="utf-8")
    return cache


def interpolate_missing_coords(raw: dict, coords: dict):
    """For stops without OSM coordinates, interpolate along known neighbors on routes."""
    known = {k: (v["lat"], v["lon"]) for k, v in coords.items() if v}
    approx_coords = {}

    # Collect ordered canonical stop sequences across all routes/directions
    sequences = []
    for r in raw["routes"]:
        for d in r["days"]:
            for dr in d["directions"]:
                seq = [canonicalize_stop_name(s["name"])[0] for s in dr["stops"]]
                if len(seq) >= 2:
                    sequences.append(seq)

    # Iteratively fill missing stops using nearest known prev/next in sequence
    for _ in range(3):
        for seq in sequences:
            n = len(seq)
            for idx, name in enumerate(seq):
                if name in known or name in approx_coords:
                    continue
                # Find nearest known before and after
                prev_i, prev_pt = None, None
                for j in range(idx - 1, -1, -1):
                    pt = known.get(seq[j]) or approx_coords.get(seq[j])
                    if pt:
                        prev_i, prev_pt = j, pt
                        break
                next_i, next_pt = None, None
                for j in range(idx + 1, n):
                    pt = known.get(seq[j]) or approx_coords.get(seq[j])
                    if pt:
                        next_i, next_pt = j, pt
                        break
                if prev_pt and next_pt:
                    t = (idx - prev_i) / (next_i - prev_i)
                    lat = round(prev_pt[0] + t * (next_pt[0] - prev_pt[0]), 6)
                    lon = round(prev_pt[1] + t * (next_pt[1] - prev_pt[1]), 6)
                    approx_coords[name] = (lat, lon)
                elif prev_pt:
                    approx_coords[name] = (round(prev_pt[0] + 0.0015, 6), round(prev_pt[1] + 0.0015, 6))
                elif next_pt:
                    approx_coords[name] = (round(next_pt[0] - 0.0015, 6), round(next_pt[1] - 0.0015, 6))

    return known, approx_coords


def build_schedule():
    raw = json.loads(RAW_PATH.read_text(encoding="utf-8"))

    # 1. Gather unique canonical stops and their areas
    stops_area = {}
    for r in raw["routes"]:
        for d in r["days"]:
            for dr in d["directions"]:
                for st in dr["stops"]:
                    cname, _ = canonicalize_stop_name(st["name"])
                    stops_area.setdefault(cname, set()).add(r["area"])

    # 2. Geocode
    coords_cache = geocode_stops(stops_area)
    known, approx = interpolate_missing_coords(raw, coords_cache)
    print(f"\nCoords summary: exact={len(known)}, interpolated={len(approx)}, total={len(stops_area)}")

    # 3. Build routes dict and stop-centric departures
    routes_meta = {}
    stops_map = {}

    for r in raw["routes"]:
        rnum = r["number"]
        sub = r["subtitle"].split("·")[0].strip()
        routes_meta[rnum] = {
            "number": rnum,
            "area": r["area"],
            "subtitle": sub,
            "color": ROUTE_COLORS.get(rnum, "#007AFF"),
            "url": r["url"],
        }

        for d in r["days"]:
            d_key = d["key"]
            d_label = d["label"]
            for dr in d["directions"]:
                dir_label = dr["label"]
                stop_list = dr["stops"]
                # Exclude the last stop of each direction (terminus arrival, not boarding departure)
                for idx, st in enumerate(stop_list):
                    if idx == len(stop_list) - 1 and len(stop_list) > 1:
                        continue
                    cname, on_demand = canonicalize_stop_name(st["name"])
                    times = sorted(set(st["times"]))
                    if not times:
                        continue

                    if cname not in stops_map:
                        pt = known.get(cname) or approx.get(cname)
                        is_approx = cname not in known
                        area = "remote" if stops_area[cname] == {"remote"} else "city"
                        stops_map[cname] = {
                            "name": cname,
                            "area": area,
                            "lat": pt[0] if pt else None,
                            "lon": pt[1] if pt else None,
                            "approx": is_approx,
                            "routes": set(),
                            "departures_by_key": {},
                        }

                    entry = stops_map[cname]
                    entry["routes"].add(rnum)
                    dep_key = (rnum, dir_label, d_key, d_label)
                    if dep_key not in entry["departures_by_key"]:
                        entry["departures_by_key"][dep_key] = {
                            "route": rnum,
                            "dir": dir_label,
                            "day": d_key,
                            "dayLabel": d_label,
                            "onDemand": on_demand,
                            "times": set(times),
                        }
                    else:
                        entry["departures_by_key"][dep_key]["times"].update(times)

    stops_out = []
    for idx, cname in enumerate(sorted(stops_map.keys())):
        s = stops_map[cname]
        deps = []
        for dep in s["departures_by_key"].values():
            deps.append({
                "route": dep["route"],
                "dir": dep["dir"],
                "day": dep["day"],
                "dayLabel": dep["dayLabel"],
                "onDemand": dep["onDemand"],
                "times": sorted(dep["times"]),
            })
        deps.sort(key=lambda x: (int(x["route"]), x["dir"], x["day"]))
        stops_out.append({
            "id": f"s{idx}",
            "name": s["name"],
            "area": s["area"],
            "lat": s["lat"],
            "lon": s["lon"],
            "approx": s["approx"],
            "routes": sorted(s["routes"], key=lambda x: int(x)),
            "departures": deps,
        })

    OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "city": "Новый Уренгой",
        "timezone": "Asia/Yekaterinburg",
        "utcOffsetMin": 300,
        "updatedAt": raw["fetchedAt"],
        "source": "https://mupat.ru/raspisanie",
        "routes": routes_meta,
        "stops": stops_out,
    }
    OUT_PATH.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    size_kb = OUT_PATH.stat().st_size / 1024
    print(f"Wrote {OUT_PATH} ({size_kb:.1f} KB), {len(stops_out)} stops, {len(routes_meta)} routes.")


if __name__ == "__main__":
    build_schedule()
