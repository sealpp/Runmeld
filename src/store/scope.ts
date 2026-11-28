export const DEMO_TASK = `(json_extract(snapshot, '$.task.demo') IS NOT NULL OR NOT EXISTS (
  SELECT 1 FROM json_each(snapshot, '$.profiles') AS profile WHERE json_type(profile.value, '$.runtime') = 'object'
))`;

export const TASK_CHANNEL = "coalesce(json_extract(snapshot, '$.task.channelId'), 'channel-' || json_extract(snapshot, '$.task.project.id'))";

export const turnChannel = (turn: 'turn' | 'turn.value') => `coalesce(${turn} ->> '$.channelId', 'channel-' || (${turn} ->> '$.project.id'))`;
