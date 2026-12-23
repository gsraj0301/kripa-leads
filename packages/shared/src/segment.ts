import { z } from "zod";

export const SoloPolicySchema = z.enum(["off", "cap", "exclude"]);
export const GEOAPIFY_CATEGORY_PATTERN = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)*$/;
export const SEGMENT_ID_PATTERN = /^[a-z][a-z0-9_]*$/;

export const SegmentSchema = z.object({
  id: z.string().regex(SEGMENT_ID_PATTERN, "Segment ids are lower_snake_case"),
  label: z.string().min(1),
  buyer: z.string().min(1),
  enabled: z.boolean(),
  categories: z
    .array(
      z
        .string()
        .trim()
        .regex(
          GEOAPIFY_CATEGORY_PATTERN,
          "Use Geoapify category keys such as commercial.trade or office.it",
        ),
    )
    .min(1),
  tags: z.array(z.string().min(1)),
  tagDefinitions: z.record(z.string(), z.string()).default({}),
  tagLabels: z.record(z.string(), z.string()).default({}),
  tagBenefits: z.record(z.string(), z.string()).default({}),
  tagStrength: z.record(z.string(), z.enum(["strong", "weak"])).default({}),
  pageRestrictedTags: z.array(z.string().min(1)).default([]),
  tenureTag: z.string().min(1).optional(),
  soloPolicy: SoloPolicySchema,
  soloCap: z.number().int().min(0).max(100).default(50),
  fitFloor: z.number().int().min(0).max(100),
});

export type Segment = z.infer<typeof SegmentSchema>;

export function isValidGeoapifyCategory(value: string): boolean {
  return GEOAPIFY_CATEGORY_PATTERN.test(value.trim());
}

export function normalizeGeoapifyCategories(values: string[]): string[] {
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const raw of values) {
    const value = raw.trim().toLowerCase();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    normalized.push(value);
  }
  return normalized;
}

export function parseGeoapifyCategoryInput(raw: string): string[] {
  return normalizeGeoapifyCategories(raw.split(/[\s,]+/));
}

export function slugifySegmentId(label: string): string {
  const slug = label
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48)
    .replace(/_+$/g, "");
  if (!slug) return "business_type";
  return SEGMENT_ID_PATTERN.test(slug) ? slug : `type_${slug}`;
}

export function uniqueSegmentId(label: string, existingIds: Iterable<string>): string {
  const taken = new Set(existingIds);
  const base = slugifySegmentId(label);
  if (!taken.has(base)) return base;
  let suffix = 2;
  while (taken.has(`${base}_${suffix}`)) suffix += 1;
  return `${base}_${suffix}`;
}
