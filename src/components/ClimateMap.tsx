/**
 * ClimateMap — interactive MapLibre GL map with weather + AQI overlays.
 *
 * Rendered entirely on the client (client:only="react") because MapLibre GL
 * uses WebGL and browser-only APIs.
 *
 * Data flow:
 *   1. User picks a location (search box or map click)
 *   2. fetchClimateData() calls OpenWeatherMap in parallel (weather + AQI)
 *   3. A GeoJSON circle layer visualises all pins with colour coding
 *   4. The side panel shows full detail cards for every pinned location
 */

import { useEffect, useRef, useState, useCallback } from "react";
import type { Map as MLMap, GeoJSONSource, MapMouseEvent, MapLayerMouseEvent, Popup } from "maplibre-gl";
import type { Feature, FeatureCollection, Point } from "geojson";

import { geocode, fetchClimateData } from "../lib/openweather";
import type { WeatherData, AirQualityData } from "../lib/openweather";
import { aqiColor, tempColor } from "../lib/colors";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface Pin {
  id: string;
  lat: number;
  lon: number;
  weather: WeatherData;
  airQuality: AirQualityData;
}

type DisplayMode = "both" | "weather" | "aqi";

/**
 * Properties stored per GeoJSON feature.
 * All values must be JSON-serialisable primitives (MapLibre requirement).
 * `label` and `color` are pre-computed from the current DisplayMode so
 * the layer expressions can stay static after addLayer().
 */
interface PinProps {
  id: string;
  color: string;
  label: string;   // what to show inside the circle (e.g. "16°" or "AQI 3")
  temp: number;
  aqi: number;
  aqiLabel: string;
  city: string;
  country: string;
  description: string;
  icon: string;
  pm2_5: number;
  pm10: number;
}

// ---------------------------------------------------------------------------
// Map source / layer IDs (constants to avoid typos)
// ---------------------------------------------------------------------------
const SOURCE_ID    = "pins";
const CIRCLE_LAYER = "pins-circle";
const LABEL_LAYER  = "pins-label";

// ---------------------------------------------------------------------------
// AQI educational data (used in the info drawer + data cards)
// ---------------------------------------------------------------------------
const AQI_INFO = [
  {
    index: 1,
    label: "Good",
    color: "#00e400",
    range: "0–50 (US AQI)",
    who: "< 10 µg/m³ PM2.5 annual mean",
    health:
      "Air quality is satisfactory. No health risk for the general population.",
  },
  {
    index: 2,
    label: "Fair",
    color: "#ffff00",
    range: "51–100 (US AQI)",
    who: "10–25 µg/m³ PM2.5",
    health:
      "Acceptable. Sensitive people (asthma, heart disease) may experience minor symptoms.",
  },
  {
    index: 3,
    label: "Moderate",
    color: "#ff7e00",
    range: "101–150 (US AQI)",
    who: "25–50 µg/m³ PM2.5",
    health:
      "Members of sensitive groups may experience health effects. General public unaffected.",
  },
  {
    index: 4,
    label: "Poor",
    color: "#ff0000",
    range: "151–200 (US AQI)",
    who: "50–75 µg/m³ PM2.5",
    health:
      "Everyone may start to experience health effects. Sensitive groups experience serious effects.",
  },
  {
    index: 5,
    label: "Very Poor",
    color: "#8f3f97",
    range: "201+ (US AQI)",
    who: "> 75 µg/m³ PM2.5",
    health:
      "Health alert: everyone may experience serious health effects. Avoid outdoor exertion.",
  },
];

const POLLUTANT_INFO: { key: string; name: string; unit: string; description: string }[] = [
  {
    key: "pm2_5",
    name: "PM2.5",
    unit: "µg/m³",
    description:
      "Fine inhalable particles ≤ 2.5 µm. Can penetrate deep into lungs and bloodstream. Main driver of the AQI index.",
  },
  {
    key: "pm10",
    name: "PM10",
    unit: "µg/m³",
    description:
      "Inhalable particles ≤ 10 µm. Includes dust, pollen, mould. Can irritate eyes, nose and throat.",
  },
  {
    key: "o3",
    name: "O₃ (Ozone)",
    unit: "µg/m³",
    description:
      "Ground-level ozone forms when sunlight reacts with vehicle/industry emissions. Causes respiratory issues.",
  },
  {
    key: "no2",
    name: "NO₂",
    unit: "µg/m³",
    description:
      "Nitrogen dioxide from combustion engines and power plants. Inflames airways and worsens asthma.",
  },
  {
    key: "so2",
    name: "SO₂",
    unit: "µg/m³",
    description:
      "Sulfur dioxide from burning coal/oil and volcanic activity. Causes acid rain and respiratory irritation.",
  },
  {
    key: "co",
    name: "CO",
    unit: "µg/m³",
    description:
      "Carbon monoxide — colourless, odourless gas from incomplete combustion. Reduces blood oxygen capacity.",
  },
];

// ---------------------------------------------------------------------------
// Sub-components
// ---------------------------------------------------------------------------

function LoadingSpinner() {
  return (
    <div className="loading-overlay" role="status" aria-live="polite">
      <div className="spinner" />
      <span>Fetching data…</span>
    </div>
  );
}

function ErrorBanner({ message, onDismiss }: { message: string; onDismiss: () => void }) {
  return (
    <div className="error-banner" role="alert">
      <span>{message}</span>
      <button onClick={onDismiss} aria-label="Dismiss error">✕</button>
    </div>
  );
}

function AqiBadge({ aqi, label }: { aqi: number; label: string }) {
  return (
    <span className="aqi-badge" style={{ backgroundColor: aqiColor(aqi) }}>
      AQI {aqi} — {label}
    </span>
  );
}

function Stat({ label, value, unit }: { label: string; value: string; unit?: string }) {
  return (
    <div className="stat">
      <span className="stat-label">{label}</span>
      <span className="stat-value">
        {value}
        {unit ? <small> {unit}</small> : null}
      </span>
    </div>
  );
}

/** Expandable drawer explaining what AQI is and all pollutants */
function AqiInfoDrawer({ onClose }: { onClose: () => void }) {
  return (
    <div className="aqi-drawer" role="dialog" aria-label="AQI information">
      <div className="drawer-header">
        <h2>What is AQI?</h2>
        <button className="remove-btn" onClick={onClose} aria-label="Close AQI info">✕</button>
      </div>
      <div className="drawer-body">
        <p className="drawer-intro">
          The <strong>Air Quality Index (AQI)</strong> is a standardised scale used by environmental
          agencies to communicate how clean or polluted the air is, and what health effects might
          concern you. It converts complex pollutant concentration data into a single number from
          <strong> 1 (Good) to 5 (Very Poor)</strong>.
        </p>

        <h3>AQI Scale</h3>
        <div className="aqi-scale">
          {AQI_INFO.map((row) => (
            <div key={row.index} className="aqi-scale-row">
              <span className="aqi-scale-dot" style={{ background: row.color }} />
              <div>
                <strong style={{ color: row.color }}>
                  {row.index} — {row.label}
                </strong>
                <p>{row.health}</p>
                <small>WHO guideline: {row.who}</small>
              </div>
            </div>
          ))}
        </div>

        <h3>Measured Pollutants</h3>
        <div className="pollutant-list">
          {POLLUTANT_INFO.map((p) => (
            <div key={p.key} className="pollutant-item">
              <span className="pollutant-name">{p.name}</span>
              <p>{p.description}</p>
            </div>
          ))}
        </div>

        <p className="drawer-source">
          Data provided by{" "}
          <a href="https://openweathermap.org/api/air-pollution" target="_blank" rel="noreferrer">
            OpenWeatherMap Air Pollution API
          </a>
          . Health guidelines from{" "}
          <a href="https://www.who.int/news-room/fact-sheets/detail/ambient-(outdoor)-air-quality-and-health" target="_blank" rel="noreferrer">
            WHO
          </a>
          .
        </p>
      </div>
    </div>
  );
}

function DataCard({ pin, onRemove }: { pin: Pin; onRemove: (id: string) => void }) {
  const { weather: w, airQuality: a } = pin;
  const iconUrl = `https://openweathermap.org/img/wn/${w.icon}@2x.png`;
  const aqiRow  = AQI_INFO.find((r) => r.index === a.aqi);

  return (
    <article className="data-card">
      <div className="card-header">
        <div>
          <h3>{w.city}{w.country ? `, ${w.country}` : ""}</h3>
          <p className="coords">{w.lat.toFixed(3)}°, {w.lon.toFixed(3)}°</p>
        </div>
        <button className="remove-btn" onClick={() => onRemove(pin.id)} aria-label={`Remove ${w.city}`}>
          ✕
        </button>
      </div>

      {/* Weather block */}
      <div className="card-weather">
        <img src={iconUrl} alt={w.description} width={60} height={60} />
        <div>
          <p className="temp" style={{ color: tempColor(w.temp) }}>{w.temp}°C</p>
          <p className="desc">{w.description}</p>
        </div>
      </div>

      <div className="card-grid">
        <Stat label="Feels like"  value={`${w.feelsLike}°C`} />
        <Stat label="Humidity"    value={`${w.humidity}%`} />
        <Stat label="Pressure"    value={`${w.pressure} hPa`} />
        <Stat label="Wind"        value={`${w.windSpeed} m/s`} />
        <Stat label="Clouds"      value={`${w.clouds}%`} />
        <Stat label="Visibility"  value={`${(w.visibility / 1000).toFixed(1)} km`} />
      </div>

      {/* AQI block with health context */}
      <div className="card-aqi">
        <AqiBadge aqi={a.aqi} label={a.aqiLabel} />
        {aqiRow && (
          <p className="aqi-health-note">{aqiRow.health}</p>
        )}
        <div className="pollutants">
          <Stat label="PM2.5" value={a.pm2_5.toFixed(1)} unit="µg/m³" />
          <Stat label="PM10"  value={a.pm10.toFixed(1)}  unit="µg/m³" />
          <Stat label="O₃"    value={a.o3.toFixed(1)}    unit="µg/m³" />
          <Stat label="NO₂"   value={a.no2.toFixed(1)}   unit="µg/m³" />
          <Stat label="SO₂"   value={a.so2.toFixed(1)}   unit="µg/m³" />
          <Stat label="CO"    value={a.co.toFixed(1)}    unit="µg/m³" />
        </div>
      </div>

      <p className="timestamp">
        Updated: {new Date(w.timestamp * 1000).toLocaleTimeString()}
      </p>
    </article>
  );
}

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------

export default function ClimateMap() {
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapRef          = useRef<MLMap | null>(null);
  const popupRef        = useRef<Popup | null>(null);

  const [pins, setPins]           = useState<Pin[]>([]);
  const pinsRef                   = useRef<Pin[]>([]);
  const [loading, setLoading]     = useState(false);
  const [error, setError]         = useState<string | null>(null);
  const [search, setSearch]       = useState("");
  const [mode, setMode]           = useState<DisplayMode>("both");
  const modeRef                   = useRef<DisplayMode>("both");
  const [showAqiInfo, setShowAqiInfo] = useState(false);

  // Keep refs in sync with state (used inside stable callbacks)
  useEffect(() => { pinsRef.current = pins; }, [pins]);
  useEffect(() => { modeRef.current = mode; }, [mode]);

  // ------------------------------------------------------------------
  // Build the GeoJSON FeatureCollection.
  //
  // IMPORTANT: MapLibre layer expressions (text-field, circle-color…)
  // are evaluated per-feature at render time using feature *properties*.
  // We cannot pass React state into them, so we pre-compute `color` and
  // `label` for the current mode and store them as GeoJSON properties.
  // When the mode changes, we call source.setData() with new features —
  // no need to recreate the layers.
  // ------------------------------------------------------------------
  function buildGeoJSON(pins: Pin[], mode: DisplayMode): FeatureCollection<Point, PinProps> {
    return {
      type: "FeatureCollection",
      features: pins.map((p): Feature<Point, PinProps> => ({
        type: "Feature",
        geometry: { type: "Point", coordinates: [p.lon, p.lat] },
        properties: {
          id:          p.id,
          color:       pinColor(p, mode),
          // Label shown inside the circle changes with the selected mode
          label:       pinLabel(p, mode),
          temp:        p.weather.temp,
          aqi:         p.airQuality.aqi,
          aqiLabel:    p.airQuality.aqiLabel,
          city:        p.weather.city,
          country:     p.weather.country,
          description: p.weather.description,
          icon:        p.weather.icon,
          pm2_5:       p.airQuality.pm2_5,
          pm10:        p.airQuality.pm10,
        },
      })),
    };
  }

  // Push the latest data to the map source without recreating layers
  const syncMapSource = useCallback((updatedPins: Pin[], updatedMode: DisplayMode) => {
    const map = mapRef.current;
    if (!map || !map.isStyleLoaded()) return;
    const source = map.getSource(SOURCE_ID) as GeoJSONSource | undefined;
    source?.setData(buildGeoJSON(updatedPins, updatedMode));
  }, []);

  // ------------------------------------------------------------------
  // Initialise MapLibre GL (once, client-only)
  // ------------------------------------------------------------------
  useEffect(() => {
    if (mapRef.current || !mapContainerRef.current) return;

    let isMounted = true;

    import("maplibre-gl").then((ml) => {
      if (!isMounted || !mapContainerRef.current) return;

      const map = new ml.Map({
        container: mapContainerRef.current,
        // OpenFreeMap — free vector tiles, no API key required
        style: "https://tiles.openfreemap.org/styles/liberty",
        center: [0, 20],
        zoom: 1.8,
        attributionControl: { compact: true },
      });

      // One reusable popup instance shared by all pins
      popupRef.current = new ml.Popup({
        closeButton: true,
        closeOnClick: false,
        maxWidth: "260px",
        className: "climate-popup",
      });

      map.on("load", () => {
        map.addSource(SOURCE_ID, {
          type: "geojson",
          data: buildGeoJSON([], modeRef.current),
        });

        // Filled circle — `color` property drives both fill and stroke
        map.addLayer({
          id: CIRCLE_LAYER,
          type: "circle",
          source: SOURCE_ID,
          paint: {
            "circle-color":        ["get", "color"],
            "circle-radius":       22,
            "circle-opacity":      0.55,
            "circle-stroke-color": ["get", "color"],
            "circle-stroke-width": 2,
          },
        });

        // Label inside the circle — driven by the `label` property.
        // `["literal", [...]]` is required for text-font arrays in MapLibre GL.
        map.addLayer({
          id: LABEL_LAYER,
          type: "symbol",
          source: SOURCE_ID,
          layout: {
            "text-field":            ["get", "label"],
            "text-font":             ["literal", ["Open Sans Semibold", "Arial Unicode MS Bold"]],
            "text-size":             12,
            "text-allow-overlap":    true,
            "text-ignore-placement": true,
          },
          paint: {
            "text-color":      "#ffffff",
            "text-halo-color": "rgba(0,0,0,0.65)",
            "text-halo-width": 1.5,
          },
        });

        // Click on a circle → show popup
        map.on("click", CIRCLE_LAYER, (e: MapLayerMouseEvent) => {
          const feature = e.features?.[0];
          if (!feature) return;
          const p = feature.properties as PinProps;
          const coords = (feature.geometry as Point).coordinates as [number, number];
          popupRef.current!.setLngLat(coords).setHTML(buildPopupHTML(p)).addTo(map);
        });

        map.on("mouseenter", CIRCLE_LAYER, () => { map.getCanvas().style.cursor = "pointer"; });
        map.on("mouseleave", CIRCLE_LAYER, () => { map.getCanvas().style.cursor = ""; });

        // Click on empty map area → fetch + add a pin
        map.on("click", (e: MapMouseEvent) => {
          const hit = map.queryRenderedFeatures(e.point, { layers: [CIRCLE_LAYER] });
          if (hit.length > 0) return;
          void handleAddPin(e.lngLat.lat, e.lngLat.lng);
        });
      });

      mapRef.current = map;
    });

    return () => {
      isMounted = false;
      mapRef.current?.remove();
      mapRef.current = null;
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ------------------------------------------------------------------
  // Re-sync map whenever mode changes (recomputes label + color per pin)
  // ------------------------------------------------------------------
  useEffect(() => {
    syncMapSource(pinsRef.current, mode);
  }, [mode, syncMapSource]);

  // ------------------------------------------------------------------
  // Add a pin: fetch climate data → update state → sync map source
  // ------------------------------------------------------------------
  const handleAddPin = useCallback(async (lat: number, lon: number) => {
    setLoading(true);
    setError(null);
    try {
      const { weather, airQuality } = await fetchClimateData(lat, lon);
      const id = `${lat.toFixed(4)},${lon.toFixed(4)}`;

      setPins((prev) => {
        // Replace existing pin at same coordinates (de-duplicate)
        const filtered = prev.filter((p) => p.id !== id);
        const next = [...filtered, { id, lat, lon, weather, airQuality }];
        requestAnimationFrame(() => syncMapSource(next, modeRef.current));
        return next;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "An unknown error occurred");
    } finally {
      setLoading(false);
    }
  }, [syncMapSource]);

  // ------------------------------------------------------------------
  // Search: geocode → fly to → add pin
  // ------------------------------------------------------------------
  const handleSearch = useCallback(async (e: React.FormEvent) => {
    e.preventDefault();
    if (!search.trim() || !mapRef.current) return;

    setLoading(true);
    setError(null);
    try {
      const results = await geocode(search.trim());
      if (!results.length) {
        setError(`No location found for "${search}"`);
        return;
      }
      const { lat, lon } = results[0];
      mapRef.current.flyTo({ center: [lon, lat], zoom: 10, speed: 1.4 });
      await handleAddPin(lat, lon);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Search failed");
    } finally {
      setLoading(false);
    }
  }, [search, handleAddPin]);

  // ------------------------------------------------------------------
  // Remove a single pin
  // ------------------------------------------------------------------
  const removePin = useCallback((id: string) => {
    setPins((prev) => {
      const next = prev.filter((p) => p.id !== id);
      requestAnimationFrame(() => syncMapSource(next, modeRef.current));
      return next;
    });
  }, [syncMapSource]);

  // ------------------------------------------------------------------
  // Clear all pins
  // ------------------------------------------------------------------
  const clearAll = useCallback(() => {
    popupRef.current?.remove();
    setPins([]);
    requestAnimationFrame(() => syncMapSource([], modeRef.current));
  }, [syncMapSource]);

  // ------------------------------------------------------------------
  // Render
  // ------------------------------------------------------------------
  return (
    <div className="dashboard">
      {/* ---- Toolbar ---- */}
      <header className="toolbar">
        <div className="brand">
          <span className="brand-icon">🌍</span>
          <h1>Climate Dashboard</h1>
        </div>

        <form className="search-form" onSubmit={handleSearch}>
          <input
            type="search"
            placeholder="Search city or location…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Location search"
          />
          <button type="submit" disabled={loading}>Search</button>
        </form>

        <div className="mode-selector" role="group" aria-label="Colour mode">
          {(["both", "weather", "aqi"] as DisplayMode[]).map((m) => (
            <button
              key={m}
              className={`mode-btn ${mode === m ? "active" : ""}`}
              onClick={() => setMode(m)}
              title={
                m === "weather"
                  ? "Colour circles by temperature"
                  : m === "aqi"
                  ? "Colour circles by Air Quality Index"
                  : "Colour circles by AQI, label by temperature"
              }
            >
              {m === "both" ? "Both" : m === "weather" ? "🌡 Temp" : "💨 AQI"}
            </button>
          ))}
        </div>

        {/* AQI info button */}
        <button
          className="info-btn"
          onClick={() => setShowAqiInfo(true)}
          aria-label="Learn about AQI"
          title="What is AQI?"
        >
          ℹ︎ AQI Guide
        </button>
      </header>

      {/* ---- Status messages ---- */}
      {error   && <ErrorBanner message={error} onDismiss={() => setError(null)} />}
      {loading && <LoadingSpinner />}

      {/* ---- AQI Info Drawer ---- */}
      {showAqiInfo && (
        <div className="drawer-overlay" onClick={() => setShowAqiInfo(false)}>
          <div onClick={(e) => e.stopPropagation()}>
            <AqiInfoDrawer onClose={() => setShowAqiInfo(false)} />
          </div>
        </div>
      )}

      {/* ---- Main layout ---- */}
      <div className="main-layout">
        <div ref={mapContainerRef} className="map-container" />

        {pins.length > 0 && (
          <aside className="side-panel" aria-label="Pinned locations">
            <div className="panel-header">
              <h2>Pinned Locations</h2>
              <button className="clear-all" onClick={clearAll}>Clear all</button>
            </div>
            <div className="cards-list">
              {[...pins].reverse().map((pin) => (
                <DataCard key={pin.id} pin={pin} onRemove={removePin} />
              ))}
            </div>
          </aside>
        )}
      </div>

      {/* ---- Legend ---- */}
      <footer className="legend">
        <div className="legend-section">
          <strong>AQI</strong>
          {AQI_INFO.map(({ index, label, color }) => (
            <span key={index} className="legend-item">
              <span className="legend-dot" style={{ backgroundColor: color }} />
              {label}
            </span>
          ))}
        </div>

        <div className="legend-section">
          <strong>Temp</strong>
          {[
            [-10, "Freezing"],
            [5,   "Cold"],
            [15,  "Mild"],
            [25,  "Warm"],
            [35,  "Hot"],
          ].map(([t, label]) => (
            <span key={t} className="legend-item">
              <span className="legend-dot" style={{ backgroundColor: tempColor(Number(t)) }} />
              {label}
            </span>
          ))}
        </div>

        <p className="tip">Click anywhere on the map to pin a location.</p>
      </footer>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Pure helpers (no hooks — safe to call outside the component)
// ---------------------------------------------------------------------------

/** Determine circle fill colour based on the selected display mode */
function pinColor(pin: Pick<Pin, "weather" | "airQuality">, mode: DisplayMode): string {
  if (mode === "weather") return tempColor(pin.weather.temp);
  return aqiColor(pin.airQuality.aqi); // "aqi" and "both" use AQI colour
}

/**
 * Determine the text label shown inside the circle.
 * - weather mode → temperature ("16°")
 * - aqi mode     → AQI index  ("AQI 3")
 * - both mode    → temperature (AQI colour conveys air quality visually)
 */
function pinLabel(pin: Pick<Pin, "weather" | "airQuality">, mode: DisplayMode): string {
  if (mode === "aqi") return `AQI ${pin.airQuality.aqi}`;
  return `${pin.weather.temp}°`;
}

/** HTML string for the MapLibre popup (no JSX — plain string) */
function buildPopupHTML(p: PinProps): string {
  const iconUrl = `https://openweathermap.org/img/wn/${p.icon}@2x.png`;
  const aqiRow  = AQI_INFO.find((r) => r.index === p.aqi);
  return `
    <div class="popup-content">
      <strong>${p.city}${p.country ? `, ${p.country}` : ""}</strong>
      <div class="popup-row">
        <img src="${iconUrl}" width="40" height="40" alt="${p.description}" />
        <span style="font-size:1.2rem;font-weight:700;color:${tempColor(p.temp)}">${p.temp}°C</span>
        <span class="popup-desc">${p.description}</span>
      </div>
      <span class="popup-aqi" style="background:${aqiColor(p.aqi)}">
        AQI ${p.aqi} — ${p.aqiLabel}
      </span>
      ${aqiRow ? `<small class="popup-health">${aqiRow.health}</small>` : ""}
      <small>PM2.5 ${p.pm2_5.toFixed(1)} · PM10 ${p.pm10.toFixed(1)} µg/m³</small>
    </div>
  `;
}
