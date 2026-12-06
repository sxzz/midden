-- A revision's graph keeps only its skeleton (`capture/graph-skeleton.ts`):
-- the root, and each entity's key, media positions and context flag, in the
-- graph's order. Entity data is in `entity_versions` (through
-- `revision_entities`), relations in `entity_relations` and counts in
-- `capture_metrics`; reads put the graph back together from them. In
-- `json_patch`, a null member is left out, as `storedPayload` leaves out an
-- entity's missing fields.
--
-- Rewriting in place would leave the table's pages mostly empty, so every
-- row also moves past the last one (a new rowid; nothing refers to it), as
-- in `capture_side_tables`: the rows pack at the end and their old pages
-- are freed, which maintenance hands back with incremental_vacuum.
UPDATE `revisions` SET
  `payload` = CASE WHEN json_type(`payload`, '$.graph') = 'object' THEN
    json_set(json_remove(`payload`, '$.metrics', '$.metric_paths', '$.graph'),
      '$.graph', json_object(
        'root', `payload` ->> '$.graph.root',
        -- json(): a subquery's value is text, not JSON, without it.
        'entities', json((SELECT json_group_array(json_patch(
            json_object('key', `e`.`value` ->> 'key'),
            json_object(
              'resource_indices', `e`.`value` -> '$.resource_indices',
              'context_only', CASE WHEN `e`.`value` ->> 'context_only' THEN json('true') END))
          ORDER BY `e`.`key`)
          FROM json_each(`payload`, '$.graph.entities') `e`))))
    ELSE json_remove(`payload`, '$.metrics', '$.metric_paths') END,
  `rowid` = `rowid` + (SELECT max(`rowid`) FROM `revisions`);
