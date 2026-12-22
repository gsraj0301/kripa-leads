-- Refresh the demo-tier preset to the quality-first values:
-- 6 place details, 5 websites, 4 extractions, 2 pages/prospect, 45 external subrequests.
-- Only applies when the stored demo block still matches the previous preset, so
-- operator customisation is preserved. When `demo` is absent, SettingsConfigSchema
-- fills the new defaults on read and no update is needed.
UPDATE settings
SET config_json = json_set(config_json,
      '$.demo.maxPlaceDetails', 6,
      '$.demo.maxWebsites', 5,
      '$.demo.maxExtractions', 4,
      '$.demo.maxPagesPerProspect', 2,
      '$.demo.externalSubrequestBudget', 45),
    config_version = config_version + 1,
    approved = 0,
    provisional = 1,
    provisional_reason = 'Demo preset refreshed for higher-confidence demo runs.',
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    updated_by = 'system'
WHERE id = 1
  AND json_extract(config_json, '$.demo') IS NOT NULL
  AND json_extract(config_json, '$.demo.maxPlaceDetails') = 4
  AND json_extract(config_json, '$.demo.maxWebsites') = 3
  AND json_extract(config_json, '$.demo.maxExtractions') = 3
  AND json_extract(config_json, '$.demo.maxPagesPerProspect') = 1
  AND json_extract(config_json, '$.demo.externalSubrequestBudget') = 40;
