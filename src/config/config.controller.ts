import { Controller, Get } from '@nestjs/common';

interface AppConfig {
  minimumAppVersion: string;
  featureFlags: Record<string, boolean>;
  maintenanceMode: boolean;
  supportContact: string;
}

@Controller('config')
export class ConfigController {
  @Get()
  getConfig(): AppConfig {
    return {
      minimumAppVersion: process.env.MINIMUM_APP_VERSION ?? '1.0.0',
      featureFlags: this.parseFeatureFlags(process.env.FEATURE_FLAGS),
      maintenanceMode: this.parseBoolean(process.env.MAINTENANCE_MODE),
      supportContact: process.env.SUPPORT_CONTACT ?? 'support@example.com',
    };
  }

  private parseFeatureFlags(raw?: string): Record<string, boolean> {
    if (!raw) {
      return {};
    }

    return raw.split(',').reduce<Record<string, boolean>>((flags, entry) => {
      const [name, value] = entry.split('=').map((part) => part.trim());
      if (name) {
        flags[name] = value === undefined ? true : this.parseBoolean(value);
      }
      return flags;
    }, {});
  }

  private parseBoolean(value?: string): boolean {
    return ['1', 'true', 'yes', 'on'].includes((value ?? '').trim().toLowerCase());
  }
}
