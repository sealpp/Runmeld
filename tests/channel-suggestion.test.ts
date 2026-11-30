import { describe, expect, it } from 'vitest';
import { suggestChannel } from '../src/server/channel-suggestion.ts';
import type { ProviderConfig } from '../src/server/settings.ts';

const config: ProviderConfig = {
  upstreams: [{ id: 'text', name: '测试上游', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-key' }],
  models: { planner: { upstreamId: 'text', model: 'test-model' }, writer: null, reviewer: null, codex: null },
};

describe('channel suggestion fallback', () => {
  it('uses local channel details when the model request times out', async () => {
    const controller = new AbortController();
    controller.abort(new DOMException('timed out', 'TimeoutError'));

    await expect(suggestChannel(config, '持续推进一个网页游戏项目', controller.signal)).resolves.toMatchObject({
      source: 'local',
      name: '持续推进一个网页游戏项目',
    });
  });
});
