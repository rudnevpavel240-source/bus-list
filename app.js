(() => {
  "use strict";

  const STORAGE_FAVS = "nur_bus_favs_v1";
  const STORAGE_COORDS = "nur_bus_custom_coords_v1";

  const state = {
    data: null,
    tab: "stops", // 'stops' | 'favorites' | 'routes'
    selectedRoute: null, // route number string when viewing stops of a route
    search: "",
    userPos: null, // { lat, lon, accuracy }
    geoStatus: "idle", // 'idle' | 'loading' | 'ok' | 'denied' | 'error'
    geoError: "",
    favs: new Set(loadJson(STORAGE_FAVS, [])),
    customCoords: loadJson(STORAGE_COORDS, {}), // { stopId: { lat, lon } }
    activeStopId: null,
    dayMode: "auto", // 'auto' | 'weekday' | 'saturday' | 'sunday'
    dirFilter: "all",
    expandedDeps: new Set(),
  };

  // DOM refs
  const $ = (id) => document.getElementById(id);
  const elTitle = $("topbar-title");
  const elMeta = $("topbar-meta");
  const elBtnGeo = $("btn-geo");
  const elSearchWrap = $("search-wrap");
  const elSearch = $("search-input");
  const elSearchClear = $("search-clear");
  const elGeoBanner = $("geo-banner");
  const elView = $("view-content");
  const elFooter = $("footer-info");
  const elSheet = $("stop-sheet");
  const elSheetBack = $("sheet-back");
  const elSheetPin = $("sheet-pin-gps");
  const elSheetFav = $("sheet-fav");
  const elSheetName = $("sheet-stop-name");
  const elSheetSub = $("sheet-stop-sub");
  const elDaySwitcher = $("day-switcher");
  const elDirFilters = $("dir-filters");
  const elDepList = $("departures-list");
  const elToast = $("toast");

  function loadJson(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function saveJson(key, val) {
    try {
      localStorage.setItem(key, JSON.stringify(val));
    } catch {
      // ignore storage quota errors
    }
  }

  let toastTimer = null;
  function showToast(msg) {
    elToast.textContent = msg;
    elToast.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => elToast.classList.add("hidden"), 2400);
  }

  // --- Time & Schedule Helpers ---
  function getNowInfo() {
    const now = new Date();
    const mins = now.getHours() * 60 + now.getMinutes();
    const dow = now.getDay(); // 0=Sun, 6=Sat
    const autoDay = dow === 0 ? "sunday" : dow === 6 ? "saturday" : "weekday";
    const hh = String(now.getHours()).padStart(2, "0");
    const mm = String(now.getMinutes()).padStart(2, "0");
    const dayRu = dow === 0 ? "Воскресенье" : dow === 6 ? "Суббота" : "Будни";
    return { now, mins, dow, autoDay, clock: `${hh}:${mm}`, dayRu };
  }

  function parseMin(hhmm) {
    const [h, m] = hhmm.split(":").map(Number);
    return h * 60 + m;
  }

  function matchesDay(depDayKey, targetDay) {
    if (depDayKey === "daily") return true;
    if (depDayKey === targetDay) return true;
    if (depDayKey === "weekend" && (targetDay === "saturday" || targetDay === "sunday")) return true;
    return false;
  }

  function formatEta(diffMin) {
    if (diffMin <= 0) return "сейчас";
    if (diffMin < 60) return `через ${diffMin} мин`;
    const h = Math.floor(diffMin / 60);
    const m = diffMin % 60;
    return m === 0 ? `через ${h} ч` : `через ${h} ч ${m} мин`;
  }

  function formatDistance(meters) {
    if (meters == null || !isFinite(meters)) return "";
    if (meters < 1000) return `${Math.round(meters / 10) * 10 || 10} м`;
    return `${(meters / 1000).toFixed(1)} км`;
  }

  function haversineMeters(lat1, lon1, lat2, lon2) {
    const R = 6371000;
    const toRad = (d) => (d * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function getStopCoords(stop) {
    const custom = state.customCoords[stop.id];
    if (custom) return { lat: custom.lat, lon: custom.lon, custom: true, approx: false };
    if (stop.lat != null && stop.lon != null) {
      return { lat: stop.lat, lon: stop.lon, custom: false, approx: Boolean(stop.approx) };
    }
    return null;
  }

  function getStopDistance(stop) {
    if (!state.userPos) return null;
    const c = getStopCoords(stop);
    if (!c) return null;
    return haversineMeters(state.userPos.lat, state.userPos.lon, c.lat, c.lon);
  }

  function getSoonestBusForStop(stop) {
    const { mins, autoDay } = getNowInfo();
    let best = null;
    for (const dep of stop.departures) {
      if (!matchesDay(dep.day, autoDay)) continue;
      for (const t of dep.times) {
        const tm = parseMin(t);
        if (tm >= mins) {
          const diff = tm - mins;
          if (!best || diff < best.diff) {
            best = { route: dep.route, time: t, diff };
          }
          break; // times are sorted
        }
      }
    }
    return best;
  }

  function shortDirLabel(dir) {
    const parts = dir.split("→").map((s) => s.trim());
    if (parts.length >= 2) return `→ ${parts[parts.length - 1]}`;
    return dir;
  }

  // --- Geolocation ---
  function requestGeo(silent = false) {
    if (!("geolocation" in navigator)) {
      state.geoStatus = "error";
      state.geoError = "Геолокация не поддерживается браузером";
      render();
      return;
    }
    state.geoStatus = "loading";
    elBtnGeo.classList.add("spinning");
    if (!silent) renderGeoBanner();

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        state.userPos = {
          lat: pos.coords.latitude,
          lon: pos.coords.longitude,
          accuracy: pos.coords.accuracy,
        };
        state.geoStatus = "ok";
        state.geoError = "";
        elBtnGeo.classList.remove("spinning");
        render();
        if (state.activeStopId) renderStopSheet();
      },
      (err) => {
        elBtnGeo.classList.remove("spinning");
        if (err.code === 1) {
          state.geoStatus = "denied";
          state.geoError = "Доступ к геолокации запрещён. Включи в настройках iPhone → Safari → Геопозиция.";
        } else {
          state.geoStatus = "error";
          state.geoError = "Не удалось определить GPS. Можно выбрать остановку через поиск.";
        }
        render();
      },
      {
        enableHighAccuracy: true,
        timeout: 12000,
        maximumAge: 30000,
      }
    );
  }

  // --- Rendering ---
  function updateHeaderClock() {
    const { clock, dayRu } = getNowInfo();
    const offlineTag = navigator.onLine ? "" : " · офлайн";
    elMeta.textContent = `${clock} · ${dayRu}${offlineTag}`;
  }

  function renderGeoBanner() {
    if (state.tab !== "stops" || state.search) {
      elGeoBanner.classList.add("hidden");
      return;
    }
    if (state.geoStatus === "loading" && !state.userPos) {
      elGeoBanner.innerHTML = `<span>Определяю ближайшие остановки по GPS…</span>`;
      elGeoBanner.classList.remove("hidden");
    } else if (state.geoStatus === "denied" || state.geoStatus === "error") {
      elGeoBanner.innerHTML = `
        <span>${escapeHtml(state.geoError)}</span>
        <button type="button" id="geo-retry-btn">Повторить</button>
      `;
      elGeoBanner.classList.remove("hidden");
      $("geo-retry-btn").addEventListener("click", () => requestGeo());
    } else {
      elGeoBanner.classList.add("hidden");
    }
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function renderRoutePills(routeNums) {
    const routes = state.data.routes;
    return routeNums
      .map((num) => {
        const color = (routes[num] && routes[num].color) || "#007AFF";
        return `<span class="route-pill" style="background:${color}">${escapeHtml(num)}</span>`;
      })
      .join("");
  }

  function renderStopCard(stop) {
    const dist = getStopDistance(stop);
    const soonest = getSoonestBusForStop(stop);
    const isFav = state.favs.has(stop.id);
    const distHtml = dist != null ? `<span class="stop-dist">${formatDistance(dist)}</span>` : "";

    let previewHtml = `<span class="next-preview later">рейсов больше нет</span>`;
    if (soonest) {
      const cls = soonest.diff <= 30 ? "next-preview" : "next-preview later";
      previewHtml = `<span class="${cls}">№${escapeHtml(soonest.route)} · ${formatEta(soonest.diff)}</span>`;
    }

    return `
      <button type="button" class="stop-card" data-stop-id="${stop.id}">
        <div class="stop-card-top">
          <span class="stop-name">${isFav ? "★ " : ""}${escapeHtml(stop.name)}</span>
          ${distHtml}
        </div>
        <div class="stop-card-bottom">
          <div class="route-pills">${renderRoutePills(stop.routes)}</div>
          ${previewHtml}
        </div>
      </button>
    `;
  }

  function renderStopsTab() {
    elTitle.textContent = "Автобусы";
    elSearchWrap.classList.remove("hidden");
    renderGeoBanner();

    const stops = state.data.stops;
    const q = state.search.trim().toLowerCase();

    if (q) {
      const matched = stops
        .filter((s) => {
          if (s.name.toLowerCase().includes(q)) return true;
          if (s.routes.some((r) => r === q || `№${r}` === q)) return true;
          return false;
        })
        .sort((a, b) => {
          const da = getStopDistance(a);
          const db = getStopDistance(b);
          if (da != null && db != null) return da - db;
          return a.name.localeCompare(b.name, "ru");
        });

      if (!matched.length) {
        elView.innerHTML = `<div class="empty-state">Остановка «${escapeHtml(state.search)}» не найдена.</div>`;
        return;
      }
      elView.innerHTML = `
        <div class="section-title">Найдено: ${matched.length}</div>
        <div class="stop-list">${matched.map(renderStopCard).join("")}</div>
      `;
      bindStopCards();
      return;
    }

    let html = "";

    // 1. Nearest stops (if GPS available)
    if (state.userPos) {
      const withDist = stops
        .map((s) => ({ stop: s, dist: getStopDistance(s) }))
        .filter((x) => x.dist != null)
        .sort((a, b) => a.dist - b.dist);

      const nearest = withDist.slice(0, 6).map((x) => x.stop);
      html += `
        <div class="section-title">
          <span>Ближайшие по GPS</span>
          <span>±${Math.round(state.userPos.accuracy || 0)} м</span>
        </div>
        <div class="stop-list">${nearest.map(renderStopCard).join("")}</div>
      `;
    }

    // 2. Favorites preview (if any)
    const favStops = stops.filter((s) => state.favs.has(s.id));
    if (favStops.length) {
      html += `
        <div class="section-title">Избранные</div>
        <div class="stop-list">${favStops.map(renderStopCard).join("")}</div>
      `;
    }

    // 3. All city stops
    const cityStops = stops.filter((s) => s.area === "city");
    const remoteStops = stops.filter((s) => s.area === "remote");

    html += `
      <div class="section-title">Новый Уренгой (${cityStops.length})</div>
      <div class="stop-list">${cityStops.map(renderStopCard).join("")}</div>
      <div class="section-title">Коротчаево и Лимбяяха (${remoteStops.length})</div>
      <div class="stop-list">${remoteStops.map(renderStopCard).join("")}</div>
    `;

    elView.innerHTML = html;
    bindStopCards();
  }

  function renderFavoritesTab() {
    elTitle.textContent = "Избранное";
    elSearchWrap.classList.add("hidden");
    elGeoBanner.classList.add("hidden");

    const favStops = state.data.stops
      .filter((s) => state.favs.has(s.id))
      .sort((a, b) => {
        const da = getStopDistance(a);
        const db = getStopDistance(b);
        if (da != null && db != null) return da - db;
        return a.name.localeCompare(b.name, "ru");
      });

    if (!favStops.length) {
      elView.innerHTML = `
        <div class="empty-state">
          Пока пусто.<br/><br/>
          Открой нужную остановку и нажми ★ в правом верхнем углу — она появится здесь для быстрого доступа.
        </div>
      `;
      return;
    }

    elView.innerHTML = `<div class="stop-list">${favStops.map(renderStopCard).join("")}</div>`;
    bindStopCards();
  }

  function renderRoutesTab() {
    elSearchWrap.classList.add("hidden");
    elGeoBanner.classList.add("hidden");

    if (state.selectedRoute) {
      const r = state.data.routes[state.selectedRoute];
      elTitle.textContent = `Маршрут № ${r.number}`;
      const routeStops = state.data.stops
        .filter((s) => s.routes.includes(r.number))
        .sort((a, b) => {
          const da = getStopDistance(a);
          const db = getStopDistance(b);
          if (da != null && db != null) return da - db;
          return a.name.localeCompare(b.name, "ru");
        });

      elView.innerHTML = `
        <button type="button" id="routes-back" class="back-btn" style="margin-bottom:8px">
          ← Все маршруты
        </button>
        <div class="section-title">${escapeHtml(r.subtitle || "Остановки маршрута")} (${routeStops.length})</div>
        <div class="stop-list">${routeStops.map(renderStopCard).join("")}</div>
      `;
      $("routes-back").addEventListener("click", () => {
        state.selectedRoute = null;
        renderRoutesTab();
      });
      bindStopCards();
      return;
    }

    elTitle.textContent = "Маршруты";
    const allRoutes = Object.values(state.data.routes).sort((a, b) => Number(a.number) - Number(b.number));
    const cityRoutes = allRoutes.filter((r) => r.area === "city");
    const remoteRoutes = allRoutes.filter((r) => r.area === "remote");

    const card = (r) => `
      <button type="button" class="route-card" data-route="${escapeHtml(r.number)}">
        <div class="route-badge-lg" style="background:${r.color}">${escapeHtml(r.number)}</div>
        <div class="route-card-info">
          <div class="route-card-title">Маршрут № ${escapeHtml(r.number)}</div>
          <div class="route-card-sub">${escapeHtml(r.subtitle || "")}</div>
        </div>
      </button>
    `;

    elView.innerHTML = `
      <div class="section-title">Городские</div>
      <div class="stop-list">${cityRoutes.map(card).join("")}</div>
      <div class="section-title">Коротчаево и Лимбяяха</div>
      <div class="stop-list">${remoteRoutes.map(card).join("")}</div>
    `;

    elView.querySelectorAll(".route-card").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.selectedRoute = btn.dataset.route;
        renderRoutesTab();
      });
    });
  }

  function bindStopCards() {
    elView.querySelectorAll(".stop-card").forEach((btn) => {
      btn.addEventListener("click", () => openStop(btn.dataset.stopId));
    });
  }

  function render() {
    if (!state.data) return;
    updateHeaderClock();
    if (state.tab === "stops") renderStopsTab();
    else if (state.tab === "favorites") renderFavoritesTab();
    else renderRoutesTab();
  }

  // --- Stop Detail Sheet ---
  function openStop(stopId) {
    state.activeStopId = stopId;
    state.dirFilter = "all";
    state.expandedDeps.clear();
    elSheet.classList.remove("hidden");
    elSheet.setAttribute("aria-hidden", "false");
    renderStopSheet();
  }

  function closeStop() {
    state.activeStopId = null;
    elSheet.classList.add("hidden");
    elSheet.setAttribute("aria-hidden", "true");
    render();
  }

  function renderStopSheet() {
    const stop = state.data.stops.find((s) => s.id === state.activeStopId);
    if (!stop) return;

    const { mins, autoDay } = getNowInfo();
    const targetDay = state.dayMode === "auto" ? autoDay : state.dayMode;
    const isTodayView = state.dayMode === "auto" || state.dayMode === autoDay;

    elSheetName.textContent = stop.name;
    const dist = getStopDistance(stop);
    const coords = getStopCoords(stop);
    const subParts = [];
    if (dist != null) subParts.push(`До остановки ${formatDistance(dist)}`);
    if (coords && coords.custom) subParts.push("GPS уточнён вами");
    else if (coords && coords.approx) subParts.push("координаты примерные — можно нажать «Я тут»");
    elSheetSub.textContent = subParts.join(" · ") || "Официальное расписание МУПАТ";

    // Fav star
    elSheetFav.classList.toggle("is-fav", state.favs.has(stop.id));

    // Day buttons
    elDaySwitcher.querySelectorAll("button").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.day === state.dayMode);
    });

    // Filter departures for selected day
    const dayDeps = stop.departures.filter((d) => matchesDay(d.day, targetDay));

    // Direction filter chips
    const uniqueDirs = [...new Set(dayDeps.map((d) => shortDirLabel(d.dir)))];
    if (uniqueDirs.length > 1) {
      elDirFilters.classList.remove("hidden");
      elDirFilters.innerHTML = [
        `<button type="button" class="chip ${state.dirFilter === "all" ? "active" : ""}" data-dir="all">Все направления</button>`,
        ...uniqueDirs.map(
          (d) =>
            `<button type="button" class="chip ${state.dirFilter === d ? "active" : ""}" data-dir="${escapeHtml(d)}">${escapeHtml(d)}</button>`
        ),
      ].join("");
      elDirFilters.querySelectorAll(".chip").forEach((ch) => {
        ch.addEventListener("click", () => {
          state.dirFilter = ch.dataset.dir;
          renderStopSheet();
        });
      });
    } else {
      elDirFilters.classList.add("hidden");
    }

    const filtered =
      state.dirFilter === "all"
        ? dayDeps
        : dayDeps.filter((d) => shortDirLabel(d.dir) === state.dirFilter);

    if (!filtered.length) {
      elDepList.innerHTML = `<div class="empty-state">В этот день рейсов с этой остановки нет.</div>`;
      return;
    }

    // Compute next departure for each route/dir and sort by soonest
    const enriched = filtered.map((dep, idx) => {
      const key = `${dep.route}|${dep.dir}|${dep.day}`;
      let nextIdx = -1;
      let diffMin = Infinity;

      if (isTodayView) {
        nextIdx = dep.times.findIndex((t) => parseMin(t) >= mins);
        if (nextIdx !== -1) {
          diffMin = parseMin(dep.times[nextIdx]) - mins;
        }
      } else {
        nextIdx = 0;
        diffMin = parseMin(dep.times[0]);
      }

      return { dep, key, nextIdx, diffMin, idx };
    });

    enriched.sort((a, b) => {
      if (a.diffMin !== b.diffMin) return a.diffMin - b.diffMin;
      return Number(a.dep.route) - Number(b.dep.route);
    });

    elDepList.innerHTML = enriched
      .map(({ dep, key, nextIdx, diffMin }) => {
        const routeMeta = state.data.routes[dep.route] || { color: "#007AFF" };
        const expanded = state.expandedDeps.has(key);

        let etaHtml = "";
        let clockHtml = "";
        if (isTodayView) {
          if (nextIdx !== -1) {
            const soonCls = diffMin <= 5 ? " soon" : "";
            etaHtml = `<div class="dep-eta${soonCls}">${formatEta(diffMin)}</div>`;
            clockHtml = `<div class="dep-clock">в ${dep.times[nextIdx]}</div>`;
          } else {
            etaHtml = `<div class="dep-eta none">На сегодня всё</div>`;
            clockHtml = `<div class="dep-clock">первый в ${dep.times[0]}</div>`;
          }
        } else {
          etaHtml = `<div class="dep-eta" style="font-size:16px">${dep.times[0]}</div>`;
          clockHtml = `<div class="dep-clock">${dep.times.length} рейсов</div>`;
        }

        const upcoming =
          nextIdx !== -1
            ? dep.times.slice(nextIdx + 1, nextIdx + 5).join(" · ")
            : "";

        let gridHtml = "";
        if (expanded) {
          gridHtml = `
            <div class="dep-all-times">
              ${dep.times
                .map((t, i) => {
                  let cls = "time-cell";
                  if (isTodayView) {
                    if (nextIdx === -1 || i < nextIdx) cls += " past";
                    else if (i === nextIdx) cls += " next";
                  }
                  return `<span class="${cls}">${t}</span>`;
                })
                .join("")}
            </div>
          `;
        }

        return `
          <div class="dep-card" data-dep-key="${escapeHtml(key)}">
            <div class="dep-main">
              <div class="route-badge-lg" style="background:${routeMeta.color}">${escapeHtml(dep.route)}</div>
              <div class="dep-info">
                <div class="dep-dir">${escapeHtml(shortDirLabel(dep.dir))}</div>
                <div class="dep-sub">
                  <span>${escapeHtml(dep.dayLabel)}</span>
                  ${dep.onDemand ? "<span>· по требованию</span>" : ""}
                </div>
              </div>
              <div class="dep-eta-col">
                ${etaHtml}
                ${clockHtml}
              </div>
            </div>
            <div class="dep-upcoming">
              <span>${upcoming ? `Далее: ${upcoming}` : `Всего рейсов: ${dep.times.length}`}</span>
              <span class="dep-expand-hint">${expanded ? "Скрыть ▲" : "Все время ▼"}</span>
            </div>
            ${gridHtml}
          </div>
        `;
      })
      .join("");

    elDepList.querySelectorAll(".dep-card").forEach((card) => {
      card.addEventListener("click", () => {
        const key = card.dataset.depKey;
        if (state.expandedDeps.has(key)) state.expandedDeps.delete(key);
        else state.expandedDeps.add(key);
        renderStopSheet();
      });
    });
  }

  // --- Event Listeners ---
  elBtnGeo.addEventListener("click", () => requestGeo());

  elSearch.addEventListener("input", () => {
    state.search = elSearch.value;
    elSearchClear.classList.toggle("hidden", !state.search);
    renderStopsTab();
  });

  elSearchClear.addEventListener("click", () => {
    state.search = "";
    elSearch.value = "";
    elSearchClear.classList.add("hidden");
    elSearch.focus();
    renderStopsTab();
  });

  elSheetBack.addEventListener("click", closeStop);

  elSheetFav.addEventListener("click", () => {
    if (!state.activeStopId) return;
    if (state.favs.has(state.activeStopId)) {
      state.favs.delete(state.activeStopId);
      showToast("Убрано из избранного");
    } else {
      state.favs.add(state.activeStopId);
      showToast("Добавлено в избранное");
    }
    saveJson(STORAGE_FAVS, [...state.favs]);
    renderStopSheet();
  });

  elSheetPin.addEventListener("click", () => {
    if (!state.activeStopId) return;
    const stopId = state.activeStopId;
    if (state.userPos) {
      state.customCoords[stopId] = {
        lat: Number(state.userPos.lat.toFixed(6)),
        lon: Number(state.userPos.lon.toFixed(6)),
      };
      saveJson(STORAGE_COORDS, state.customCoords);
      showToast("Координаты остановки сохранены");
      renderStopSheet();
      return;
    }
    if (!("geolocation" in navigator)) {
      showToast("GPS недоступен");
      return;
    }
    showToast("Определяю GPS…");
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        state.userPos = {
          lat: pos.coords.latitude,
          lon: pos.coords.longitude,
          accuracy: pos.coords.accuracy,
        };
        state.customCoords[stopId] = {
          lat: Number(pos.coords.latitude.toFixed(6)),
          lon: Number(pos.coords.longitude.toFixed(6)),
        };
        saveJson(STORAGE_COORDS, state.customCoords);
        showToast("Координаты остановки сохранены");
        renderStopSheet();
      },
      () => showToast("Не удалось получить GPS"),
      { enableHighAccuracy: true, timeout: 10000 }
    );
  });

  elDaySwitcher.querySelectorAll("button").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.dayMode = btn.dataset.day;
      renderStopSheet();
    });
  });

  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.tab = btn.dataset.tab;
      state.selectedRoute = null;
      document.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("active", b === btn));
      render();
      $("main-view").scrollTop = 0;
    });
  });

  window.addEventListener("online", updateHeaderClock);
  window.addEventListener("offline", updateHeaderClock);

  // --- Bootstrap ---
  async function init() {
    // Register offline Service Worker
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    }
    if (navigator.storage && navigator.storage.persist) {
      navigator.storage.persist().catch(() => {});
    }

    try {
      const resp = await fetch("./data/schedule.json");
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      state.data = await resp.json();

      const updatedDate = state.data.updatedAt
        ? new Date(state.data.updatedAt).toLocaleDateString("ru-RU")
        : "";
      elFooter.textContent = `Данные МУПАТ (${state.data.stops.length} ост., ${Object.keys(state.data.routes).length} маршр.) · обновлено ${updatedDate}`;

      render();
      requestGeo(true);

      // Refresh live countdown every 15 seconds
      setInterval(() => {
        updateHeaderClock();
        if (state.activeStopId) renderStopSheet();
        else render();
      }, 15000);
    } catch (err) {
      elView.innerHTML = `<div class="empty-state">Не удалось загрузить расписание.<br/>${escapeHtml(err.message)}</div>`;
    }
  }

  init();
})();
