import { z } from "zod";
import { IsoDateSchema } from "./common";
import {
  QualificationConfigSchema,
  QUALIFICATION_DEFAULTS,
} from "./qualification";
import {
  SegmentSchema,
  normalizeGeoapifyCategories,
  uniqueSegmentId,
  type Segment,
} from "./segment";

export const RetentionSchema = z.object({
  deliveriesMonths: z.number().int().positive().nullable(),
  rejectedProspectsMonths: z.number().int().positive(),
  enrichmentTextMonths: z.number().int().positive(),
  rawProviderPayloadDays: z.number().int().positive(),
  eventsMonths: z.number().int().positive(),
  runMetadataMonths: z.number().int().positive(),
});

export const EnterpriseFilterSchema = z.object({
  enabled: z.boolean().default(true),
  brands: z.array(z.string().min(1)).default([]),
  operators: z.array(z.string().min(1)).default([]),
});

export type EnterpriseFilter = z.infer<typeof EnterpriseFilterSchema>;

export const ENTERPRISE_FILTER_DEFAULTS: EnterpriseFilter = {
  enabled: true,
  brands: [
    "decathlon",
    "firstcry",
    "tata",
    "taneira",
    "royal enfield",
    "oneplus",
    "ashok leyland",
    "trimble",
    "beta cae",
  ],
  operators: ["brainbees solutions limited"],
};

export const DiscoveryConfigSchema = z.object({
  maxResultsPerCategory: z.number().int().min(1).max(500).default(120),
  minIntervalMs: z.number().int().min(0).max(5_000).default(300),
  dailyCreditBudget: z.number().int().positive().default(3_000),
  boundaryCreditReserve: z.number().int().min(0).max(50).default(12),
  defaultCountryCode: z
    .string()
    .regex(/^[a-z]{2}$/, "Use a lowercase ISO country code")
    .nullable()
    .default("in"),
  enterpriseFilter: EnterpriseFilterSchema.default(ENTERPRISE_FILTER_DEFAULTS),
});

export type DiscoveryConfig = z.infer<typeof DiscoveryConfigSchema>;

export const DISCOVERY_DEFAULTS: DiscoveryConfig = {
  maxResultsPerCategory: 120,
  minIntervalMs: 300,
  dailyCreditBudget: 3_000,
  boundaryCreditReserve: 12,
  defaultCountryCode: "in",
  enterpriseFilter: ENTERPRISE_FILTER_DEFAULTS,
};

export const EnrichmentConfigSchema = z.object({
  maxPagesPerProspect: z.number().int().min(1).max(5),
  pageTimeoutMs: z.number().int().min(1_000).max(30_000),
  prospectBudgetMs: z.number().int().min(5_000).max(120_000),
  maxConcurrency: z.number().int().min(1).max(10),
  maxRedirects: z.number().int().min(0).max(10),
  maxHtmlBytes: z.number().int().min(10_000).max(2_000_000),
  totalTextChars: z.number().int().min(400).max(200_000),
  minUsableTextChars: z.number().int().min(100).max(5_000),
  respectRobots: z.boolean(),
  robotsCacheTtlSeconds: z.number().int().min(0).max(604_800),
  userAgent: z.string().min(5).max(200),
});

export type EnrichmentConfig = z.infer<typeof EnrichmentConfigSchema>;

export const ENRICHMENT_DEFAULTS: EnrichmentConfig = {
  maxPagesPerProspect: 3,
  pageTimeoutMs: 10_000,
  prospectBudgetMs: 60_000,
  maxConcurrency: 4,
  maxRedirects: 5,
  maxHtmlBytes: 750_000,
  totalTextChars: 30_000,
  minUsableTextChars: 400,
  respectRobots: true,
  robotsCacheTtlSeconds: 86_400,
  userAgent: "KripaLeadsBot/0.1 (+https://leads.kripa.tech)",
};

export const PageBudgetsSchema = z.object({
  home: z.number().int().min(0).max(5_000),
  about: z.number().int().min(0).max(5_000),
  team: z.number().int().min(0).max(5_000),
  contact: z.number().int().min(0).max(5_000),
  other: z.number().int().min(0).max(5_000),
});

export type PageBudgets = z.infer<typeof PageBudgetsSchema>;

export const PAGE_BUDGETS_DEFAULTS: PageBudgets = {
  home: 1_000,
  about: 1_200,
  team: 800,
  contact: 800,
  other: 400,
};

export const ExtractionConfigSchema = z.object({
  enabled: z.boolean().default(true),
  model: z.string().min(1).max(120).default("openai/gpt-oss-120b"),
  maxInputChars: z.number().int().min(500).max(6_000).default(3_000),
  pageBudgets: PageBudgetsSchema.default(PAGE_BUDGETS_DEFAULTS),
  maxOutputTokens: z.number().int().min(100).max(2_000).default(800),
  temperature: z.number().min(0).max(1).default(0),
  reasoningEffort: z.enum(["low", "medium", "high"]).default("low"),
  timeoutMs: z.number().int().min(1_000).max(120_000).default(30_000),
  maxRetries: z.number().int().min(0).max(5).default(2),
  minIntervalMs: z.number().int().min(0).max(60_000).default(10_000),
  dailyTokenBudget: z.number().int().positive().default(200_000),
  runTokenBudget: z.number().int().positive().default(140_000),
  estimatedTokensPerProspect: z.number().int().min(100).default(1_300),
}).superRefine((config, ctx) => {
  if (config.runTokenBudget < config.estimatedTokensPerProspect) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "runTokenBudget must cover at least one estimated prospect call",
    });
  }
  if (config.dailyTokenBudget < config.estimatedTokensPerProspect) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "dailyTokenBudget must cover at least one estimated prospect call",
    });
  }
});

export type ExtractionConfig = z.infer<typeof ExtractionConfigSchema>;

export const EXTRACTION_DEFAULTS: ExtractionConfig = {
  enabled: true,
  model: "openai/gpt-oss-120b",
  maxInputChars: 3_000,
  pageBudgets: PAGE_BUDGETS_DEFAULTS,
  maxOutputTokens: 800,
  temperature: 0,
  reasoningEffort: "low",
  timeoutMs: 30_000,
  maxRetries: 2,
  minIntervalMs: 10_000,
  dailyTokenBudget: 200_000,
  runTokenBudget: 140_000,
  estimatedTokensPerProspect: 1_300,
};

export const DemoConfigSchema = z.object({
  enabled: z.boolean().default(true),
  maxCategories: z.number().int().min(1).max(10),
  maxPlaceDetails: z.number().int().min(1).max(50),
  maxWebsites: z.number().int().min(1).max(20),
  maxExtractions: z.number().int().min(1).max(20),
  maxPagesPerProspect: z.number().int().min(1).max(5),
  maxRedirects: z.number().int().min(0).max(5),
  externalSubrequestBudget: z.number().int().min(10).max(100),
});

export type DemoConfig = z.infer<typeof DemoConfigSchema>;

export const DEMO_DEFAULTS: DemoConfig = {
  enabled: true,
  maxCategories: 2,
  maxPlaceDetails: 5,
  maxWebsites: 5,
  maxExtractions: 4,
  maxPagesPerProspect: 2,
  maxRedirects: 1,
  externalSubrequestBudget: 45,
};

export const FullConfigSchema = z.object({
  enabled: z.boolean().default(false),
  externalSubrequestBudget: z.number().int().min(10).max(10_000).default(9_500),
});

export type FullConfig = z.infer<typeof FullConfigSchema>;

export const FULL_DEFAULTS: FullConfig = {
  enabled: false,
  externalSubrequestBudget: 9_500,
};

export const ScoreThresholdsSchema = z.object({
  low: z.number().int().min(0).max(100),
  medium: z.number().int().min(0).max(100),
  high: z.number().int().min(0).max(100),
});

export const ScoringBandsSchema = z
  .object({
    fit: ScoreThresholdsSchema,
    contactability: ScoreThresholdsSchema,
  })
  .superRefine((bands, ctx) => {
    for (const key of ["fit", "contactability"] as const) {
      const band = bands[key];
      if (!(band.low < band.medium && band.medium < band.high)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${key} band thresholds must increase: low < medium < high`,
        });
      }
    }
  });

export const PublicSectorSchema = z.object({
  excludedSuffixes: z.array(z.string().min(1)).default(["gov.in", "nic.in", "gov"]),
  flagSuffixes: z.array(z.string().min(1)).default(["ac.in", "edu.in"]),
  flagNameKeywords: z.array(z.string().min(1)).default(["Railways", "Ministry", "Municipal Corporation", "Government of"]),
  flagPoints: z.number().int().min(0).default(15),
});

export type PublicSector = z.infer<typeof PublicSectorSchema>;

export const LargeGroupSchema = z.object({
  tagId: z.string().min(1).default("large_group"),
  points: z.number().int().min(0).default(15),
});

export type LargeGroup = z.infer<typeof LargeGroupSchema>;

export const ConfidenceWeightsSchema = z.object({
  evidenceShare: z.number().int().min(0).max(100).default(60),
  verifiedTags: z.number().int().min(0).max(100).default(25),
  pagesFetched: z.number().int().min(0).max(100).default(15),
});

export type ConfidenceWeights = z.infer<typeof ConfidenceWeightsSchema>;

export const ConfidenceTargetsSchema = z.object({
  verifiedTags: z.number().int().min(1).max(10).default(3),
  pagesFetched: z.number().int().min(1).max(10).default(2),
});

export type ConfidenceTargets = z.infer<typeof ConfidenceTargetsSchema>;

export const ConfidenceThresholdsSchema = z.object({
  high: z.number().int().min(0).max(100).default(80),
  medium: z.number().int().min(0).max(100).default(50),
});

export type ConfidenceThresholds = z.infer<typeof ConfidenceThresholdsSchema>;

export const ConfidenceConfigSchema = z.object({
  enabled: z.boolean().default(false),
  weights: ConfidenceWeightsSchema.default({
    evidenceShare: 60,
    verifiedTags: 25,
    pagesFetched: 15,
  }),
  targets: ConfidenceTargetsSchema.default({
    verifiedTags: 3,
    pagesFetched: 2,
  }),
  thresholds: ConfidenceThresholdsSchema.default({
    high: 80,
    medium: 50,
  }),
});

export type ConfidenceConfig = z.infer<typeof ConfidenceConfigSchema>;

export const ScoringConfigSchema = z.object({
  bands: ScoringBandsSchema.default({
    fit: { low: 40, medium: 60, high: 80 },
    contactability: { low: 20, medium: 40, high: 70 },
  }),
  manualResearchBelowContactability: z.number().int().min(0).max(100).default(40),
  roleEmailPrefixes: z
    .array(z.string().min(1))
    .default([
      "info",
      "sales",
      "contact",
      "support",
      "admin",
      "hello",
      "enquiry",
      "enquiries",
      "hr",
      "careers",
      "office",
      "accounts",
      "team",
    ]),
  publicSector: PublicSectorSchema.default({
    excludedSuffixes: ["gov.in", "nic.in", "gov"],
    flagSuffixes: ["ac.in", "edu.in"],
    flagNameKeywords: ["Railways", "Ministry", "Municipal Corporation", "Government of"],
    flagPoints: 15,
  }),
  largeGroup: LargeGroupSchema.default({ tagId: "large_group", points: 15 }),
  confidence: ConfidenceConfigSchema.default({
    enabled: false,
    weights: { evidenceShare: 60, verifiedTags: 25, pagesFetched: 15 },
    targets: { verifiedTags: 3, pagesFetched: 2 },
    thresholds: { high: 80, medium: 50 },
  }),
});

export type ScoringConfig = z.infer<typeof ScoringConfigSchema>;
export type ScoringBands = z.infer<typeof ScoringBandsSchema>;

export const ExportConfigSchema = z.object({
  enabled: z.boolean().default(false),
});

export type ExportConfig = z.infer<typeof ExportConfigSchema>;

export const EXPORT_DEFAULTS: ExportConfig = {
  enabled: false,
};

export const BandLabelsSchema = z.object({
  below_floor: z.string().optional(),
  low: z.string(),
  medium: z.string(),
  high: z.string(),
});

export const ContactabilityBandLabelsSchema = z.object({
  none: z.string().optional(),
  low: z.string(),
  medium: z.string(),
  high: z.string(),
});

export const NarrativeConfigSchema = z.object({
  fitBandLabels: BandLabelsSchema.default({
    below_floor: "Below the bar",
    low: "Worth a look",
    medium: "Good fit",
    high: "Strong fit",
  }),
  contactabilityBandLabels: ContactabilityBandLabelsSchema.default({
    none: "No usable contact",
    low: "Hard to reach",
    medium: "Reachable",
    high: "Easy to reach",
  }),
});

export type NarrativeConfig = z.infer<typeof NarrativeConfigSchema>;

export const NARRATIVE_DEFAULTS: NarrativeConfig = {
  fitBandLabels: {
    below_floor: "Below the bar",
    low: "Worth a look",
    medium: "Good fit",
    high: "Strong fit",
  },
  contactabilityBandLabels: {
    none: "No usable contact",
    low: "Hard to reach",
    medium: "Reachable",
    high: "Easy to reach",
  },
};

export const PlanYieldsSchema = z.object({
  rawPerValid: z.number().min(0),
  enrichedPerValid: z.number().min(0).max(1),
  scoredPerEnriched: z.number().min(0).max(1),
  aboveFloorPerScored: z.number().min(0).max(1),
  observedRuns: z.number().int().min(0).default(1),
  observedCities: z.number().int().min(0).default(1),
});

export type PlanYields = z.infer<typeof PlanYieldsSchema>;

export const PLAN_YIELDS_DEFAULTS: PlanYields = {
  rawPerValid: 1.35,
  enrichedPerValid: 0.56,
  scoredPerEnriched: 0.84,
  aboveFloorPerScored: 0.30,
  observedRuns: 1,
  observedCities: 1,
};

export const SCORING_DEFAULTS: ScoringConfig = {
  bands: {
    fit: { low: 40, medium: 60, high: 80 },
    contactability: { low: 20, medium: 40, high: 70 },
  },
  manualResearchBelowContactability: 40,
  roleEmailPrefixes: [
    "info",
    "sales",
    "contact",
    "support",
    "admin",
    "hello",
    "enquiry",
    "enquiries",
    "hr",
    "careers",
    "office",
    "accounts",
    "team",
  ],
  publicSector: {
    excludedSuffixes: ["gov.in", "nic.in", "gov"],
    flagSuffixes: ["ac.in", "edu.in"],
    flagNameKeywords: ["Railways", "Ministry", "Municipal Corporation", "Government of"],
    flagPoints: 15,
  },
  largeGroup: { tagId: "large_group", points: 15 },
  confidence: {
    enabled: false,
    weights: { evidenceShare: 60, verifiedTags: 25, pagesFetched: 15 },
    targets: { verifiedTags: 3, pagesFetched: 2 },
    thresholds: { high: 80, medium: 50 },
  },
};

export const NegativeFlagSchema = z
  .object({
    id: z.string().min(1),
    label: z.string().min(1),
    mode: z.enum(["exclude", "deduct"]),
    points: z.number().int().min(0),
  })
  .superRefine((flag, ctx) => {
    if (flag.mode === "exclude" && flag.points !== 0) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "exclude flags must carry 0 points" });
    }
    if (flag.mode === "deduct" && flag.points === 0) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "deduct flags need points above 0" });
    }
  });

export const RUBRIC_POINTS_DEFAULTS = {
  size: {
    headcount: { one: 0, micro: 8, small: 15, mid: 10, large: 4 },
    offices: { one: 0, few: 6, many: 10 },
  },
  tenure: { foundedRecent: 0, foundedMid: 5, foundedOld: 8, teamPage: 7 },
  reachable: { phone: 25, emailRole: 15, emailPersonal: 10 },
  workingSite: { https: 30, httpOnly: 15, unrelatedRedirect: 5 },
  contactPath: { contact: 12, social: 8 },
  freshness: { current: 10, previous: 6, older: 3 },
  geography: { in: 10, adjacent: 5, outside: 0 },
};

export const RubricPointsSchema = z.object({
  size: z.object({
    headcount: z.object({
      one: z.number().min(0),
      micro: z.number().min(0),
      small: z.number().min(0),
      mid: z.number().min(0),
      large: z.number().min(0),
    }),
    offices: z.object({
      one: z.number().min(0),
      few: z.number().min(0),
      many: z.number().min(0),
    }),
  }),
  tenure: z.object({
    foundedRecent: z.number().min(0),
    foundedMid: z.number().min(0),
    foundedOld: z.number().min(0),
    teamPage: z.number().min(0),
  }),
  reachable: z.object({
    phone: z.number().min(0),
    emailRole: z.number().min(0),
    emailPersonal: z.number().min(0),
  }),
  workingSite: z.object({
    https: z.number().min(0),
    httpOnly: z.number().min(0),
    unrelatedRedirect: z.number().min(0),
  }),
  contactPath: z.object({
    contact: z.number().min(0),
    social: z.number().min(0),
  }),
  freshness: z.object({
    current: z.number().min(0),
    previous: z.number().min(0),
    older: z.number().min(0),
  }),
  geography: z.object({
    in: z.number().min(0),
    adjacent: z.number().min(0),
    outside: z.number().min(0),
  }),
});

export const RubricSchema = z
  .object({
    version: z.number().int().positive(),
    fit: z.object({
      serviceFit: z.number().min(0).max(100),
      size: z.number().min(0).max(100),
      tenure: z.number().min(0).max(100),
      geography: z.number().min(0).max(100),
    }),
    contactability: z.object({
      reachableChannel: z.number().min(0).max(100),
      workingSite: z.number().min(0).max(100),
      contactPath: z.number().min(0).max(100),
      freshness: z.number().min(0).max(100),
    }),
    points: RubricPointsSchema.default(RUBRIC_POINTS_DEFAULTS),
    serviceFitTagPoints: z.record(z.string(), z.number().int().min(0).max(50)),
    negativeFlags: z.array(NegativeFlagSchema),
    unknownCredit: z.object({
      size: z.number().min(0).max(0.5),
      tenure: z.number().min(0).max(0.5),
    }),
  })
  .superRefine((rubric, ctx) => {
    const fitSum =
      rubric.fit.serviceFit + rubric.fit.size + rubric.fit.tenure + rubric.fit.geography;
    if (fitSum !== 100) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `fit weights must sum to 100, got ${fitSum}`,
      });
    }
    const contactabilitySum =
      rubric.contactability.reachableChannel +
      rubric.contactability.workingSite +
      rubric.contactability.contactPath +
      rubric.contactability.freshness;
    if (contactabilitySum !== 100) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `contactability weights must sum to 100, got ${contactabilitySum}`,
      });
    }
    for (const [tag, points] of Object.entries(rubric.serviceFitTagPoints)) {
      if (points > rubric.fit.serviceFit) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `tag ${tag} cannot exceed serviceFit weight`,
        });
      }
    }

    const maxOf = (values: number[]) => Math.max(...values);
    const points = rubric.points;
    const checks: Array<[string, number, number]> = [
      [
        "size headcount + offices",
        maxOf(Object.values(points.size.headcount)) + maxOf(Object.values(points.size.offices)),
        rubric.fit.size,
      ],
      [
        "tenure founding + team page",
        maxOf([
          points.tenure.foundedRecent,
          points.tenure.foundedMid,
          points.tenure.foundedOld,
        ]) + points.tenure.teamPage,
        rubric.fit.tenure,
      ],
      [
        "reachable phone + role email",
        points.reachable.phone + points.reachable.emailRole,
        rubric.contactability.reachableChannel,
      ],
      [
        "working site",
        maxOf(Object.values(points.workingSite)),
        rubric.contactability.workingSite,
      ],
      [
        "contact path contact + social",
        points.contactPath.contact + points.contactPath.social,
        rubric.contactability.contactPath,
      ],
      [
        "freshness",
        maxOf(Object.values(points.freshness)),
        rubric.contactability.freshness,
      ],
      [
        "geography",
        maxOf(Object.values(points.geography)),
        rubric.fit.geography,
      ],
    ];
    for (const [label, actual, expected] of checks) {
      if (actual !== expected) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${label} points must equal the component weight ${expected}, got ${actual}`,
        });
      }
    }
    if (points.reachable.emailPersonal > points.reachable.emailRole) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "personal email points cannot exceed role email points",
      });
    }
  });

export const SettingsConfigSchema = z
  .object({
    segments: z.array(SegmentSchema).min(1),
    rubrics: z.record(z.string(), RubricSchema),
    retention: RetentionSchema,
    discovery: DiscoveryConfigSchema.default(DISCOVERY_DEFAULTS),
    enrichment: EnrichmentConfigSchema.default(ENRICHMENT_DEFAULTS),
    extraction: ExtractionConfigSchema.default(EXTRACTION_DEFAULTS),
    scoring: ScoringConfigSchema.default(SCORING_DEFAULTS),
    exports: ExportConfigSchema.default(EXPORT_DEFAULTS),
    planYields: PlanYieldsSchema.default(PLAN_YIELDS_DEFAULTS),
    narrative: NarrativeConfigSchema.default(NARRATIVE_DEFAULTS),
    demo: DemoConfigSchema.default(DEMO_DEFAULTS),
    full: FullConfigSchema.default(FULL_DEFAULTS),
    qualification: QualificationConfigSchema.default(QUALIFICATION_DEFAULTS),
  })
  .superRefine((config, ctx) => {
    const ids = new Set<string>();
    for (const segment of config.segments) {
      if (ids.has(segment.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `duplicate segment id ${segment.id}`,
        });
      }
      ids.add(segment.id);
      if (!config.rubrics[segment.id]) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `missing rubric for segment ${segment.id}`,
        });
      }
      if (segment.tenureTag && !segment.tags.includes(segment.tenureTag)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `segment ${segment.id} tenureTag must be one of its tags`,
        });
      }
    }
    for (const id of Object.keys(config.rubrics)) {
      if (!ids.has(id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `rubric ${id} has no matching segment`,
        });
      }
    }
    if (config.segments.every((segment) => !segment.enabled)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "at least one segment must be enabled",
      });
    }
  });

export const SettingsMetaSchema = z.object({
  configVersion: z.number().int().positive(),
  approved: z.boolean(),
  provisional: z.boolean(),
  provisionalReason: z.string().nullable(),
  updatedAt: IsoDateSchema,
  updatedBy: z.string().min(1),
});

export const SettingsSchema = SettingsConfigSchema.and(SettingsMetaSchema);

export const SettingsUpdateSchema = SettingsConfigSchema;

export const SettingsApproveSchema = z.object({
  note: z.string().max(500).optional(),
});

export type Retention = z.infer<typeof RetentionSchema>;
export type Rubric = z.infer<typeof RubricSchema>;
export type SettingsConfig = z.infer<typeof SettingsConfigSchema>;
export type SettingsMeta = z.infer<typeof SettingsMetaSchema>;
export type Settings = z.infer<typeof SettingsSchema>;

export interface SegmentFromTemplateInput {
  id?: string;
  label: string;
  buyer: string;
  categories: string[];
  enabled?: boolean;
  fitFloor?: number;
  templateSegment: Segment;
  templateRubric: Rubric;
  existingIds?: Iterable<string>;
}

export function buildSegmentFromTemplate(
  input: SegmentFromTemplateInput,
): { segment: Segment; rubric: Rubric } {
  const label = input.label.trim();
  if (!label) throw new Error("Business type label is required.");
  const buyer = input.buyer.trim();
  if (!buyer) throw new Error("Business type buyer description is required.");
  const categories = normalizeGeoapifyCategories(input.categories);
  if (categories.length === 0) throw new Error("Choose at least one Geoapify category.");
  const id = input.id ?? uniqueSegmentId(label, input.existingIds ?? []);
  const template = input.templateSegment;
  const segment = SegmentSchema.parse({
    id,
    label,
    buyer,
    enabled: input.enabled ?? true,
    categories,
    tags: [...template.tags],
    tagDefinitions: { ...template.tagDefinitions },
    tagLabels: { ...template.tagLabels },
    tagBenefits: { ...template.tagBenefits },
    tagStrength: { ...template.tagStrength },
    pageRestrictedTags: [...template.pageRestrictedTags],
    ...(template.tenureTag ? { tenureTag: template.tenureTag } : {}),
    soloPolicy: template.soloPolicy,
    soloCap: template.soloCap,
    fitFloor: input.fitFloor ?? template.fitFloor,
  });
  const rubric = RubricSchema.parse({
    ...input.templateRubric,
    fit: { ...input.templateRubric.fit },
    contactability: { ...input.templateRubric.contactability },
    points: JSON.parse(JSON.stringify(input.templateRubric.points)) as Rubric["points"],
    serviceFitTagPoints: { ...input.templateRubric.serviceFitTagPoints },
    negativeFlags: input.templateRubric.negativeFlags.map((flag) => ({ ...flag })),
    unknownCredit: { ...input.templateRubric.unknownCredit },
  });
  return { segment, rubric };
}

export const PROVISIONAL_REASON =
  "Provisional defaults pending Kripa's approval (weights, fit floor 40, retention, solo off).";

const BASE_RETENTION: Retention = {
  deliveriesMonths: null,
  rejectedProspectsMonths: 12,
  enrichmentTextMonths: 12,
  rawProviderPayloadDays: 90,
  eventsMonths: 12,
  runMetadataMonths: 24,
};

const SHARED_NEGATIVE_FLAGS = [
  { id: "directory_aggregator", label: "Directory or aggregator", mode: "exclude" as const, points: 0 },
  { id: "defunct", label: "Defunct or closed", mode: "exclude" as const, points: 0 },
  { id: "franchise", label: "Franchise", mode: "deduct" as const, points: 30 },
  { id: "enterprise_brand", label: "Enterprise brand", mode: "deduct" as const, points: 15 },
];

const BASE_RUBRIC = {
  version: 1,
  fit: { serviceFit: 50, size: 25, tenure: 15, geography: 10 },
  contactability: { reachableChannel: 40, workingSite: 30, contactPath: 20, freshness: 10 },
  points: RUBRIC_POINTS_DEFAULTS,
  negativeFlags: SHARED_NEGATIVE_FLAGS,
  unknownCredit: { size: 0.5, tenure: 0.5 },
};

const MSME_SEGMENT: Segment = {
  id: "msme",
  label: "MSME",
  buyer: "Indian MSMEs, funded startups, proprietors",
  enabled: true,
  categories: ["office.company", "office.it", "commercial"],
  tags: [
    "gst_registered",
    "multi_outlet",
    "distribution_network",
    "manufacturing",
    "export_import",
    "hiring_team",
  ],
  tagDefinitions: {
    gst_registered: "GST registration, a GSTIN, or GST filing is mentioned.",
    multi_outlet:
      "More than one outlet, branch, store, showroom, depot, or office is mentioned.",
    distribution_network:
      "The company states that it has its own dealers, distributors, resellers, stockists, wholesalers, or a distribution network. Being a dealer, reseller, or franchisee of another brand does not count.",
    manufacturing:
      "The company states that it manufactures, produces, or makes products itself (its own factory, plant, production line, or made-to-order capability). Selling, trading, or reselling another brand's products does not count.",
    export_import:
      "Imports, exports, international clients, or overseas markets are mentioned.",
    hiring_team:
      "A team, careers page, hiring, employee headcount, or staff page is mentioned.",
  },
  tagLabels: {
    gst_registered: "GST registered",
    multi_outlet: "Multiple outlets",
    distribution_network: "Distribution network",
    manufacturing: "Manufacturing",
    export_import: "Export/import",
    hiring_team: "Hiring/growing team",
  },
  tagBenefits: {
    gst_registered: "GST-registered businesses usually need ongoing filing and reconciliation.",
    multi_outlet: "Multiple outlets increase the need for consolidated books and compliance.",
    distribution_network: "A dealer/distributor network adds GST, TDS, and reconciliation complexity.",
    manufacturing: "Manufacturing businesses need inventory, payroll, and cost accounting support.",
    export_import: "Imports/exports bring foreign-exchange, customs, and GST-refund work.",
    hiring_team: "A growing team usually means payroll and statutory compliance work.",
  },
  tagStrength: {
    gst_registered: "strong",
    multi_outlet: "weak",
    distribution_network: "strong",
    manufacturing: "strong",
    export_import: "weak",
    hiring_team: "weak",
  },
  pageRestrictedTags: ["multi_outlet", "distribution_network", "hiring_team"],
  soloPolicy: "off",
  soloCap: 50,
  fitFloor: 40,
};

const CA_FIRM_SEGMENT: Segment = {
  id: "ca_firm",
  label: "CA firm",
  buyer: "Accounting practices buying white-label capacity",
  enabled: false,
  categories: ["office.accountant", "office.tax_advisor", "office.financial_advisor"],
  tags: [
    "bookkeeping",
    "gst_services",
    "roc_services",
    "payroll_services",
    "virtual_cfo",
    "team_page",
  ],
  tenureTag: "team_page",
  tagDefinitions: {
    bookkeeping: "Bookkeeping, accounting, or bank reconciliation services are offered.",
    gst_services: "GST registration, return filing, or GST advisory services are offered.",
    roc_services: "ROC, company incorporation, or MCA compliance services are offered.",
    payroll_services: "Payroll processing or salary compliance services are offered.",
    virtual_cfo: "Virtual CFO, outsourced CFO, or financial advisory services are offered.",
    team_page: "A team, partners, leadership, or people page or section is present.",
  },
  tagLabels: {
    bookkeeping: "Bookkeeping services",
    gst_services: "GST services",
    roc_services: "ROC/compliance services",
    payroll_services: "Payroll services",
    virtual_cfo: "Virtual CFO",
    team_page: "Team/partners page",
  },
  tagBenefits: {
    bookkeeping: "Firms offering bookkeeping often need white-label support for overflow.",
    gst_services: "GST service providers need specialized compliance capacity.",
    roc_services: "ROC filings require timely, expert handling.",
    payroll_services: "Payroll clients need reliable, compliant processing.",
    virtual_cfo: "Virtual CFOs need deep accounting and advisory backup.",
    team_page: "A visible team signals capacity for partnership.",
  },
  tagStrength: {
    bookkeeping: "strong",
    gst_services: "strong",
    roc_services: "weak",
    payroll_services: "weak",
    virtual_cfo: "strong",
    team_page: "weak",
  },
  pageRestrictedTags: [],
  soloPolicy: "off",
  soloCap: 50,
  fitFloor: 40,
};

const MANUFACTURER_SEGMENT: Segment = {
  id: "manufacturer_distributor",
  label: "Manufacturers & traders",
  buyer: "Manufacturers and traders, pending Kripa confirmation",
  enabled: true,
  categories: ["production.factory", "commercial.trade"],
  tags: ["manufacturing", "distribution", "export_mention", "gst_registered"],
  tagDefinitions: {
    manufacturing:
      "The company states that it manufactures, produces, or makes products itself (its own factory, plant, production line, or made-to-order capability).",
    distribution:
      "The company states that it has its own dealers, distributors, resellers, stockists, wholesalers, or a distribution network.",
    export_mention: "Exports, international clients, or overseas markets are mentioned.",
    gst_registered: "GST registration, a GSTIN, or GST filing is mentioned.",
  },
  tagLabels: {
    manufacturing: "Manufacturing",
    distribution: "Distribution network",
    export_mention: "Exports",
    gst_registered: "GST registered",
  },
  tagBenefits: {
    manufacturing: "Manufacturers need inventory, costing, and GST compliance.",
    distribution: "Distributors need TDS, GST, and receivables management.",
    export_mention: "Exporters need FEMA, customs, and GST refund expertise.",
    gst_registered: "GST-registered distributors need filing and reconciliation.",
  },
  tagStrength: {
    manufacturing: "strong",
    distribution: "strong",
    export_mention: "weak",
    gst_registered: "weak",
  },
  pageRestrictedTags: ["manufacturing", "distribution"],
  soloPolicy: "off",
  soloCap: 50,
  fitFloor: 40,
};

const MSME_RUBRIC: Rubric = {
  ...BASE_RUBRIC,
  serviceFitTagPoints: {
    gst_registered: 8,
    multi_outlet: 10,
    distribution_network: 10,
    manufacturing: 10,
    export_import: 7,
    hiring_team: 5,
  },
};

const CA_FIRM_RUBRIC: Rubric = {
  ...BASE_RUBRIC,
  serviceFitTagPoints: {
    bookkeeping: 10,
    gst_services: 10,
    roc_services: 8,
    payroll_services: 8,
    virtual_cfo: 7,
    team_page: 7,
  },
};

const MANUFACTURER_RUBRIC: Rubric = {
  ...BASE_RUBRIC,
  serviceFitTagPoints: {
    manufacturing: 15,
    distribution: 15,
    export_mention: 10,
    gst_registered: 10,
  },
};

const REGISTERED_VERTICALS: Array<{ id: string; label: string; buyer: string; categories: string[] }> = [
  {
    id: "pharma",
    label: "Pharma",
    buyer: "Pharmacies, chemists, pharma distributors, and medical suppliers",
    categories: [
      "healthcare.pharmacy",
      "commercial.chemist",
      "commercial.health_and_beauty.medical_supply",
    ],
  },
  {
    id: "retail",
    label: "Retail",
    buyer: "Retail shops, supermarkets, and consumer stores",
    categories: ["commercial"],
  },
  {
    id: "it_services",
    label: "IT services",
    buyer: "IT service providers, software firms, and telecom businesses",
    categories: ["office.it", "office.telecommunication"],
  },
  {
    id: "healthcare_hospitals",
    label: "Healthcare & hospitals",
    buyer: "Clinics, hospitals, and healthcare providers",
    categories: ["healthcare.hospital", "healthcare.clinic_or_praxis"],
  },
  {
    id: "traders",
    label: "Traders",
    buyer: "Traders, wholesalers, and distribution businesses",
    categories: ["commercial.trade"],
  },
  {
    id: "ngos",
    label: "NGOs",
    buyer: "NGOs, charities, foundations, and associations",
    categories: [
      "office.non_profit",
      "office.charity",
      "office.foundation",
      "office.association",
    ],
  },
  {
    id: "construction",
    label: "Construction",
    buyer: "Architects, builders, contractors, and building-materials businesses",
    categories: ["office.architect", "commercial.houseware_and_hardware"],
  },
  {
    id: "real_estate",
    label: "Real estate",
    buyer: "Real-estate agents, brokers, and property businesses",
    categories: ["office.estate_agent"],
  },
  {
    id: "media",
    label: "Media",
    buyer: "Media outlets, advertising agencies, and production businesses",
    categories: ["office.newspaper", "office.advertising_agency", "commercial.video_and_music"],
  },
  {
    id: "finance",
    label: "Finance",
    buyer: "Financial services, advisors, and finance companies",
    categories: ["office.financial", "office.financial_advisor"],
  },
  {
    id: "insurance",
    label: "Insurance",
    buyer: "Insurance agents, brokers, and insurers",
    categories: ["office.insurance"],
  },
  {
    id: "services",
    label: "Services",
    buyer: "Local service businesses, consultancies, and staffing firms",
    categories: ["service", "office.consulting", "office.employment_agency"],
  },
];

const VERTICAL_BUSINESS_TYPES = REGISTERED_VERTICALS.map((vertical) =>
  buildSegmentFromTemplate({
    id: vertical.id,
    label: vertical.label,
    buyer: vertical.buyer,
    categories: vertical.categories,
    templateSegment: MSME_SEGMENT,
    templateRubric: MSME_RUBRIC,
  }),
);

export const DEFAULT_SETTINGS_CONFIG: SettingsConfig = {
  segments: [
    MSME_SEGMENT,
    CA_FIRM_SEGMENT,
    MANUFACTURER_SEGMENT,
    ...VERTICAL_BUSINESS_TYPES.map(({ segment }) => segment),
  ],
  rubrics: {
    msme: MSME_RUBRIC,
    ca_firm: CA_FIRM_RUBRIC,
    manufacturer_distributor: MANUFACTURER_RUBRIC,
    ...Object.fromEntries(VERTICAL_BUSINESS_TYPES.map(({ segment, rubric }) => [segment.id, rubric])),
  },
  retention: BASE_RETENTION,
  discovery: DISCOVERY_DEFAULTS,
  enrichment: ENRICHMENT_DEFAULTS,
  extraction: EXTRACTION_DEFAULTS,
  scoring: SCORING_DEFAULTS,
  exports: EXPORT_DEFAULTS,
  planYields: PLAN_YIELDS_DEFAULTS,
  narrative: NARRATIVE_DEFAULTS,
  demo: DEMO_DEFAULTS,
  full: FULL_DEFAULTS,
  qualification: QUALIFICATION_DEFAULTS,
};
