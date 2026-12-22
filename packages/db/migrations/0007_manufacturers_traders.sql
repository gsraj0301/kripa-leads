-- Demo preset: search both manufacturer and trader categories with 5 place details.
UPDATE settings
SET config_json = json_set(
      config_json,
      '$.demo.maxCategories', 2,
      '$.demo.maxPlaceDetails', 5
    ),
    config_version = config_version + 1,
    approved = 0,
    provisional = 1,
    provisional_reason = 'Demo preset searches factory and trade categories.',
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    updated_by = 'system'
WHERE id = 1;

-- Enable the Manufacturers & traders segment in stored settings by id, preserving
-- any custom segment order. If the segment is absent the update is a no-op and the
-- operator can add it from Settings.
UPDATE settings
SET config_json = json_set(
      config_json,
      '$.segments',
      (
        SELECT json_group_array(
          json(
            CASE
              WHEN json_extract(value, '$.id') = 'manufacturer_distributor'
                THEN json_set(value, '$.enabled', json('true'))
              ELSE value
            END
          )
        )
        FROM json_each(json_extract(config_json, '$.segments'))
      )
    ),
    config_version = config_version + 1,
    approved = 0,
    provisional = 1,
    provisional_reason = 'Manufacturers & traders segment enabled.',
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    updated_by = 'system'
WHERE id = 1
  AND EXISTS (
    SELECT 1
    FROM json_each(json_extract(config_json, '$.segments'))
    WHERE json_extract(value, '$.id') = 'manufacturer_distributor'
  );
