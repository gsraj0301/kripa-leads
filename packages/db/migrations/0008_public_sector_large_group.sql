-- Kripa Leads: settings-driven public sector and large group scoring flags.
UPDATE settings
SET config_json = json_set(
      config_json,
      '$.scoring.publicSector',
      json('{"excludedSuffixes":["gov.in","nic.in","gov"],"flagSuffixes":["ac.in","edu.in"],"flagNameKeywords":["Railways","Ministry","Municipal Corporation","Government of"],"flagPoints":15}'),
      '$.scoring.largeGroup',
      json('{"tagId":"large_group","points":15}')
    ),
    config_version = config_version + 1,
    approved = 0,
    provisional = 1,
    provisional_reason = 'Public sector and large group scoring flags are settings-driven.',
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    updated_by = 'system'
WHERE id = 1;
