// 1. Жёсткое ограничение карты только регионом КЧР (дальше не улетит)
const kchrBounds = L.latLngBounds(
  [43.10, 40.70],
  [44.55, 42.80]
);

// Надёжно определяем мобильный экран (по сенсорному вводу или портретной ширине)
const isMobile = window.matchMedia("(max-width: 768px)").matches || ("ontouchstart" in window && window.innerWidth < 1024);

const map = L.map("map", {
  center: [43.88, 41.80],
  zoom: isMobile ? 7.75 : 9,
  minZoom: isMobile ? 7.25 : 9,
  zoomSnap: 0.25,
  zoomDelta: 0.5,
  maxZoom: 16,
  maxBounds: kchrBounds,
  maxBoundsViscosity: 1.0,
  zoomControl: false
});

function updateMapZoomLimits() {
  const narrowScreen = window.innerWidth <= 850;
  map.setMinZoom(narrowScreen ? 7.75 : 9);
}

// Запускаем при загрузке и при любом изменении размера окна / повороте телефона
updateMapZoomLimits();
window.addEventListener("resize", updateMapZoomLimits);

// Автоматически вписываем всю КЧР в текущий размер экрана
if (window.innerWidth <= 850) {
  map.setView([43.82, 41.70], 7.75);
} else {
  map.setView([43.88, 41.68], 9);
}

L.control.zoom({ position: "bottomright" }).addTo(map);
map.attributionControl.setPrefix("Цифровой атлас КЧР");

const tileUrl = "https://" + "{s}.tile.openstreetmap.org" + "/{z}/{x}/{y}.png";
const osmLayer = L.tileLayer(tileUrl, {
  attribution: "© OpenStreetMap"
});

osmLayer.on("tileerror", () => {
  document.getElementById("offlineBadge").classList.remove("hidden");
});
osmLayer.addTo(map);

const layers = {
  districts: L.layerGroup().addTo(map),
  centers: L.layerGroup().addTo(map),
  landmarks: L.layerGroup().addTo(map)
};

// 2. Затемнение всего мира за пределами КЧР + яркий контур республики
function applyMaskAndBorder(geojsonData) {
  const holes = [];

  geojsonData.features.forEach((feat) => {
    const geom = feat.geometry;
    if (!geom) return;
    if (geom.type === "Polygon") {
      holes.push(geom.coordinates[0]);
    } else if (geom.type === "MultiPolygon") {
      geom.coordinates.forEach((poly) => holes.push(poly[0]));
    }
  });

  // Внешний прямоугольник на всю планету
  const wLon = 90 * 2;
  const wLat = 45 * 2;
  const worldBox = [
    [-wLon, -wLat],
    [wLon, -wLat],
    [wLon, wLat],
    [-wLon, wLat],
    [-wLon, -wLat]
  ];

  // Тёмно-серый слой вокруг КЧР
  L.geoJSON(
    {
      type: "Feature",
      geometry: {
        type: "Polygon",
        coordinates: [worldBox, ...holes]
      }
    },
    {
      style: {
        stroke: false,
        fillColor: "#0f172a",
        fillOpacity: 0.65
      },
      interactive: false
    }
  ).addTo(map);

  // Жирная внешняя обводка границ
  L.geoJSON(geojsonData, {
    style: {
      color: "#064e3b",
      weight: 4,
      fillOpacity: 0
    },
    interactive: false
  }).addTo(map);
}

// 3. Загрузка и отрисовка районов
async function loadDistrictBoundaries() {
  try {
    const response = await fetch("data/kchr-borders.geojson?v=" + Date.now());
    if (!response.ok) throw new Error("Файл границ не найден");
    const geojsonData = await response.json();

    // Пробуем построить маску по единому контуру республики (без внутренних зазоров)
    const repRes = await fetch("data/kchr-republic.geojson?v=" + Date.now());
    if (repRes.ok) {
      const repData = await repRes.json();
      applyMaskAndBorder({ type: "FeatureCollection", features: [repData] });
    } else {
      applyMaskAndBorder(geojsonData);
    }

    // Маленькие городские округа рисуем поверх крупных районов
    geojsonData.features.sort((a, b) => {
      const aIsCity = a.properties.name.includes("округ") ? 1 : 0;
      const bIsCity = b.properties.name.includes("округ") ? 1 : 0;
      return aIsCity - bIsCity;
    });

    L.geoJSON(geojsonData, {
      style: (feature) => {
        const matched = findDistrictByName(feature.properties.name);
        return {
          color: "#ffffff",
          weight: 1.8,
          fillColor: matched ? matched.color : "#0f4c3a",
          fillOpacity: 0.45
        };
      },
      onEachFeature: (feature, layer) => {
        const matched = findDistrictByName(feature.properties.name);
        const title = matched ? matched.name : feature.properties.name;

        layer.bindTooltip(title, {
          sticky: true,
          direction: "top",
          offset: [0, -10]
        });

        layer.on({
          mouseover: (e) => {
            e.target.setStyle({ fillOpacity: 0.72, weight: 3 });
          },
          mouseout: (e) => {
            e.target.setStyle({ fillOpacity: 0.45, weight: 1.8 });
            e.target.closeTooltip();
          },
          click: () => {
            map.fitBounds(layer.getBounds(), { padding: [50, 50] });
            if (matched) {
              openDistrictCard(matched);
            } else {
              console.warn("Не найдено описание в data.js для:", feature.properties.name);
            }
          }
        });
      }
    }).addTo(layers.districts);

    // Поднимаем маркеры городов и достопримечательностей строго поверх всех районов
    layers.centers.eachLayer((m) => m.bringToFront());
    layers.landmarks.eachLayer((m) => m.bringToFront());

  } catch (err) {
    console.error("Ошибка загрузки GeoJSON:", err);
  }
}

function findDistrictByName(osmName = "") {
  const clean = osmName.toLowerCase().trim();
  return KCHR_DATA.districts.find((d) => d.name.toLowerCase().trim() === clean);
}

// 4. Города и райцентры
function renderSettlements() {
  KCHR_DATA.settlements.forEach((city) => {
    const marker = L.circleMarker(city.coords, {
      radius: city.isCapital ? 9 : 6,
      fillColor: city.isCapital ? "#dc2626" : "#0f4c3a",
      color: "#ffffff",
      weight: 2,
      fillOpacity: 1
    });

    marker.bindTooltip(`<strong>${city.name}</strong><br>${city.role}`, { direction: "top" });
    marker.on("click", () => {
      map.flyTo(city.coords, 12);
      openCityCard(city);
    });
    marker.addTo(layers.centers);
  });
}

// 5. Достопримечательности
function renderLandmarks() {
  KCHR_DATA.landmarks.forEach((item) => {
    const marker = L.circleMarker(item.coords, {
      radius: 7,
      fillColor: "#d97706",
      color: "#ffffff",
      weight: 2,
      fillOpacity: 1
    });

    marker.bindTooltip(`★ ${item.name}`, { direction: "top" });
    marker.on("click", () => {
      map.flyTo(item.coords, 13);
      openLandmarkCard(item);
    });
    marker.addTo(layers.landmarks);
  });
}

// 6. Карточки информации
function openDistrictCard(district) {
  const relatedLandmarks = KCHR_DATA.landmarks.filter((l) => district.landmarks.includes(l.id));
  const landmarksHTML = relatedLandmarks.length
    ? `<div class="section-title">Ключевые достопримечательности</div>` +
      relatedLandmarks
        .map(
          (l) => `
        <div class="landmark-card" onclick="openLandmarkById('${l.id}')">
          <img src="${l.image}" alt="${l.name}" onerror="this.style.display='none'">
          <div>
            <h4>${l.name}</h4>
            <p>${l.shortDesc}</p>
          </div>
        </div>`
        )
        .join("")
    : "";

  document.getElementById("drawerContent").innerHTML = `
    <img class="hero-img" src="${district.image}" alt="${district.name}" onerror="this.style.display='none'">
    <div class="drawer-body">
      <span class="tag">${district.type}</span>
      <h2>${district.name}</h2>
      <div class="meta-grid">
        <div class="meta-item"><span>Адм. центр</span><strong>${district.center}</strong></div>
        <div class="meta-item"><span>Население</span><strong>${district.population}</strong></div>
        <div class="meta-item"><span>Площадь</span><strong>${district.area}</strong></div>
        <div class="meta-item"><span>Образован</span><strong>${district.founded}</strong></div>
      </div>
      <p class="desc">${district.description}</p>
      ${landmarksHTML}
    </div>
  `;
  document.getElementById("infoDrawer").classList.remove("closed");
}

function openCityCard(city) {
  document.getElementById("drawerContent").innerHTML = `
    <div class="drawer-body" style="padding-top: 36px;">
      <span class="tag">${city.role}</span>
      <h2>${city.name}</h2>
      <div class="meta-grid">
        <div class="meta-item"><span>Население</span><strong>~${city.population} чел.</strong></div>
        <div class="meta-item"><span>Координаты</span><strong>${city.coords[0].toFixed(3)}, ${city.coords[1].toFixed(3)}</strong></div>
      </div>
      <p class="desc">Населённый пункт Карачаево-Черкесской Республики. Используйте фильтры сверху, чтобы посмотреть ближайшие природные и культурные объекты.</p>
    </div>
  `;
  document.getElementById("infoDrawer").classList.remove("closed");
}

function openLandmarkCard(item) {
  document.getElementById("drawerContent").innerHTML = `
    <img class="hero-img" src="${item.image}" alt="${item.name}" onerror="this.style.display='none'">
    <div class="drawer-body">
      <span class="tag">${item.category}</span>
      <h2>${item.name}</h2>
      <p class="desc" style="margin-top: 12px;">${item.description}</p>
    </div>
  `;
  document.getElementById("infoDrawer").classList.remove("closed");
}

window.openLandmarkById = (id) => {
  const item = KCHR_DATA.landmarks.find((l) => l.id === id);
  if (item) {
    map.flyTo(item.coords, 13);
    openLandmarkCard(item);
  }
};

document.getElementById("closeDrawer").addEventListener("click", () => {
  document.getElementById("infoDrawer").classList.add("closed");
});

// Закрытие нижней шторки свайпом вниз на смартфоне
const drawerEl = document.getElementById("infoDrawer");
const drawerContentEl = document.getElementById("drawerContent");
let touchStartY = 0;
let touchCurrentY = 0;
let isDraggingDrawer = false;

drawerEl.addEventListener("touchstart", (e) => {
  // Свайп работает, если тянем за верхнюю часть или список прокручен в самый верх
  if (drawerContentEl.scrollTop <= 0) {
    touchStartY = e.touches[0].clientY;
    isDraggingDrawer = true;
    drawerEl.style.transition = "none";
  }
}, { passive: true });

drawerEl.addEventListener("touchmove", (e) => {
  if (!isDraggingDrawer) return;
  touchCurrentY = e.touches[0].clientY;
  const deltaY = touchCurrentY - touchStartY;
  if (deltaY > 0) {
    drawerEl.style.transform = `translateY(${deltaY}px)`;
  }
}, { passive: true });

drawerEl.addEventListener("touchend", () => {
  if (!isDraggingDrawer) return;
  isDraggingDrawer = false;
  drawerEl.style.transition = "";
  const deltaY = touchCurrentY - touchStartY;

  if (deltaY > 90) {
    drawerEl.classList.add("closed");
  }
  drawerEl.style.transform = "";
  touchStartY = 0;
  touchCurrentY = 0;
});


document.querySelectorAll(".filter-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const layerName = btn.dataset.layer;
    btn.classList.toggle("active");
    if (map.hasLayer(layers[layerName])) {
      map.removeLayer(layers[layerName]);
    } else {
      map.addLayer(layers[layerName]);
    }
  });
});

document.getElementById("searchInput").addEventListener("input", (e) => {
  const q = e.target.value.trim().toLowerCase();
  if (q.length < 2) return;

  const district = KCHR_DATA.districts.find((d) => d.name.toLowerCase().includes(q) || d.center.toLowerCase().includes(q));
  if (district) {
    map.flyTo(district.coords, 10);
    openDistrictCard(district);
    return;
  }

  const landmark = KCHR_DATA.landmarks.find((l) => l.name.toLowerCase().includes(q));
  if (landmark) {
    map.flyTo(landmark.coords, 13);
    openLandmarkCard(landmark);
  }
});

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").catch(console.error);
}

let deferredPrompt;
const installBtn = document.getElementById("installBtn");
window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  deferredPrompt = e;
  installBtn.classList.remove("hidden");
});

installBtn.addEventListener("click", async () => {
  if (!deferredPrompt) return;
  deferredPrompt.prompt();
  await deferredPrompt.userChoice;
  deferredPrompt = null;
  installBtn.classList.add("hidden");
});

loadDistrictBoundaries();
renderSettlements();
renderLandmarks();
