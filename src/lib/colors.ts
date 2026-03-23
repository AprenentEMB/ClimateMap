/**
 * Color utilities for AQI and temperature visualisation on the map.
 */

/** AQI index (1–5) → hex color following WHO/OpenWeather convention */
export function aqiColor(aqi: number): string {
  const palette: Record<number, string> = {
    1: "#00e400", // Good       — green
    2: "#ffff00", // Fair       — yellow
    3: "#ff7e00", // Moderate   — orange
    4: "#ff0000", // Poor       — red
    5: "#8f3f97", // Very Poor  — purple
  };
  return palette[aqi] ?? "#cccccc";
}

/** Temperature (°C) → hex color on a blue→green→red gradient */
export function tempColor(temp: number): string {
  if (temp <= 0)  return "#0047ab"; // freezing — cobalt blue
  if (temp <= 10) return "#00bfff"; // cold     — sky blue
  if (temp <= 20) return "#00cc44"; // mild     — green
  if (temp <= 30) return "#ffaa00"; // warm     — amber
  return "#ff2200";                  // hot      — red
}
