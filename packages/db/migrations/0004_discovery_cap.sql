UPDATE settings
SET config_json = json_set(config_json, '$.discovery.maxResultsPerCategory', 120),
    config_version = config_version + 1,
    approved = 0,
    provisional = 1,
    provisional_reason = 'Discovery cap lowered to keep runs within Worker subrequest limits.',
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    updated_by = 'system'
WHERE id = 1;