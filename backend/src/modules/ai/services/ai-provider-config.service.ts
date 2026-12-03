import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, FindOptionsWhere, IsNull, Repository } from 'typeorm';
import {
  AiProviderConfig,
  AiProviderPlatform,
} from '../entities/ai-provider-config.entity';
import {
  CreateAiProviderConfigDto,
  ListAiProviderModelsDto,
  TestAiProviderConnectionDto,
  UpdateAiProviderConfigDto,
} from '../dto/ai-provider-config.dto';
import {
  decryptSecret,
  encryptSecret,
  maskApiKey,
} from '../../../common/utils/crypto.util';
import {
  FetchModelsResult,
  TestConnectionResult,
  UniversalLlmService,
} from './universal-llm.service';

export interface MaskedAiProviderConfig {
  id: string;
  orgId: string | null;
  providerPlatform: AiProviderPlatform;
  configurationLabel: string;
  maskedApiKey: string;
  hasApiKey: boolean;
  modelId: string;
  baseApiUrl: string | null;
  temperature: number;
  maxOutputTokens: number;
  isEnabled: boolean;
  isPrimaryDefault: boolean;
  createdAt: Date;
  updatedAt: Date;
}

@Injectable()
export class AiProviderConfigService {
  constructor(
    @InjectRepository(AiProviderConfig)
    private readonly configRepo: Repository<AiProviderConfig>,
    private readonly universalLlm: UniversalLlmService,
    private readonly dataSource: DataSource,
  ) {}

  /**
   * List all provider configs for the organization, with masked API keys.
   */
  async listConfigs(orgId?: string): Promise<{
    configs: MaskedAiProviderConfig[];
    activeEngine: unknown;
  }> {
    const qb = this.configRepo.createQueryBuilder('p');
    if (orgId) {
      qb.where('p.org_id = :orgId OR p.org_id IS NULL', { orgId });
    }
    qb.orderBy('p.is_primary_default', 'DESC').addOrderBy('p.created_at', 'DESC');

    const list = await qb.getMany();
    const masked = list.map((item) => this.toMasked(item));
    const activeEngine = await this.universalLlm.getActiveProviderInfo(orgId);

    return { configs: masked, activeEngine };
  }

  /**
   * Where-clause for one config, scoped to the caller's organization: its own
   * configs plus global (org_id NULL) ones. Another org's config is invisible.
   */
  private scopedWhere(id: string, orgId?: string): FindOptionsWhere<AiProviderConfig>[] {
    return orgId ? [{ id, orgId }, { id, orgId: IsNull() }] : [{ id }];
  }

  /**
   * Find raw config by ID (internal use), scoped to the caller's organization.
   */
  async findRawById(id: string, orgId?: string): Promise<AiProviderConfig> {
    const item = await this.configRepo.findOne({ where: this.scopedWhere(id, orgId) });
    if (!item) {
      throw new NotFoundException(`AI Provider Configuration with ID '${id}' not found`);
    }
    return item;
  }

  /**
   * Clear existing primary-default flags safely via QueryBuilder (avoids TypeORM
   * "Empty criteria(s) are not allowed for the update method" when orgId is absent).
   */
  private async clearPrimaryDefaults(manager: EntityManager, orgId?: string): Promise<void> {
    const qb = manager
      .createQueryBuilder()
      .update(AiProviderConfig)
      .set({ isPrimaryDefault: false });
    if (orgId) {
      qb.where('org_id = :orgId OR org_id IS NULL', { orgId });
    } else {
      qb.where('is_primary_default = true');
    }
    await qb.execute();
  }

  /**
   * Create a new AI provider config.
   */
  async create(dto: CreateAiProviderConfigDto, orgId?: string): Promise<MaskedAiProviderConfig> {
    if (dto.baseApiUrl) this.assertSafeBaseUrl(dto.providerPlatform, dto.baseApiUrl);
    return this.dataSource.transaction(async (manager) => {
      // If setting as primary, clear any existing primary in this org
      if (dto.isPrimaryDefault) {
        await this.clearPrimaryDefaults(manager, orgId);
      }

      const entity = manager.create(AiProviderConfig, {
        orgId: orgId || null,
        providerPlatform: dto.providerPlatform,
        configurationLabel: dto.configurationLabel,
        encryptedApiKey: dto.apiKey ? encryptSecret(dto.apiKey.trim()) : null,
        modelId: dto.modelId.trim(),
        baseApiUrl: dto.baseApiUrl ? dto.baseApiUrl.trim() : this.universalLlm.getDefaultBaseUrl(dto.providerPlatform),
        temperature: dto.temperature !== undefined ? dto.temperature : 0.2,
        maxOutputTokens: dto.maxOutputTokens || 4096,
        isEnabled: dto.isEnabled !== undefined ? dto.isEnabled : true,
        isPrimaryDefault: Boolean(dto.isPrimaryDefault),
      });

      const saved = await manager.save(entity);
      return this.toMasked(saved);
    });
  }

  /**
   * Update an existing AI provider config.
   */
  async update(id: string, dto: UpdateAiProviderConfigDto, orgId?: string): Promise<MaskedAiProviderConfig> {
    return this.dataSource.transaction(async (manager) => {
      const existing = await manager.findOne(AiProviderConfig, { where: this.scopedWhere(id, orgId) });
      if (!existing) {
        throw new NotFoundException(`AI Provider Configuration with ID '${id}' not found`);
      }

      // A stored key is bound to the endpoint it was saved for. Changing the
      // platform or base URL without re-entering the key would let an editor
      // redirect the saved secret to a server of their choice.
      const freshKey = Boolean(dto.apiKey && !dto.apiKey.includes('••••'));
      const nextPlatform = dto.providerPlatform ?? existing.providerPlatform;
      const nextBaseUrl =
        dto.baseApiUrl !== undefined ? dto.baseApiUrl?.trim() || null : existing.baseApiUrl;
      const endpointChanged =
        nextPlatform !== existing.providerPlatform ||
        this.normalizeUrl(nextBaseUrl, nextPlatform) !==
          this.normalizeUrl(existing.baseApiUrl, existing.providerPlatform);
      if (endpointChanged && existing.encryptedApiKey && !freshKey) {
        throw new BadRequestException(
          'Re-enter the API key when changing the provider platform or base API URL.',
        );
      }
      if (dto.baseApiUrl) this.assertSafeBaseUrl(nextPlatform, dto.baseApiUrl);

      // If switching to primary, reset other primaries
      if (dto.isPrimaryDefault && !existing.isPrimaryDefault) {
        await this.clearPrimaryDefaults(manager, orgId);
      }

      if (dto.providerPlatform) existing.providerPlatform = dto.providerPlatform;
      if (dto.configurationLabel) existing.configurationLabel = dto.configurationLabel;
      if (dto.modelId) existing.modelId = dto.modelId.trim();
      if (dto.baseApiUrl !== undefined) existing.baseApiUrl = dto.baseApiUrl?.trim() || null;
      if (dto.temperature !== undefined) existing.temperature = dto.temperature;
      if (dto.maxOutputTokens !== undefined) existing.maxOutputTokens = dto.maxOutputTokens;
      if (dto.isEnabled !== undefined) existing.isEnabled = dto.isEnabled;
      if (dto.isPrimaryDefault !== undefined) existing.isPrimaryDefault = dto.isPrimaryDefault;

      // Only update API key if a non-masked string was provided
      if (dto.apiKey && !dto.apiKey.includes('••••')) {
        existing.encryptedApiKey = encryptSecret(dto.apiKey.trim());
      }

      const saved = await manager.save(existing);
      return this.toMasked(saved);
    });
  }

  /**
   * Set a provider as the active primary.
   */
  async setPrimary(id: string, orgId?: string): Promise<MaskedAiProviderConfig> {
    return this.dataSource.transaction(async (manager) => {
      const target = await manager.findOne(AiProviderConfig, { where: this.scopedWhere(id, orgId) });
      if (!target) {
        throw new NotFoundException(`AI Provider Configuration with ID '${id}' not found`);
      }

      // Unset all existing primaries
      await this.clearPrimaryDefaults(manager, orgId);

      target.isPrimaryDefault = true;
      target.isEnabled = true; // Ensure primary is also enabled
      const saved = await manager.save(target);
      return this.toMasked(saved);
    });
  }

  /**
   * Delete an AI provider config.
   */
  async delete(id: string, orgId?: string): Promise<{ success: boolean; message: string }> {
    const existing = await this.findRawById(id, orgId);
    await this.configRepo.remove(existing);
    return { success: true, message: `AI Provider '${existing.configurationLabel}' removed successfully.` };
  }

  /**
   * Test connection to a proposed or existing provider.
   */
  async testConnection(dto: TestAiProviderConnectionDto, orgId?: string): Promise<TestConnectionResult> {
    let resolvedKey = dto.apiKey?.trim();
    let platform = dto.providerPlatform;
    let baseApiUrl = dto.baseApiUrl;

    // If testing an existing configuration and no new key was entered in the form,
    // the STORED key may only ever be sent to the STORED endpoint.
    if (dto.configId && (!resolvedKey || resolvedKey.includes('••••'))) {
      const existing = await this.findRawById(dto.configId, orgId);
      resolvedKey = existing.encryptedApiKey ? decryptSecret(existing.encryptedApiKey) : '';
      platform = existing.providerPlatform;
      baseApiUrl = existing.baseApiUrl ?? undefined;
    } else if (baseApiUrl) {
      this.assertSafeBaseUrl(platform, baseApiUrl);
    }

    if (
      !resolvedKey &&
      platform !== 'custom_openai' // Local Ollama might not require a key
    ) {
      throw new BadRequestException('API key is required to test the connection.');
    }

    return this.universalLlm.testProviderConnection({
      providerPlatform: platform,
      apiKey: resolvedKey,
      modelId: dto.modelId,
      baseApiUrl,
      temperature: dto.temperature,
      maxOutputTokens: dto.maxOutputTokens,
    });
  }

  /**
   * List live models and quota details available for this provider platform and API key.
   */
  async listModels(dto: ListAiProviderModelsDto, orgId?: string): Promise<FetchModelsResult> {
    let resolvedKey = dto.apiKey?.trim();
    let platform = dto.providerPlatform;
    let baseApiUrl = dto.baseApiUrl;

    if (dto.configId && (!resolvedKey || resolvedKey.includes('••••'))) {
      const existing = await this.findRawById(dto.configId, orgId);
      resolvedKey = existing.encryptedApiKey ? decryptSecret(existing.encryptedApiKey) : '';
      platform = existing.providerPlatform;
      baseApiUrl = existing.baseApiUrl ?? undefined;
    } else if (baseApiUrl) {
      this.assertSafeBaseUrl(platform, baseApiUrl);
    }

    if (!resolvedKey && platform !== 'custom_openai') {
      throw new BadRequestException('API key is required to list available models.');
    }

    return this.universalLlm.fetchRemoteModels({
      providerPlatform: platform,
      apiKey: resolvedKey,
      baseApiUrl,
    });
  }

  /** Comparable form of a base URL (default URL when empty, no trailing slash). */
  private normalizeUrl(url: string | null | undefined, platform: AiProviderPlatform): string {
    const value = (url ?? '').trim() || this.universalLlm.getDefaultBaseUrl(platform) || '';
    return value.replace(/\/+$/, '').toLowerCase();
  }

  /**
   * Base URLs must be absolute https URLs without embedded credentials.
   * Plain http is accepted only for a self-hosted OpenAI-compatible server on
   * this machine (e.g. Ollama on localhost).
   */
  private assertSafeBaseUrl(platform: AiProviderPlatform, url: string): void {
    let parsed: URL;
    try {
      parsed = new URL(url.trim());
    } catch {
      throw new BadRequestException('Base API URL is not a valid URL.');
    }
    if (parsed.username || parsed.password) {
      throw new BadRequestException('Base API URL must not contain credentials.');
    }
    const isLocalHttp =
      parsed.protocol === 'http:' &&
      platform === 'custom_openai' &&
      ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname);
    if (parsed.protocol !== 'https:' && !isLocalHttp) {
      throw new BadRequestException(
        'Base API URL must use https (http is allowed only for a custom server on localhost).',
      );
    }
  }

  /**
   * Map database entity to safe masked DTO.
   */
  private toMasked(entity: AiProviderConfig): MaskedAiProviderConfig {
    let rawKey = '';
    if (entity.encryptedApiKey) {
      try {
        rawKey = decryptSecret(entity.encryptedApiKey);
      } catch {
        rawKey = '';
      }
    }
    return {
      id: entity.id,
      orgId: entity.orgId,
      providerPlatform: entity.providerPlatform,
      configurationLabel: entity.configurationLabel,
      maskedApiKey: rawKey ? maskApiKey(rawKey) : (entity.encryptedApiKey ? '••••••••' : 'Not Configured'),
      hasApiKey: Boolean(rawKey || entity.encryptedApiKey),
      modelId: entity.modelId,
      baseApiUrl: entity.baseApiUrl,
      temperature: Number(entity.temperature),
      maxOutputTokens: entity.maxOutputTokens,
      isEnabled: entity.isEnabled,
      isPrimaryDefault: entity.isPrimaryDefault,
      createdAt: entity.createdAt,
      updatedAt: entity.updatedAt,
    };
  }
}

