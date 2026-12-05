import { afterEach, expect, it, vi } from 'vitest';
import { generateEmbedding } from '../src/embeddings.js';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it.each([
  ['Developer API', false, '/v1beta/models/gemini-embedding-2:batchEmbedContents'],
  ['Vertex AI', true, '/v1beta1/publishers/google/models/gemini-embedding-2:embedContent']
] as const)('preserves the %s embedding endpoint', async (_name, vertexai, path) => {
  const baseUrl = 'https://gemini.example.test';
  vi.stubEnv('GOOGLE_GENAI_USE_ENTERPRISE', String(vertexai));
  vi.stubEnv('GOOGLE_GENAI_USE_VERTEXAI', undefined);
  vi.stubEnv('GOOGLE_GENAI_API_VERSION', undefined);
  vi.stubEnv('GOOGLE_VERTEX_BASE_URL', baseUrl);
  vi.stubEnv('GOOGLE_GEMINI_BASE_URL', baseUrl);
  vi.stubEnv('GOOGLE_CLOUD_PROJECT', undefined);
  vi.stubEnv('GOOGLE_CLOUD_LOCATION', undefined);
  const embedding = { values: Array<number>(128).fill(0.5) };
  const fetchMock = vi.fn(async () => Response.json(vertexai ? { embedding } : { embeddings: [embedding] }));
  vi.stubGlobal('fetch', fetchMock);

  await expect(generateEmbedding('document', {
    provider: 'gemini',
    apiKey: 'test-key',
    dimensions: embedding.values.length
  })).resolves.toEqual(embedding.values);

  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(`${baseUrl}${path}`, expect.objectContaining({ method: 'POST' }));
});
