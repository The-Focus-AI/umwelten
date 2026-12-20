import { z } from "zod";

const placeSchema = z.object({
  name: z.string(),
  country_code: z.string().optional(),
  latitude: z.number(),
  longitude: z.number(),
});
const forecast = z.object({
  current: z.object({
    time: z.string(),
    temperature_2m: z.number(),
    apparent_temperature: z.number(),
    relative_humidity_2m: z.number(),
    weather_code: z.number(),
    wind_speed_10m: z.number(),
  }),
  hourly: z.object({
    time: z.array(z.string()),
    temperature_2m: z.array(z.number()),
  }),
});

export async function cityWeather(city: string) {
  const geo = await fetch(
    `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=en&format=json`,
    { signal: AbortSignal.timeout(3500) },
  );
  if (!geo.ok) throw new Error(`Geocoding HTTP ${geo.status}`);
  const place = z
    .object({ results: z.array(placeSchema).optional() })
    .parse(await geo.json()).results?.[0];
  if (!place) throw new Error(`No location match for ${city}`);
  const response = await fetch(
    `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m&hourly=temperature_2m&temperature_unit=fahrenheit&wind_speed_unit=mph&forecast_days=1&timezone=auto`,
    { signal: AbortSignal.timeout(3500) },
  );
  if (!response.ok) throw new Error(`Forecast HTTP ${response.status}`);
  return { place, wx: forecast.parse(await response.json()) };
}
