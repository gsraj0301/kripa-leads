import { z } from "zod";

export const BBoxSchema = z.object({
  lon1: z.number().finite(),
  lat1: z.number().finite(),
  lon2: z.number().finite(),
  lat2: z.number().finite(),
});
export type BBox = z.infer<typeof BBoxSchema>;

const PositionSchema = z.tuple([z.number().finite(), z.number().finite()]).rest(z.number().finite());
const LinearRingSchema = z.array(PositionSchema).min(4);

export const PolygonGeometrySchema = z.object({
  type: z.literal("Polygon"),
  coordinates: z.array(LinearRingSchema).min(1),
});

export const MultiPolygonGeometrySchema = z.object({
  type: z.literal("MultiPolygon"),
  coordinates: z.array(z.array(LinearRingSchema).min(1)).min(1),
});

export const BoundaryGeometrySchema = z.discriminatedUnion("type", [
  PolygonGeometrySchema,
  MultiPolygonGeometrySchema,
]);
export type BoundaryGeometry = z.infer<typeof BoundaryGeometrySchema>;

export const BoundarySchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("bbox"),
    source: z.enum(["geocode", "boundaries_api", "manual"]),
    placeId: z.string().min(1).nullable().default(null),
    label: z.string().min(1).nullable().default(null),
    bbox: BBoxSchema,
  }),
  z.object({
    kind: z.literal("polygon"),
    source: z.enum(["geocode", "boundaries_api", "manual"]),
    placeId: z.string().min(1).nullable().default(null),
    label: z.string().min(1).nullable().default(null),
    geometry: BoundaryGeometrySchema,
  }),
]);
export type Boundary = z.infer<typeof BoundarySchema>;

export function normalizeBBox(value: unknown): BBox | null {
  if (Array.isArray(value) && value.length >= 4) {
    return normalizeBBox({ lon1: value[0], lat1: value[1], lon2: value[2], lat2: value[3] });
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const lon1 = num(v.lon1); const lat1 = num(v.lat1);
  const lon2 = num(v.lon2); const lat2 = num(v.lat2);
  if (lon1 === null || lat1 === null || lon2 === null || lat2 === null) return null;
  if (Math.abs(lat1) > 90 || Math.abs(lat2) > 90 || Math.abs(lon1) > 180 || Math.abs(lon2) > 180) {
    return null;
  }
  return {
    lon1: Math.min(lon1, lon2),
    lat1: Math.min(lat1, lat2),
    lon2: Math.max(lon1, lon2),
    lat2: Math.max(lat1, lat2),
  };
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function boundaryFromBbox(placeId: string | null, bbox: BBox | null, source: Boundary["source"] = "geocode", label: string | null = null): Boundary | null {
  if (!bbox) return null;
  return { kind: "bbox", source, placeId, label, bbox };
}

export function boundaryFromGeocodeCandidate(candidate: {
  placeId: string;
  label?: string | null;
  bbox?: BBox | null;
  geometry?: unknown;
}): Boundary | null {
  const polygon = BoundarySchema.safeParse({
    kind: "polygon",
    source: "geocode",
    placeId: candidate.placeId,
    label: candidate.label ?? null,
    geometry: candidate.geometry,
  });
  if (polygon.success) return polygon.data;
  return boundaryFromBbox(candidate.placeId, normalizeBBox(candidate.bbox), "geocode", candidate.label ?? null);
}

export function pointInBBox(lat: number, lon: number, bbox: BBox): boolean {
  return lat >= bbox.lat1 && lat <= bbox.lat2 && lon >= bbox.lon1 && lon <= bbox.lon2;
}

function pointOnSegment(lat: number, lon: number, lat1: number, lon1: number, lat2: number, lon2: number): boolean {
  const cross = (lon - lon1) * (lat2 - lat1) - (lat - lat1) * (lon2 - lon1);
  if (Math.abs(cross) > 1e-10) return false;
  return lon >= Math.min(lon1, lon2) - 1e-10 && lon <= Math.max(lon1, lon2) + 1e-10 && lat >= Math.min(lat1, lat2) - 1e-10 && lat <= Math.max(lat1, lat2) + 1e-10;
}

function pointInRing(lat: number, lon: number, ring: readonly (readonly number[])[]): boolean {
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const pI = ring[i]; const pJ = ring[j];
    if (!pI || !pJ) continue;
    const lonI = pI[0]; const latI = pI[1]; const lonJ = pJ[0]; const latJ = pJ[1];
    if (lonI===undefined||latI===undefined||lonJ===undefined||latJ===undefined) continue;
    if (pointOnSegment(lat, lon, latI, lonI, latJ, lonJ)) return true;
  }
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const pI = ring[i]; const pJ = ring[j];
    if (!pI || !pJ) continue;
    const yi = pI[1]; const xi = pI[0]; const yj = pJ[1]; const xj = pJ[0];
    if (yi===undefined||xi===undefined||yj===undefined||xj===undefined) continue;
    const intersects = (yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / ((yj - yi) || Number.EPSILON) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

function pointInPolygon(lat: number, lon: number, coordinates: readonly (readonly (readonly number[])[])[]): boolean {
  if (coordinates.length === 0) return false;
  const [outer, ...holes] = coordinates;
  if (!outer || !pointInRing(lat, lon, outer)) return false;
  for (const hole of holes) {
    if (pointInRing(lat, lon, hole)) return false;
  }
  return true;
}

export function pointInGeometry(lat: number, lon: number, geometry: BoundaryGeometry): boolean {
  if (geometry.type === "Polygon") return pointInPolygon(lat, lon, geometry.coordinates);
  return geometry.coordinates.some((polygon) => pointInPolygon(lat, lon, polygon));
}

export function geographyForPoint(
  lat: number | null | undefined,
  lon: number | null | undefined,
  boundary: Boundary | null | undefined,
): "in" | "outside" | "unknown" {
  if (!boundary) return "unknown";
  if (typeof lat !== "number" || !Number.isFinite(lat) || Math.abs(lat) > 90) return "unknown";
  if (typeof lon !== "number" || !Number.isFinite(lon) || Math.abs(lon) > 180) return "unknown";
  try {
    if (boundary.kind === "bbox") return pointInBBox(lat, lon, boundary.bbox) ? "in" : "outside";
    return pointInGeometry(lat, lon, boundary.geometry) ? "in" : "outside";
  } catch {
    return "unknown";
  }
}

export interface BoundaryPartition<T> {
  inside: T[];
  outside: T[];
}

export function partitionByBoundary<T extends { latitude: number | null; longitude: number | null }>(
  items: Iterable<T>,
  boundary: Boundary | null,
): BoundaryPartition<T> {
  const inside: T[] = [];
  const outside: T[] = [];
  for (const item of items) {
    const geography = geographyForPoint(item.latitude, item.longitude, boundary);
    if (geography === "outside") outside.push(item);
    else inside.push(item);
  }
  return { inside, outside };
}
