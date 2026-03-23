/**
 * OpenWeatherMap API client
 * Wraps the Current Weather, Air Pollution, and Geocoding endpoints.
 * All public functions throw on network / API errors so callers can handle them.
 */

const BASE = "https://api.openweathermap.org";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface GeoResult {
  name: string;
  lat: number;
  lon: number;
  country: string;
  state?: string;
}

export interface WeatherData {
  city: string;
  country: string;
  lat: number;
  lon: number;
  temp: number;         // °C
  feelsLike: number;    // °C
  humidity: number;     // %
  pressure: number;     // hPa
  windSpeed: number;    // m/s
  windDeg: number;      // degrees
  visibility: number;   // metres
  description: string;
  icon: string;
  clouds: number;       // %
  timestamp: number;    // Unix UTC
}

export interface AirQualityData {
  lat: number;
  lon: number;
  aqi: number;          // 1–5 (Good → Very Poor)
  aqiLabel: string;
  co: number;           // µg/m³
  no: number;
  no2: number;
  o3: number;
  so2: number;
  pm2_5: number;
  pm10: number;
  nh3: number;
  timestamp: number;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function apiKey(): string {
  const key = import.meta.env.PUBLIC_OPENWEATHER_API_KEY;
  if (!key || key === "your_api_key_here") {
    throw new Error(
      "PUBLIC_OPENWEATHER_API_KEY is not set. Copy .env.example to .env and add your key."
    );
  }
  return key;
}

async function get<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`OpenWeather API error ${res.status}: ${body}`);
  }
  return res.json() as Promise<T>;
}

const AQI_LABELS: Record<number, string> = {
  1: "Good",
  2: "Fair",
  3: "Moderate",
  4: "Poor",
  5: "Very Poor",
};

// ---------------------------------------------------------------------------
// Geocoding — convert a city name to lat/lon
// ---------------------------------------------------------------------------

export async function geocode(city: string): Promise<GeoResult[]> {
  const key = apiKey();
  const url = `${BASE}/geo/1.0/direct?q=${encodeURIComponent(city)}&limit=5&appid=${key}`;
  return get<GeoResult[]>(url);
}

// ---------------------------------------------------------------------------
// Current weather
// ---------------------------------------------------------------------------

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function parseWeather(raw: any, lat: number, lon: number): WeatherData {
  return {
    city: raw.name ?? "Unknown",
    country: raw.sys?.country ?? "",
    lat,
    lon,
    temp: Math.round(raw.main.temp),
    feelsLike: Math.round(raw.main.feels_like),
    humidity: raw.main.humidity,
    pressure: raw.main.pressure,
    windSpeed: raw.wind?.speed ?? 0,
    windDeg: raw.wind?.deg ?? 0,
    visibility: raw.visibility ?? 0,
    description: raw.weather?.[0]?.description ?? "",
    icon: raw.weather?.[0]?.icon ?? "",
    clouds: raw.clouds?.all ?? 0,
    timestamp: raw.dt,
  };
}

export async function fetchWeather(lat: number, lon: number): Promise<WeatherData> {
  const key = apiKey();
  const url = `${BASE}/data/2.5/weather?lat=${lat}&lon=${lon}&units=metric&appid=${key}`;
  const raw = await get<Record<string, unknown>>(url);
  return parseWeather(raw, lat, lon);
}

// ---------------------------------------------------------------------------
// Air quality
// ---------------------------------------------------------------------------

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function parseAirQuality(raw: any, lat: number, lon: number): AirQualityData {
  const item = raw.list?.[0];
  const aqi: number = item?.main?.aqi ?? 1;
  const c = item?.components ?? {};
  return {
    lat,
    lon,
    aqi,
    aqiLabel: AQI_LABELS[aqi] ?? "Unknown",
    co: c.co ?? 0,
    no: c.no ?? 0,
    no2: c.no2 ?? 0,
    o3: c.o3 ?? 0,
    so2: c.so2 ?? 0,
    pm2_5: c.pm2_5 ?? 0,
    pm10: c.pm10 ?? 0,
    nh3: c.nh3 ?? 0,
    timestamp: item?.dt ?? 0,
  };
}

export async function fetchAirQuality(lat: number, lon: number): Promise<AirQualityData> {
  const key = apiKey();
  const url = `${BASE}/data/2.5/air_pollution?lat=${lat}&lon=${lon}&appid=${key}`;
  const raw = await get<Record<string, unknown>>(url);
  return parseAirQuality(raw, lat, lon);
}

// ---------------------------------------------------------------------------
// Combined fetch — weather + air quality in parallel
// ---------------------------------------------------------------------------

export async function fetchClimateData(lat: number, lon: number) {
  const [weather, airQuality] = await Promise.all([
    fetchWeather(lat, lon),
    fetchAirQuality(lat, lon),
  ]);
  return { weather, airQuality };
}
