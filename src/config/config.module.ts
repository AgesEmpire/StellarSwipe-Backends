import { Controller, Get, Module } from '@nestjs/common';

export interface AppConfig {
  minimumAppVersion: string;
  featureFlags: Record<string, boolean>;
  maintenanceMode: boolean;
  supportContact: string;
}

function parseBoolean(value: string | undefined, fallback = false): boolean {
  if (value === undefined) {
    return fallback;
  }
  return ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase());
}

function parseFeatureFlags(raw: string | undefined): Record<string, boolean> {
  if (!raw) {
    return {};
  }
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return Object.entries(parsed).reduce<Record<string, boolean>>(
        (flags, [key, value]) => {
          flags[key] = Boolean(value);
          return flags;
        },
        {},
      );
    }
  } catch {
    // Fall back to comma-separated flag names when JSON parsing fails.
  }
  return raw
    .split(',')
    .map((flag) => flag.trim())
    .filter(Boolean)
    .reduce<Record<string, boolean>>((flags, flag) => {
      flags[flag] = true;
      return flags;
    }, {});
}

@Controller('config')
export class AppConfigController {
  @Get()
  getConfig(): AppConfig {
    return {
      minimumAppVersion: process.env.MINIMUM_APP_VERSION ?? '1.0.0',
      featureFlags: parseFeatureFlags(process.env.FEATURE_FLAGS),
      maintenanceMode: parseBoolean(process.env.MAINTENANCE_MODE),
      supportContact:
        process.env.SUPPORT_CONTACT ?? 'support@example.com',
    };
  }
}

@Module({
  controllers: [AppConfigController],
})
export class ConfigModule {}
