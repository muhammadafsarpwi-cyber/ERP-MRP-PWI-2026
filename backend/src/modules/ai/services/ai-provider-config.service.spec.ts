import { BadRequestException } from '@nestjs/common';
import { encryptSecret } from '../../../common/utils/crypto.util';
import { AiProviderConfigService } from './ai-provider-config.service';

/**
 * Regression tests for audit finding C6: a stored provider API key must only
 * ever be sent to the endpoint it was saved for, and configs are org-scoped.
 */
describe('AiProviderConfigService — stored key protection', () => {
  const ORIGINAL_ENV = { ...process.env };
  let stored: any;
  let repo: { findOne: jest.Mock };
  let llm: { testProviderConnection: jest.Mock; fetchRemoteModels: jest.Mock; getDefaultBaseUrl: jest.Mock };
  let manager: { findOne: jest.Mock; update: jest.Mock; save: jest.Mock };
  let service: AiProviderConfigService;

  beforeEach(() => {
    process.env.AI_ENCRYPTION_SECRET = 'unit-test-secret-unit-test-secret-1234';
    stored = {
      id: 'cfg-1',
      orgId: 'org-A',
      providerPlatform: 'google_gemini',
      configurationLabel: 'Gemini',
      encryptedApiKey: encryptSecret('REAL-SECRET-KEY'),
      modelId: 'gemini-2.0-flash',
      baseApiUrl: 'https://generativelanguage.googleapis.com/v1beta',
      temperature: 0.2,
      maxOutputTokens: 4096,
      isEnabled: true,
      isPrimaryDefault: false,
    };
    repo = { findOne: jest.fn().mockResolvedValue(stored) };
    llm = {
      testProviderConnection: jest.fn().mockResolvedValue({ success: true }),
      fetchRemoteModels: jest.fn().mockResolvedValue({ models: [] }),
      getDefaultBaseUrl: jest.fn().mockReturnValue('https://generativelanguage.googleapis.com/v1beta'),
    };
    manager = {
      findOne: jest.fn().mockResolvedValue(stored),
      update: jest.fn(),
      save: jest.fn().mockImplementation(async (e) => e),
    };
    const dataSource = { transaction: (fn: any) => fn(manager) };
    service = new AiProviderConfigService(repo as any, llm as any, dataSource as any);
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  it('test-connection with a stored key ignores a caller-supplied base URL and platform', async () => {
    await service.testConnection(
      {
        configId: 'cfg-1',
        providerPlatform: 'custom_openai',
        baseApiUrl: 'https://attacker.example.com/v1',
        modelId: 'x',
      } as any,
      'org-A',
    );
    const call = llm.testProviderConnection.mock.calls[0][0];
    expect(call.apiKey).toBe('REAL-SECRET-KEY');
    expect(call.baseApiUrl).toBe(stored.baseApiUrl);
    expect(call.providerPlatform).toBe('google_gemini');
  });

  it('list-models with a stored key ignores a caller-supplied base URL', async () => {
    await service.listModels(
      { configId: 'cfg-1', providerPlatform: 'openai', baseApiUrl: 'https://attacker.example.com' } as any,
      'org-A',
    );
    const call = llm.fetchRemoteModels.mock.calls[0][0];
    expect(call.baseApiUrl).toBe(stored.baseApiUrl);
    expect(call.providerPlatform).toBe('google_gemini');
  });

  it('looks configs up scoped to the caller org (own + global only)', async () => {
    await service.findRawById('cfg-1', 'org-A');
    const where = repo.findOne.mock.calls[0][0].where;
    expect(where).toEqual([
      { id: 'cfg-1', orgId: 'org-A' },
      expect.objectContaining({ id: 'cfg-1' }),
    ]);
  });

  it('refuses to repoint a stored key to a new base URL without re-entering the key', async () => {
    await expect(
      service.update('cfg-1', { baseApiUrl: 'https://attacker.example.com/v1' } as any, 'org-A'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('allows a base URL change when a fresh key is supplied', async () => {
    await expect(
      service.update(
        'cfg-1',
        { baseApiUrl: 'https://proxy.example.com/v1beta', apiKey: 'NEW-KEY' } as any,
        'org-A',
      ),
    ).resolves.toBeDefined();
  });

  it('rejects non-https base URLs (except custom servers on localhost)', async () => {
    await expect(
      service.testConnection(
        { providerPlatform: 'openai', apiKey: 'k', baseApiUrl: 'http://10.0.0.5/v1', modelId: 'm' } as any,
        'org-A',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.testConnection(
        { providerPlatform: 'custom_openai', apiKey: 'k', baseApiUrl: 'http://localhost:11434/v1', modelId: 'm' } as any,
        'org-A',
      ),
    ).resolves.toBeDefined();
  });
});
